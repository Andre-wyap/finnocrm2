import type { TransactionSql } from 'postgres'

type Assigned = { ok: true; name: string } | { ok: false; reason: 'user' | 'lead' }

/** Assigns a lead as the signed-in user: RLS and get_assignable_users() decide what's allowed. */
export async function assignLead(
  tx: TransactionSql, by: { id: string; full_name: string }, leadId: string, targetId: string
): Promise<Assigned> {
  const [target] = await tx<{ full_name: string; team_id: string | null }[]>`
    SELECT full_name, team_id FROM get_assignable_users() WHERE id = ${targetId}::uuid LIMIT 1
  `
  if (!target) return { ok: false, reason: 'user' }
  const [current] = await tx<{ assigned_agent_id: string | null }[]>`
    SELECT assigned_agent_id FROM leads WHERE id = ${leadId}::uuid LIMIT 1
  `
  if (!current) return { ok: false, reason: 'lead' }

  // team_id follows the assignee's team — a no-op for in-team assignment,
  // and how a subadmin/admin moves a lead's owning team across teams (§9).
  // source is untouched.
  const rows = await tx`
    UPDATE leads
    SET assigned_agent_id = ${targetId}::uuid,
        assigned_by       = ${by.id}::uuid,
        assigned_at       = now(),
        team_id           = ${target.team_id}::uuid,
        status = CASE WHEN status = 'unassigned' THEN 'lead'::lead_status ELSE status END
    WHERE id = ${leadId}::uuid
    RETURNING id
  `
  if (rows.length === 0) return { ok: false, reason: 'lead' }
  await tx`
    INSERT INTO activities (lead_id, user_id, type, content)
    VALUES (${leadId}::uuid, ${by.id}::uuid, 'assignment',
            ${`${by.full_name} ${current.assigned_agent_id ? 'reassigned' : 'assigned'} this lead to ${target.full_name}`})
  `
  return { ok: true, name: target.full_name }
}
