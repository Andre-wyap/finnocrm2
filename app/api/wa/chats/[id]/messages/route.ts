import { NextRequest, NextResponse } from 'next/server'
import { requireAuth } from '@/lib/auth/admin-guard'
import { isUuid } from '@/lib/validation'
import { MAX_MESSAGE, sendChatMessage } from '@/lib/wa/send'

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
): Promise<NextResponse> {
  const { profile, error } = await requireAuth(req)
  if (error) return error
  const { id } = await params
  if (!isUuid(id)) return NextResponse.json({ error: 'Invalid chat id' }, { status: 400 })

  const body = await req.json().catch(() => null) as { text?: unknown; suggestion_id?: unknown } | null
  const text = typeof body?.text === 'string' ? body.text.trim() : ''
  if (!text) return NextResponse.json({ error: 'Write a message first.' }, { status: 422 })
  if (text.length > MAX_MESSAGE) {
    return NextResponse.json({ error: `Keep it under ${MAX_MESSAGE} characters.` }, { status: 422 })
  }

  const suggestionId = isUuid(body?.suggestion_id) ? body.suggestion_id : null
  const result = await sendChatMessage(profile, id, text, suggestionId)
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status })
  return NextResponse.json({ ok: true, ...(result.warning && { warning: result.warning }) }, { status: 201 })
}
