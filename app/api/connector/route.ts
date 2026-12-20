import { NextRequest, NextResponse } from 'next/server'
import { requireAuth } from '@/lib/auth/admin-guard'
import { withUser } from '@/lib/db/rls'
import { appOrigin, mcpUrl } from '@/lib/connector/oauth'

/** The connector address and whether this user has Claude connected. */
export async function GET(req: NextRequest): Promise<NextResponse> {
  const { profile, error } = await requireAuth(req)
  if (error) return error
  // last_used_at is only set once Claude has really signed in.
  const [row] = await withUser(profile.id, (tx) => tx<{ last_used_at: string | null }[]>`
    SELECT max(last_used_at) AS last_used_at FROM claude_connections
    WHERE profile_id = ${profile.id}::uuid
  `)
  return NextResponse.json({ url: mcpUrl(appOrigin(req.url)), last_used_at: row?.last_used_at ?? null })
}

/** Disconnects Claude everywhere for this user. */
export async function DELETE(req: NextRequest): Promise<NextResponse> {
  const { profile, error } = await requireAuth(req)
  if (error) return error
  await withUser(profile.id, (tx) => tx`DELETE FROM claude_connections WHERE profile_id = ${profile.id}::uuid`)
  return NextResponse.json({ ok: true })
}
