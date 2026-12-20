import { NextRequest, NextResponse } from 'next/server'
import { requireAuth } from '@/lib/auth/admin-guard'
import { withUser } from '@/lib/db/rls'
import { isUuid } from '@/lib/validation'
import { settleSuggestion } from '@/lib/wa/chats'

/** Dismisses a suggested reply. Body: `{ chat_id }`. */
export async function DELETE(req: NextRequest, { params }: { params: Promise<{ id: string }> }): Promise<NextResponse> {
  const { profile, error } = await requireAuth(req)
  if (error) return error
  const { id } = await params
  const body = await req.json().catch(() => null) as { chat_id?: unknown } | null
  const chatId = body?.chat_id
  if (!isUuid(id) || !isUuid(chatId)) return NextResponse.json({ error: 'Invalid id' }, { status: 400 })
  const done = await withUser(profile.id, (tx) => settleSuggestion(tx, id, chatId, 'dismissed', profile.id))
  return done ? NextResponse.json({ ok: true }) : NextResponse.json({ error: 'Not found' }, { status: 404 })
}
