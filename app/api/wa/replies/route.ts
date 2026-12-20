import { NextRequest, NextResponse } from 'next/server'
import { requireAuth } from '@/lib/auth/admin-guard'
import { withUser } from '@/lib/db/rls'

/** Approved answers for the chat screen. RLS needs the inbox permission; admins would also see drafts, hence the filter. */
export async function GET(req: NextRequest): Promise<NextResponse> {
  const { profile, error } = await requireAuth(req)
  if (error) return error
  const rows = await withUser(profile.id, (tx) => tx`
    SELECT id, topic, summary, body, keywords FROM wa_common_replies
    WHERE status = 'approved' AND is_active ORDER BY topic
  `)
  return NextResponse.json(rows)
}
