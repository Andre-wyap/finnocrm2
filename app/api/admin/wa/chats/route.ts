import { NextRequest, NextResponse } from 'next/server'
import { requireAdmin } from '@/lib/auth/admin-guard'
import { withUser } from '@/lib/db/rls'
import { isUuidArray } from '@/lib/validation'

/** Deletes chats and their messages for good. The only way a chat is ever deleted. */
export async function DELETE(req: NextRequest): Promise<NextResponse> {
  const { profile, error } = await requireAdmin(req)
  if (error) return error

  const body = await req.json().catch(() => null) as { chat_ids?: unknown } | null
  const ids = body?.chat_ids
  if (!isUuidArray(ids) || ids.length === 0 || ids.length > 500) {
    return NextResponse.json({ error: 'chat_ids must be 1 to 500 chat ids' }, { status: 422 })
  }
  const rows = await withUser(profile.id, (tx) =>
    tx`DELETE FROM wa_chats WHERE id = ANY(${ids}::uuid[]) RETURNING id`
  )
  return NextResponse.json({ deleted: rows.length })
}
