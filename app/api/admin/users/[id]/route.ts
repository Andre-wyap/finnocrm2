import { NextRequest, NextResponse } from 'next/server'
import { requireAdmin } from '@/lib/auth/admin-guard'
import { withUser } from '@/lib/db/rls'
import { adminAuth } from '@/lib/firebase/admin'
import { isUuid } from '@/lib/validation'
import { logoutInstance, deleteInstance, inboxIsConfigured, setInboxWebhook } from '@/lib/wa/evolution'
import type { Role } from '@/types'

const VALID_ROLES = new Set<Role>(['agent', 'team_leader', 'subadmin', 'admin'])
const TEAM_LEADER_ROLES = new Set<Role>(['team_leader', 'subadmin', 'admin'])

export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
): Promise<NextResponse> {
  const { profile: adminProfile, error } = await requireAdmin(req)
  if (error) return error

  const { id } = await params
  if (!isUuid(id)) {
    return NextResponse.json({ error: 'Invalid user id' }, { status: 400 })
  }

  let body: {
    full_name?: string
    role?: Role
    team_id?: string | null
    is_active?: boolean
    wa_enabled?: boolean
    wa_inbox_enabled?: boolean
  }
  try { body = await req.json() } catch {
    return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 })
  }

  const normalizedFullName = body.full_name !== undefined ? body.full_name.trim() : undefined
  if (normalizedFullName !== undefined && !normalizedFullName) {
    return NextResponse.json({ error: 'full_name cannot be empty' }, { status: 422 })
  }
  if (body.role !== undefined && !VALID_ROLES.has(body.role)) {
    return NextResponse.json({ error: 'Invalid role' }, { status: 422 })
  }
  if (body.is_active !== undefined && typeof body.is_active !== 'boolean') {
    return NextResponse.json({ error: 'is_active must be a boolean' }, { status: 422 })
  }
  if (body.wa_enabled !== undefined && typeof body.wa_enabled !== 'boolean') {
    return NextResponse.json({ error: 'wa_enabled must be a boolean' }, { status: 422 })
  }
  if (body.wa_inbox_enabled !== undefined && typeof body.wa_inbox_enabled !== 'boolean') {
    return NextResponse.json({ error: 'wa_inbox_enabled must be a boolean' }, { status: 422 })
  }
  if (body.wa_inbox_enabled && !inboxIsConfigured()) {
    return NextResponse.json({ error: 'The inbox isn’t set up on the server yet.' }, { status: 503 })
  }

  const hasTeamId = 'team_id' in body
  if (hasTeamId && body.team_id !== null && body.team_id !== undefined && typeof body.team_id !== 'string') {
    return NextResponse.json({ error: 'team_id must be a UUID or null' }, { status: 422 })
  }
  const normalizedTeamId = hasTeamId
    ? typeof body.team_id === 'string' && body.team_id.trim() !== ''
      ? body.team_id.trim()
      : null
    : undefined
  if (normalizedTeamId !== undefined && normalizedTeamId !== null && !isUuid(normalizedTeamId)) {
    return NextResponse.json({ error: 'Invalid team_id' }, { status: 422 })
  }

  // Fetch current state (need firebase_uid for potential disable)
  const existing = await withUser(adminProfile.id, async (tx) => {
    const rows = await tx<{ firebase_uid: string; is_active: boolean; role: Role; team_id: string | null; wa_enabled: boolean }[]>`
      SELECT firebase_uid, is_active, role, team_id, wa_enabled FROM profiles WHERE id = ${id}::uuid LIMIT 1
    `
    return rows[0] ?? null
  })

  if (!existing) return NextResponse.json({ error: 'User not found' }, { status: 404 })

  if (body.wa_inbox_enabled && !(body.wa_enabled ?? existing.wa_enabled)) {
    return NextResponse.json({ error: 'Turn on WhatsApp for this user first.' }, { status: 409 })
  }

  if (normalizedTeamId) {
    const [team] = await withUser(adminProfile.id, (tx) =>
      tx<{ id: string }[]>`SELECT id FROM teams WHERE id = ${normalizedTeamId}::uuid LIMIT 1`
    )
    if (!team) return NextResponse.json({ error: 'team_id does not exist' }, { status: 422 })
  }

  // Build update object — only include provided fields
  const updates: Record<string, unknown> = {}
  if (normalizedFullName !== undefined) updates.full_name = normalizedFullName
  if (body.role !== undefined) updates.role = body.role
  if (hasTeamId) updates.team_id = normalizedTeamId ?? null
  if (body.is_active !== undefined) updates.is_active = body.is_active
  if (body.wa_enabled !== undefined) updates.wa_enabled = body.wa_enabled
  if (body.wa_inbox_enabled !== undefined) updates.wa_inbox_enabled = body.wa_inbox_enabled
  // Turning WhatsApp back on later must not quietly bring the inbox back too.
  if (body.wa_enabled === false) updates.wa_inbox_enabled = false

  if (Object.keys(updates).length === 0) {
    return NextResponse.json({ error: 'Nothing to update' }, { status: 400 })
  }

  await withUser(adminProfile.id, async (tx) => {
    await tx`UPDATE profiles SET ${tx(updates)} WHERE id = ${id}::uuid`

    // Auto quote needs an active user with WhatsApp. Switch it off here so the
    // landing page's leads go to the unassigned pool instead (§8c).
    if (body.is_active === false || body.wa_enabled === false) {
      await tx`UPDATE auto_quote_sources SET is_active = false WHERE profile_id = ${id}::uuid`
    }

    // Keep teams.subadmin_id in sync when a team leader is assigned, moved,
    // demoted, or deactivated.
    const newRole = body.role ?? existing.role
    const newTeamId = hasTeamId ? (normalizedTeamId ?? null) : existing.team_id
    const newIsActive = body.is_active ?? existing.is_active

    if (!newIsActive || !TEAM_LEADER_ROLES.has(newRole) || !newTeamId) {
      await tx`UPDATE teams SET subadmin_id = NULL WHERE subadmin_id = ${id}::uuid`
    } else {
      await tx`UPDATE teams SET subadmin_id = NULL WHERE subadmin_id = ${id}::uuid AND id <> ${newTeamId}::uuid`
      await tx`UPDATE teams SET subadmin_id = ${id}::uuid WHERE id = ${newTeamId}::uuid`
    }
  })

  // Disable Firebase account if deactivating
  if (body.is_active === false && existing.is_active) {
    await adminAuth.updateUser(existing.firebase_uid, { disabled: true }).catch((e) =>
      console.error('[admin/users PATCH] Firebase disable failed:', e)
    )
  }
  // Re-enable Firebase account if reactivating
  if (body.is_active === true && !existing.is_active) {
    await adminAuth.updateUser(existing.firebase_uid, { disabled: false }).catch((e) =>
      console.error('[admin/users PATCH] Firebase enable failed:', e)
    )
  }

  // Turning the WhatsApp gate off also logs the user's Evolution instance out
  // (best-effort — an unreachable Evolution server must not block the toggle).
  if (body.wa_enabled === false) {
    const [inst] = await withUser(adminProfile.id, (tx) =>
      tx<{ instance_name: string }[]>`
        SELECT instance_name FROM wa_instances WHERE profile_id = ${id}::uuid LIMIT 1
      `
    )
    if (inst) {
      await logoutInstance(inst.instance_name).catch(() => {})
      await deleteInstance(inst.instance_name).catch((e) =>
        console.error('[admin/users PATCH] Evolution teardown failed:', e)
      )
      await withUser(adminProfile.id, async (tx) => {
        await tx`
          UPDATE wa_instances
          SET status = 'disconnected', phone_number = NULL, connected_at = NULL
          WHERE profile_id = ${id}::uuid
        `
      })
    }
  }

  // Best-effort: the webhook also checks the permission on every message, and the
  // worker switches it on again once the number is connected.
  if (body.wa_inbox_enabled !== undefined && body.wa_enabled !== false && inboxIsConfigured()) {
    const [inst] = await withUser(adminProfile.id, (tx) =>
      tx<{ instance_name: string }[]>`
        SELECT instance_name FROM wa_instances
        WHERE profile_id = ${id}::uuid AND status <> 'disconnected'
      `
    )
    if (inst) {
      await setInboxWebhook(inst.instance_name, body.wa_inbox_enabled).catch((e) =>
        console.error('[admin/users PATCH] Could not change the inbox webhook:', e)
      )
    }
  }

  return NextResponse.json({ ok: true })
}

export async function DELETE(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
): Promise<NextResponse> {
  const { profile: adminProfile, error } = await requireAdmin(req)
  if (error) return error

  const { id } = await params
  if (!isUuid(id)) {
    return NextResponse.json({ error: 'Invalid user id' }, { status: 400 })
  }

  if (id === adminProfile.id) {
    return NextResponse.json({ error: 'You cannot delete your own account.' }, { status: 400 })
  }

  // Resolve the Firebase UID before the row is gone.
  const existing = await withUser(adminProfile.id, async (tx) => {
    const rows = await tx<{ firebase_uid: string }[]>`
      SELECT firebase_uid FROM profiles WHERE id = ${id}::uuid LIMIT 1
    `
    return rows[0] ?? null
  })

  if (!existing) return NextResponse.json({ error: 'User not found' }, { status: 404 })

  // Delete the profile row. leads.assigned_agent_id / assigned_by and
  // teams.subadmin_id are ON DELETE SET NULL, but activities.user_id is
  // ON DELETE RESTRICT — a user who has logged any activity cannot be hard
  // deleted (we preserve lead history). Catch that FK violation (23503) and
  // tell the admin to deactivate instead.
  try {
    await withUser(adminProfile.id, async (tx) => {
      await tx`DELETE FROM profiles WHERE id = ${id}::uuid`
    })
  } catch (err: unknown) {
    if ((err as { code?: string })?.code === '23503') {
      return NextResponse.json(
        {
          error:
            'This user has activity history and cannot be deleted. Deactivate them instead to preserve lead records.',
        },
        { status: 409 }
      )
    }
    console.error('[admin/users DELETE] DB delete failed:', err)
    return NextResponse.json({ error: 'Failed to delete user' }, { status: 500 })
  }

  // Remove the Firebase account (non-fatal — the profile is already gone, which
  // is what the app reads; a leftover Firebase user simply can't sign in to any
  // profile).
  await adminAuth.deleteUser(existing.firebase_uid).catch((e) =>
    console.error('[admin/users DELETE] Firebase delete failed:', e)
  )

  return NextResponse.json({ ok: true })
}
