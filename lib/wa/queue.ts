import { randomUUID } from 'node:crypto'
import type { Sql } from 'postgres'
import { autoQuoteIsOn, queuePendingAutoQuotes } from '@/lib/auto-quote/enqueue'
import {
  cancelOpenQuoteJobs,
  setAutoQuoteStatus,
  settleAutoQuote,
  systemRemark,
} from '@/lib/auto-quote/lead-state'
import {
  checkConnection,
  markDisconnected,
  refreshConnections,
  type LiveState,
} from '@/lib/wa/connections'
import { EvolutionError, isOnWhatsApp, sendMedia, sendText } from '@/lib/wa/evolution'
import { normalizeWhatsAppNumber } from '@/lib/wa/phone'
import { renderWhatsAppTemplate } from '@/lib/wa/render'
import {
  getWhatsAppSafetyConfig,
  jitteredDelayMinutes,
  nextAllowedWhatsAppSendAt,
  nextMytMidnight,
  nextWhatsAppDailyWindowAt,
  retryBackoffMinutes,
  sendGapMs,
} from '@/lib/wa/schedule'

// The WhatsApp send queue, run every minute through /api/wa/worker.
//
// One run at a time, one message at a time, with a random 3 to 8 second gap
// between two messages from the same number. Two kinds of work share it:
//
// - Flows and one-off templates (kind 'template'): quiet hours and the daily cap
//   apply; a failure stops the flow.
// - Auto quotes (kind 'text' and 'document', claude.md §8c): go out at any hour,
//   ahead of flows. If the sender's number is disconnected they wait up to 24
//   hours. Anything that stops one leaves a remark, so no lead is missed.
//
// Phone numbers and message text never go into the server log.

const RUN_BUDGET_MS = 45_000
/** Longer than a run can take, including one slow brochure. */
const LOCK_MINUTES = 5
const HOLD_MINUTES = 5
const HOLD_LIMIT_HOURS = 24

const NOT_CONNECTED = 'Sender WhatsApp is not connected'
const NOT_ON_WHATSAPP = 'This number isn’t on WhatsApp'

type JobPayload = {
  id: string
  kind: 'template' | 'text' | 'document'
  body_rendered: string | null
  description: string | null
  depends_on: string | null
  hold_expired: boolean
  run_id: string | null
  flow_step_id: string | null
  lead_id: string
  sender_profile_id: string
  full_name: string
  mobile: string
  state: string | null
  product_interest: string[]
  assigned_agent_id: string | null
  lead_status: string
  archived_at: string | null
  not_on_whatsapp: boolean
  template_name: string
  template_body: string
  instance_name: string | null
  sender_name: string
  sender_enabled: boolean
  media_file_name: string | null
  media_mime_type: string | null
  media_data: Buffer | null
  flow_id: string | null
  flow_name: string | null
  run_status: string | null
  step_order: number | null
  total_steps: number | null
}

export type JobResult = {
  id: string
  status: 'sent' | 'failed' | 'retrying' | 'deferred' | 'cancelled'
  error?: string
  run_at?: string
}

export type RunSummary = { skipped: boolean; expired: number; queued: number; results: JobResult[] }

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
const inMinutes = (minutes: number) => new Date(Date.now() + minutes * 60_000)

function isTransient(error: unknown): boolean {
  return error instanceof EvolutionError
    && (error.status === 408 || error.status === 429 || error.status >= 500)
}

const saysNotOnWhatsApp = (message: string) => /"exists"\s*:\s*false/.test(message)
const saysDisconnected = (error: unknown) =>
  error instanceof EvolutionError
  && error.kind === 'http'
  && (error.status === 404 || /connection closed|not connected|does not exist/i.test(error.message))

class QueueRun {
  readonly results: JobResult[] = []
  private readonly safety = getWhatsAppSafetyConfig()
  private readonly live = new Map<string, LiveState>()
  /** When each number may send again. */
  private readonly readyAt = new Map<string, number>()
  private requeueQuotes = false

  constructor(private readonly sql: Sql) {}

  async process(deadline: number): Promise<void> {
    await this.loadRecentSends()
    while (Date.now() < deadline) {
      const now = Date.now()
      const busy = [...this.readyAt].filter(([, at]) => at > now)
      const id = await this.claimNext(busy.map(([sender]) => sender))
      if (id) {
        this.results.push(await this.processJob(id))
        if (this.requeueQuotes) {
          this.requeueQuotes = false
          await queuePendingAutoQuotes(this.sql)
        }
        continue
      }
      if (busy.length === 0 || !(await this.anythingDue())) return
      await sleep(Math.min(...busy.map(([, at]) => at)) - now)
    }
  }

  /** Keeps the gap across runs: the last run may have sent a moment ago. */
  private async loadRecentSends(): Promise<void> {
    const rows = await this.sql<{ sender: string; ms_ago: number }[]>`
      SELECT sender_profile_id AS sender,
             (extract(epoch FROM now() - max(sent_at)) * 1000)::int AS ms_ago
      FROM wa_jobs
      WHERE status = 'sent' AND sent_at > now() - interval '8 seconds'
      GROUP BY 1
    `
    for (const row of rows) this.readyAt.set(row.sender, Date.now() - row.ms_ago + sendGapMs())
  }

  /** The next due job whose number is free and whose earlier message has gone out. Quotes first. */
  private async claimNext(busySenders: string[]): Promise<string | null> {
    const [row] = await this.sql<{ id: string }[]>`
      WITH picked AS (
        SELECT j.id
        FROM wa_jobs j
        LEFT JOIN wa_jobs parent ON parent.id = j.depends_on
        WHERE j.status = 'pending'
          AND j.run_at <= now()
          AND (j.depends_on IS NULL OR parent.status = 'sent')
          AND j.sender_profile_id <> ALL(${busySenders}::uuid[])
        ORDER BY (j.kind = 'template'), j.run_at, j.created_at
        LIMIT 1
        FOR UPDATE OF j SKIP LOCKED
      )
      UPDATE wa_jobs j
      SET status = 'processing', processing_started_at = now()
      FROM picked
      WHERE j.id = picked.id
      RETURNING j.id
    `
    return row?.id ?? null
  }

  private async anythingDue(): Promise<boolean> {
    const rows = await this.sql`
      SELECT 1
      FROM wa_jobs j
      LEFT JOIN wa_jobs parent ON parent.id = j.depends_on
      WHERE j.status = 'pending' AND j.run_at <= now()
        AND (j.depends_on IS NULL OR parent.status = 'sent')
      LIMIT 1
    `
    return rows.length > 0
  }

  private async loadJob(id: string): Promise<JobPayload | undefined> {
    const [job] = await this.sql<JobPayload[]>`
      SELECT j.id, j.kind, j.body_rendered, j.description, j.depends_on,
             j.created_at < now() - make_interval(hours => ${HOLD_LIMIT_HOURS}) AS hold_expired,
             j.run_id, j.flow_step_id, j.lead_id, j.sender_profile_id,
             l.full_name, l.mobile, l.state, l.product_interest::text[],
             l.assigned_agent_id, l.status::text AS lead_status, l.archived_at, l.not_on_whatsapp,
             t.name AS template_name, t.body AS template_body,
             wi.instance_name,
             p.full_name AS sender_name, p.wa_enabled AND p.is_active AS sender_enabled,
             m.file_name AS media_file_name, m.mime_type AS media_mime_type,
             CASE WHEN j.kind <> 'text' THEN m.data END AS media_data,
             r.flow_id, f.name AS flow_name, r.status::text AS run_status,
             fs.step_order,
             CASE WHEN r.id IS NULL THEN NULL ELSE (
               SELECT count(*)::int FROM wa_flow_steps count_steps
               WHERE count_steps.flow_id = r.flow_id
             ) END AS total_steps
      FROM wa_jobs j
      JOIN leads l ON l.id = j.lead_id
      JOIN wa_templates t ON t.id = j.template_id
      JOIN profiles p ON p.id = j.sender_profile_id
      LEFT JOIN wa_instances wi ON wi.profile_id = j.sender_profile_id
      LEFT JOIN wa_media m ON m.id = t.media_id
      LEFT JOIN wa_flow_runs r ON r.id = j.run_id
      LEFT JOIN wa_flows f ON f.id = r.flow_id
      LEFT JOIN wa_flow_steps fs ON fs.id = j.flow_step_id
      WHERE j.id = ${id}::uuid
      LIMIT 1
    `
    return job
  }

  private async processJob(id: string): Promise<JobResult> {
    const job = await this.loadJob(id)
    if (!job) return this.fail({ id, kind: 'template' }, 'Job payload not found')
    const isQuote = job.kind !== 'template'

    if (job.run_id && job.run_status !== 'running') {
      await this.sql`
        UPDATE wa_jobs
        SET status = 'cancelled', last_error = NULL, processing_started_at = NULL
        WHERE id = ${job.id}::uuid
      `
      return { id: job.id, status: 'cancelled' }
    }

    const stopped = isQuote ? await this.stopQuote(job) : null
    if (stopped) return stopped

    const now = new Date()
    if (!isQuote) {
      const allowedAt = nextAllowedWhatsAppSendAt(now, this.safety.quietHours)
      if (allowedAt.getTime() > now.getTime()) {
        return this.defer(job, allowedAt, `Deferred by WhatsApp quiet hours (${this.safety.quietHours.label} MYT)`)
      }
    }
    if ((await this.sentToday(job.sender_profile_id)) >= this.safety.dailySendCap) {
      return this.defer(
        job,
        isQuote ? nextMytMidnight(now) : nextWhatsAppDailyWindowAt(now, this.safety.quietHours),
        `Deferred because this sender reached the daily cap of ${this.safety.dailySendCap}`
      )
    }

    const number = normalizeWhatsAppNumber(job.mobile)
    const guardError = this.guardError(job) ?? (number ? null : 'Lead has no valid mobile number')
    if (guardError) return this.fail(job, guardError)

    // A flow or one-off counts a dropped connection as a failed try. A quote waits instead.
    let attempt = 0
    if (!isQuote) {
      attempt = await this.countAttempt(job.id)
      if (!attempt) return { id: job.id, status: 'cancelled' }
    }

    const live = await this.liveState(job)
    if (live !== 'connected') {
      return isQuote ? this.hold(job) : this.retryOrFail(job, attempt, NOT_CONNECTED)
    }

    // Check the number before the first message: a typo in the form is the most common failure.
    if (!job.depends_on) {
      let exists: boolean | null
      try {
        exists = await isOnWhatsApp(job.instance_name!, number!)
      } catch (err) {
        if (isQuote) {
          if (saysDisconnected(err)) await this.markDown(job)
          return this.hold(job)
        }
        return this.handleSendError(job, attempt, err)
      }
      if (exists === false) return this.failNotOnWhatsApp(job)
      if (exists && job.not_on_whatsapp) await this.flagNotOnWhatsApp(job.lead_id, false)
    }

    if (isQuote) {
      attempt = await this.countAttempt(job.id)
      if (!attempt) return { id: job.id, status: 'cancelled' }
    }

    try {
      await this.send(job, number!)
    } catch (err) {
      return this.handleSendError(job, attempt, err)
    } finally {
      this.readyAt.set(job.sender_profile_id, Date.now() + sendGapMs())
    }

    try {
      await this.finish(job)
      return { id: job.id, status: 'sent' }
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err)
      return this.fail(
        job,
        `WhatsApp accepted the message, but CRM finalization failed; not retrying to avoid a duplicate: ${detail}`
      )
    }
  }

  private guardError(job: JobPayload): string | null {
    if (job.run_id && (!job.flow_id || !job.flow_step_id || !job.step_order)) {
      return 'Flow job is missing its run or step'
    }
    if (job.archived_at) return 'Lead is archived'
    if (job.lead_status === 'lost') return 'Lead is marked lost'
    if (job.assigned_agent_id !== job.sender_profile_id) return 'Lead is no longer assigned to this sender'
    if (!job.sender_enabled) return 'Sender is no longer WhatsApp-enabled'
    if (job.kind === 'document' && !job.media_data) return 'No brochure is attached to this plan’s message'
    return null
  }

  /** Reasons to drop a whole quote rather than fail one message. Null to carry on. */
  private async stopQuote(job: JobPayload): Promise<JobResult | null> {
    const closed = job.archived_at ? 'Lead is archived' : job.lead_status === 'lost' ? 'Lead is marked lost' : null
    const reassigned = job.assigned_agent_id !== job.sender_profile_id
    const reason = closed
      ?? ((await autoQuoteIsOn(this.sql)) ? null : 'Auto quote was switched off')
      ?? (reassigned ? 'The lead was reassigned' : null)
    if (!reason) return null

    await this.sql.begin(async (tx) => {
      const sent = await tx`
        SELECT 1 FROM wa_jobs
        WHERE lead_id = ${job.lead_id}::uuid AND kind = 'text' AND status = 'sent'
        LIMIT 1
      `
      await cancelOpenQuoteJobs(tx, job.lead_id, reason)
      if (sent.length > 0) {
        const note = `${reason} before the ${job.description ?? 'rest'} was sent`
        if (!closed) await systemRemark(tx, job.lead_id, `${note}, please send it manually`)
        await setAutoQuoteStatus(tx, job.lead_id, 'sent', note)
      } else if (reason === 'The lead was reassigned') {
        // Nothing has gone out, so the new owner's number sends it instead.
        await setAutoQuoteStatus(tx, job.lead_id, 'pending', null)
        this.requeueQuotes = true
      } else {
        const note = closed ?? `${reason}, send quote manually`
        if (!closed) await systemRemark(tx, job.lead_id, note)
        await setAutoQuoteStatus(tx, job.lead_id, 'skipped', note)
      }
    })
    return { id: job.id, status: 'cancelled', error: reason }
  }

  private async sentToday(senderId: string): Promise<number> {
    const [row] = await this.sql<{ sent_count: number }[]>`
      SELECT count(*)::int AS sent_count
      FROM wa_jobs
      WHERE sender_profile_id = ${senderId}::uuid
        AND status = 'sent'
        AND sent_at >= (
          date_trunc('day', now() AT TIME ZONE 'Asia/Kuala_Lumpur')
          AT TIME ZONE 'Asia/Kuala_Lumpur'
        )
    `
    return row.sent_count
  }

  /** Returns the attempt number, or 0 if the job was cancelled in the meantime. */
  private async countAttempt(id: string): Promise<number> {
    const [row] = await this.sql<{ attempts: number }[]>`
      UPDATE wa_jobs
      SET attempts = attempts + 1, last_error = NULL
      WHERE id = ${id}::uuid AND status = 'processing'
      RETURNING attempts
    `
    return row?.attempts ?? 0
  }

  private async liveState(job: JobPayload): Promise<LiveState> {
    if (!job.instance_name) return 'disconnected'
    let state = this.live.get(job.sender_profile_id)
    if (!state) {
      state = await checkConnection(this.sql, job.instance_name)
      this.live.set(job.sender_profile_id, state)
    }
    return state
  }

  private async markDown(job: JobPayload): Promise<void> {
    this.live.set(job.sender_profile_id, 'disconnected')
    if (job.instance_name) await markDisconnected(this.sql, job.instance_name)
  }

  private async send(job: JobPayload, number: string): Promise<void> {
    const text = job.kind === 'text'
      ? job.body_rendered ?? ''
      : job.kind === 'document'
        ? ''
        : renderWhatsAppTemplate(job.template_body, {
            full_name: job.full_name,
            agent_name: job.sender_name,
            state: job.state,
            product_interest: job.product_interest,
          }).text

    if (job.media_data && job.media_file_name && job.media_mime_type) {
      await sendMedia(job.instance_name!, {
        number,
        mimeType: job.media_mime_type,
        fileName: job.media_file_name,
        base64: job.media_data.toString('base64'),
        caption: text,
      })
    } else {
      await sendText(job.instance_name!, number, text)
    }
  }

  private async handleSendError(job: JobPayload, attempt: number, err: unknown): Promise<JobResult> {
    const message = err instanceof Error ? err.message : String(err)
    if (saysNotOnWhatsApp(message)) return this.failNotOnWhatsApp(job)

    if (job.kind !== 'template') {
      if (saysDisconnected(err)) {
        await this.markDown(job)
        return this.hold(job)
      }
      if (err instanceof EvolutionError && err.kind === 'unreachable') return this.hold(job)
      if (err instanceof EvolutionError && err.kind === 'ambiguous') {
        return this.fail(job, 'WhatsApp didn’t confirm it. Check the chat before sending it again')
      }
    }
    return isTransient(err) ? this.retryOrFail(job, attempt, message) : this.fail(job, message)
  }

  private async retryOrFail(job: JobPayload, attempt: number, message: string): Promise<JobResult> {
    if (attempt >= this.safety.maxAttempts) return this.fail(job, message)
    const candidate = inMinutes(retryBackoffMinutes(attempt))
    const runAt = job.kind === 'template'
      ? nextAllowedWhatsAppSendAt(candidate, this.safety.quietHours)
      : candidate
    const error = message.slice(0, 1000)
    await this.sql.begin(async (tx) => {
      await tx`
        UPDATE wa_jobs
        SET status = 'pending', run_at = ${runAt}, last_error = ${error}, processing_started_at = NULL
        WHERE id = ${job.id}::uuid AND status = 'processing'
      `
      if (job.run_id) {
        await tx`
          UPDATE wa_flow_runs
          SET last_error = ${`Send attempt ${attempt} of ${this.safety.maxAttempts} failed; retry scheduled: ${error}`.slice(0, 1000)}
          WHERE id = ${job.run_id}::uuid AND status = 'running'
        `
      }
    })
    return { id: job.id, status: 'retrying', error: message, run_at: runAt.toISOString() }
  }

  private async defer(job: { id: string }, runAt: Date, reason: string): Promise<JobResult> {
    await this.sql`
      UPDATE wa_jobs
      SET status = 'pending', run_at = ${runAt},
          last_error = ${reason.slice(0, 1000)}, processing_started_at = NULL
      WHERE id = ${job.id}::uuid AND status = 'processing'
    `
    return { id: job.id, status: 'deferred', error: reason, run_at: runAt.toISOString() }
  }

  /** A quote waits for the number to come back, looking again every few minutes. */
  private async hold(job: JobPayload): Promise<JobResult> {
    if (job.hold_expired) {
      return this.fail(job, `WhatsApp wasn’t connected for ${HOLD_LIMIT_HOURS} hours`)
    }
    return this.defer(job, inMinutes(HOLD_MINUTES), `Waiting for ${job.sender_name}’s WhatsApp to connect`)
  }

  private async flagNotOnWhatsApp(leadId: string, value: boolean): Promise<void> {
    await this.sql`UPDATE leads SET not_on_whatsapp = ${value} WHERE id = ${leadId}::uuid`
  }

  private async failNotOnWhatsApp(job: JobPayload): Promise<JobResult> {
    await this.flagNotOnWhatsApp(job.lead_id, true)
    if (job.kind === 'template') {
      await systemRemark(this.sql, job.lead_id, `${NOT_ON_WHATSAPP}. Please call instead`)
    }
    return this.fail(job, `${NOT_ON_WHATSAPP}. Please call instead`)
  }

  /** Fails a message and whatever was waiting on it. */
  async fail(
    job: Pick<JobPayload, 'id' | 'kind'> & Partial<JobPayload>,
    message: string
  ): Promise<JobResult> {
    const error = message.slice(0, 1000)
    await this.sql.begin(async (tx) => {
      const [row] = await tx<{ run_id: string | null }[]>`
        UPDATE wa_jobs
        SET status = 'failed', last_error = ${error}, processing_started_at = NULL
        WHERE id = ${job.id}::uuid AND status = 'processing'
        RETURNING run_id
      `
      if (!row) return
      if (row.run_id) {
        await tx`
          UPDATE wa_flow_runs
          SET status = 'failed', last_error = ${error}, finished_at = now()
          WHERE id = ${row.run_id}::uuid AND status = 'running'
        `
      }
      if (job.kind === 'template' || !job.lead_id) return
      await tx`
        WITH RECURSIVE waiting AS (
          SELECT id FROM wa_jobs WHERE depends_on = ${job.id}::uuid
          UNION ALL
          SELECT j.id FROM wa_jobs j JOIN waiting w ON j.depends_on = w.id
        )
        UPDATE wa_jobs
        SET status = 'cancelled', last_error = 'The message before it wasn’t sent'
        WHERE id IN (SELECT id FROM waiting) AND status = 'pending'
      `
      await systemRemark(tx, job.lead_id, `WhatsApp ${job.description ?? 'message'} not sent: ${error}`)
      await settleAutoQuote(tx, job.lead_id)
    })
    return { id: job.id, status: 'failed', error: message }
  }

  private async finish(job: JobPayload): Promise<void> {
    await this.sql.begin(async (tx) => {
      await tx`
        UPDATE wa_jobs
        SET status = 'sent', sent_at = now(), last_error = NULL, processing_started_at = NULL
        WHERE id = ${job.id}::uuid
      `
      if (job.kind !== 'template') {
        await tx`
          INSERT INTO activities (lead_id, user_id, type, content)
          VALUES (
            ${job.lead_id}::uuid, NULL, 'wa_message',
            ${`WhatsApp ${job.description ?? 'message'} sent from ${job.sender_name}’s number`}
          )
        `
        await settleAutoQuote(tx, job.lead_id)
        return
      }

      await tx`
        INSERT INTO activities (lead_id, user_id, type, content)
        VALUES (
          ${job.lead_id}::uuid,
          ${job.sender_profile_id}::uuid,
          'wa_message',
          ${
            job.run_id
              ? `WhatsApp template “${job.template_name}” sent by ${job.sender_name} (flow “${job.flow_name}”, step ${job.step_order} of ${job.total_steps})`
              : `WhatsApp template “${job.template_name}” sent by ${job.sender_name}`
          }
        )
      `
      if (!job.run_id || !job.flow_id || !job.step_order) return

      const [runningRun] = await tx<{ id: string }[]>`
        UPDATE wa_flow_runs
        SET current_step = ${job.step_order}, last_error = NULL
        WHERE id = ${job.run_id}::uuid AND status = 'running'
        RETURNING id
      `
      if (!runningRun) return

      const [nextStep] = await tx<{ id: string; template_id: string; delay_minutes: number }[]>`
        SELECT id, template_id, delay_minutes
        FROM wa_flow_steps
        WHERE flow_id = ${job.flow_id}::uuid
          AND step_order > ${job.step_order}
        ORDER BY step_order
        LIMIT 1
      `
      if (!nextStep) {
        await tx`
          UPDATE wa_flow_runs
          SET status = 'completed', finished_at = now()
          WHERE id = ${job.run_id}::uuid AND status = 'running'
        `
        return
      }
      const runAt = nextAllowedWhatsAppSendAt(
        inMinutes(jitteredDelayMinutes(nextStep.delay_minutes)),
        this.safety.quietHours
      )
      await tx`
        INSERT INTO wa_jobs (run_id, flow_step_id, lead_id, template_id, sender_profile_id, run_at)
        VALUES (
          ${job.run_id}::uuid, ${nextStep.id}::uuid, ${job.lead_id}::uuid,
          ${nextStep.template_id}::uuid, ${job.sender_profile_id}::uuid, ${runAt}
        )
      `
    })
  }

  /** A run that died mid-send: never resent, because the message may have gone out. */
  async failInterrupted(): Promise<number> {
    const jobs = await this.sql<Pick<JobPayload, 'id' | 'kind' | 'lead_id' | 'description'>[]>`
      SELECT id, kind, lead_id, description
      FROM wa_jobs
      WHERE status = 'processing' AND processing_started_at <= now() - interval '15 minutes'
    `
    for (const job of jobs) {
      await this.fail(
        job,
        'Worker execution was interrupted; message was not retried to avoid duplicate delivery'
      )
    }
    return jobs.length
  }
}

export async function runWhatsAppQueue(sql: Sql, budgetMs = RUN_BUDGET_MS): Promise<RunSummary> {
  const deadline = Date.now() + budgetMs
  const token = randomUUID()
  const locked = await sql`
    UPDATE wa_worker_lock
    SET token = ${token}::uuid, locked_until = now() + make_interval(mins => ${LOCK_MINUTES})
    WHERE id AND locked_until <= now()
    RETURNING id
  `
  if (locked.length === 0) return { skipped: true, expired: 0, queued: 0, results: [] }

  const run = new QueueRun(sql)
  try {
    const expired = await run.failInterrupted()
    await refreshConnections(sql)
    const queued = await queuePendingAutoQuotes(sql)
    await run.process(deadline)
    return { skipped: false, expired, queued, results: run.results }
  } finally {
    await sql`
      UPDATE wa_worker_lock SET locked_until = '-infinity' WHERE token = ${token}::uuid
    `
  }
}
