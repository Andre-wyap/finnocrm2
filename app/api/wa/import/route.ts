import { NextRequest, NextResponse } from 'next/server'
import { requireAuth } from '@/lib/auth/admin-guard'
import { withUser } from '@/lib/db/rls'

/** How many past messages have been imported from this user's number so far. */
export async function GET(req: NextRequest): Promise<NextResponse> {
  const { profile, error } = await requireAuth(req)
  if (error) return error
  const [row] = await withUser(profile.id, (tx) => tx<{ chats: number; messages: number; oldest: string | null }[]>`
    SELECT count(DISTINCT m.chat_id)::int AS chats, count(*)::int AS messages, min(m.sent_at) AS oldest
    FROM wa_messages m JOIN wa_chats c ON c.id = m.chat_id
    WHERE c.owner_profile_id = ${profile.id}::uuid AND m.source = 'history'
  `)
  return NextResponse.json(row)
}
