import { NextRequest, NextResponse } from 'next/server'
import { requireAuth } from '@/lib/auth/admin-guard'
import intakeSql from '@/lib/db/intake'
import { withUser } from '@/lib/db/rls'
import { assignLead } from '@/lib/leads/assign'
import { isUuid } from '@/lib/validation'
import { linkChatsToAssignedLeads } from '@/lib/wa/inbox'

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
): Promise<NextResponse> {
  const { profile, error } = await requireAuth(req)
  if (error) return error

  if (profile.role === 'agent') {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const { id } = await params
  if (!isUuid(id)) {
    return NextResponse.json({ error: 'Invalid lead id' }, { status: 400 })
  }

  let body: { agent_id?: string }
  try { body = await req.json() } catch {
    return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 })
  }

  const targetId = body.agent_id?.trim()
  if (!targetId) return NextResponse.json({ error: 'agent_id is required' }, { status: 422 })
  if (!isUuid(targetId)) return NextResponse.json({ error: 'Invalid agent_id' }, { status: 422 })

  const result = await withUser(profile.id, (tx) => assignLead(tx, profile, id, targetId))
  if (!result.ok) {
    return NextResponse.json(
      { error: result.reason === 'user' ? 'User not found or inactive' : 'Lead not found or not accessible' },
      { status: 404 }
    )
  }

  await linkChatsToAssignedLeads(intakeSql, targetId)

  return NextResponse.json({ ok: true })
}
