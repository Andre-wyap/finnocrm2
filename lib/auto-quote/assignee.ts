import type { Sql } from 'postgres'

export type AutoAssignee = { id: string; full_name: string; team_id: string | null }

/**
 * The user linked to this landing page in Manage Users, or null when the
 * source isn't the auto quote page, it's switched off, or the user can no
 * longer take leads. Null means the unassigned pool.
 */
export async function findAutoAssignee(sql: Sql, source: string): Promise<AutoAssignee | null> {
  const [row] = await sql<AutoAssignee[]>`
    SELECT p.id, p.full_name, p.team_id
    FROM auto_quote_sources q
    JOIN profiles p ON p.id = q.profile_id
    WHERE q.source = ${source}
      AND q.is_active
      AND p.is_active
      AND p.wa_enabled
    LIMIT 1
  `
  return row ?? null
}
