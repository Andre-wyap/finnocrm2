import { NextRequest, NextResponse } from 'next/server'
import { requireAdmin } from '@/lib/auth/admin-guard'
import { withUser } from '@/lib/db/rls'
import { isUuid } from '@/lib/validation'
import { parseReply } from '@/lib/wa/knowledge'

type Params = { params: Promise<{ id: string }> }
const notFound = () => NextResponse.json({ error: 'Answer not found' }, { status: 404 })

/** `{ status }` approves or un-approves; otherwise saves the wording, with an optional status. */
export async function PATCH(req: NextRequest, { params }: Params): Promise<NextResponse> {
  const { profile, error } = await requireAdmin(req)
  if (error) return error
  const { id } = await params
  if (!isUuid(id)) return notFound()

  const body = await req.json().catch(() => null) as Record<string, unknown> | null
  const status = body?.status
  if (status !== undefined && status !== 'draft' && status !== 'approved') {
    return NextResponse.json({ error: 'Invalid status' }, { status: 422 })
  }
  const statusOnly = status !== undefined && Object.keys(body!).length === 1
  const input = statusOnly ? null : parseReply(body)
  if (input && 'error' in input) return NextResponse.json(input, { status: 422 })

  try {
    const rows = await withUser(profile.id, (tx) => tx`
      UPDATE wa_common_replies SET
        ${input ? tx`topic = ${input.topic}, summary = ${input.summary}, body = ${input.body}, keywords = ${input.keywords},` : tx``}
        status = COALESCE(${status ?? null}, status)
      WHERE id = ${id}::uuid RETURNING id
    `)
    return rows.length > 0 ? NextResponse.json({ ok: true }) : notFound()
  } catch (err) {
    if ((err as { code?: string }).code === '23505') {
      return NextResponse.json({ error: 'There is already an answer for this question' }, { status: 409 })
    }
    return NextResponse.json({ error: 'Could not save the answer' }, { status: 500 })
  }
}

export async function DELETE(req: NextRequest, { params }: Params): Promise<NextResponse> {
  const { profile, error } = await requireAdmin(req)
  if (error) return error
  const { id } = await params
  if (!isUuid(id)) return notFound()
  const rows = await withUser(profile.id, (tx) => tx`
    DELETE FROM wa_common_replies WHERE id = ${id}::uuid RETURNING id
  `)
  return rows.length > 0 ? NextResponse.json({ ok: true }) : notFound()
}
