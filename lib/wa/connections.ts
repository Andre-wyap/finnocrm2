import type { Sql } from 'postgres'
import { EvolutionError, getConnectionState, inboxIsConfigured, setInboxWebhook } from '@/lib/wa/evolution'
import type { WaInstanceStatus } from '@/types'

// Whether each user's number is really connected, asked from Evolution by the
// worker. wa_instances.status alone goes stale when a phone logs out by itself.

export type LiveState = 'connected' | 'disconnected' | 'unreachable'

const REFRESH_MINUTES = 10

async function saveState(sql: Sql, instanceName: string, status: WaInstanceStatus): Promise<void> {
  await sql`
    UPDATE wa_instances
    SET status = ${status}::wa_instance_status,
        connected_at = ${status === 'connected' ? sql`COALESCE(connected_at, now())` : sql`NULL`},
        status_checked_at = now()
    WHERE instance_name = ${instanceName}
  `
}

export async function checkConnection(sql: Sql, instanceName: string): Promise<LiveState> {
  let status: WaInstanceStatus
  try {
    const state = await getConnectionState(instanceName)
    // 'unknown' is not an answer, so the stored status is left alone.
    if (state === 'unknown') return 'unreachable'
    status = state === 'open' ? 'connected' : state === 'connecting' ? 'connecting' : 'disconnected'
  } catch (err) {
    if (!(err instanceof EvolutionError) || err.status !== 404) return 'unreachable'
    status = 'disconnected' // Evolution doesn't know this instance any more
  }
  await saveState(sql, instanceName, status)
  return status === 'connected' ? 'connected' : 'disconnected'
}

export async function markDisconnected(sql: Sql, instanceName: string): Promise<void> {
  await saveState(sql, instanceName, 'disconnected')
}

/**
 * Keeps stored statuses fresh: connected numbers are rechecked every 10 minutes,
 * the others on every run, so a reconnected phone can send again straight away.
 * Also sets the inbox webhook again, in case Evolution missed it earlier.
 */
export async function refreshConnections(sql: Sql): Promise<void> {
  const rows = await sql<{ instance_name: string; inbox: boolean }[]>`
    SELECT wi.instance_name, p.wa_inbox_enabled AS inbox
    FROM wa_instances wi
    JOIN profiles p ON p.id = wi.profile_id AND p.is_active AND p.wa_enabled
    WHERE wi.status <> 'connected'
       OR wi.status_checked_at IS NULL
       OR wi.status_checked_at < now() - make_interval(mins => ${REFRESH_MINUTES})
    ORDER BY wi.status_checked_at NULLS FIRST
    LIMIT 10
  `
  const inboxReady = inboxIsConfigured()
  await Promise.all(rows.map(async (row) => {
    const state = await checkConnection(sql, row.instance_name)
    if (state !== 'connected' || !row.inbox || !inboxReady) return
    await setInboxWebhook(row.instance_name, true).catch(() =>
      console.error('[wa/connections] Could not set the inbox webhook'))
  }))
}
