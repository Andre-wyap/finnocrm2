import { NextRequest, NextResponse } from 'next/server'
import { requireAdmin } from '@/lib/auth/admin-guard'
import { withUser } from '@/lib/db/rls'
import { parseReply } from '@/lib/wa/knowledge'
import type { WaReply } from '@/types'

/** Every answer, drafts first. */
export async function GET(req: NextRequest): Promise<NextResponse> {
  const { profile, error } = await requireAdmin(req)
  if (error) return error
  const rows = await withUser(profile.id, (tx) => tx<WaReply[]>`
    SELECT id, topic, summary, body, keywords, status, review_note, updated_at
    FROM wa_common_replies ORDER BY (status = 'approved'), created_at, topic
  `)
  return NextResponse.json(rows)
}

/** A new answer always starts as a draft. */
export async function POST(req: NextRequest): Promise<NextResponse> {
  const { profile, error } = await requireAdmin(req)
  if (error) return error
  const input = parseReply(await req.json().catch(() => null))
  if ('error' in input) return NextResponse.json(input, { status: 422 })
  try {
    const [row] = await withUser(profile.id, (tx) => tx<{ id: string }[]>`
      INSERT INTO wa_common_replies (topic, summary, body, keywords, created_by)
      VALUES (${input.topic}, ${input.summary}, ${input.body}, ${input.keywords}, ${profile.id}::uuid)
      RETURNING id
    `)
    return NextResponse.json(row, { status: 201 })
  } catch (err) {
    if ((err as { code?: string }).code === '23505') {
      return NextResponse.json({ error: 'There is already an answer for this question' }, { status: 409 })
    }
    return NextResponse.json({ error: 'Could not save the answer' }, { status: 500 })
  }
}
