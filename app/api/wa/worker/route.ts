import { NextRequest, NextResponse } from 'next/server'
import { timingSafeEqual } from 'node:crypto'
import intakeSql from '@/lib/db/intake'
import { saveDueFiles } from '@/lib/wa/files'
import { runWhatsAppQueue, type JobResult } from '@/lib/wa/queue'
import { getWhatsAppSafetyConfig } from '@/lib/wa/schedule'
import { suggestReplies } from '@/lib/wa/smart-reply'

function validWorkerSecret(req: NextRequest): boolean {
  const expected = process.env.WA_WORKER_SECRET
  const actual = req.headers.get('x-worker-secret')
  if (!expected || !actual) return false
  const expectedBytes = Buffer.from(expected)
  const actualBytes = Buffer.from(actual)
  return expectedBytes.length === actualBytes.length && timingSafeEqual(expectedBytes, actualBytes)
}

export async function GET(req: NextRequest): Promise<NextResponse> {
  if (!validWorkerSecret(req)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  const safety = getWhatsAppSafetyConfig()
  return NextResponse.json({
    ok: true,
    daily_send_cap: safety.dailySendCap,
    quiet_hours: safety.quietHours.label,
    max_attempts: safety.maxAttempts,
  })
}

export async function POST(req: NextRequest): Promise<NextResponse> {
  if (!validWorkerSecret(req)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  // Neither holds up the messages being sent, and neither can fail the run.
  void saveDueFiles(intakeSql)
  void suggestReplies(intakeSql)
  const run = await runWhatsAppQueue(intakeSql)
  const count = (status: JobResult['status']) =>
    run.results.filter((item) => item.status === status).length

  return NextResponse.json({
    skipped: run.skipped,
    expired: run.expired,
    quotes_queued: run.queued,
    claimed: run.results.length,
    sent: count('sent'),
    failed: count('failed'),
    retrying: count('retrying'),
    deferred: count('deferred'),
    cancelled: count('cancelled'),
    results: run.results,
  })
}
