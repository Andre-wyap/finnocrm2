import { NextRequest, NextResponse } from 'next/server'
import { requireAuth } from '@/lib/auth/admin-guard'
import intakeSql from '@/lib/db/intake'
import { withUser } from '@/lib/db/rls'
import { appOrigin, authorizeProblem, createCode, type AuthorizeRequest } from '@/lib/connector/oauth'

/** The user tapped Allow: gives back Claude's address with a one-time code. */
export async function POST(req: NextRequest): Promise<NextResponse> {
  const { profile, error } = await requireAuth(req)
  if (error) return error

  const body = await req.json().catch(() => null) as (AuthorizeRequest & { state?: unknown }) | null
  const origin = appOrigin(req.url)
  const problem = authorizeProblem(body ?? {}, origin)
  if (!body || problem) return NextResponse.json({ error: problem }, { status: 400 })

  if (profile.role !== 'admin') {
    const [row] = await withUser(profile.id, (tx) =>
      tx<{ ok: boolean }[]>`SELECT current_user_has_inbox() AS ok`)
    if (!row?.ok) {
      return NextResponse.json({ error: 'Ask an admin to turn on the WhatsApp inbox for you first.' }, { status: 403 })
    }
  }

  const redirectUri = body.redirect_uri as string
  const code = await createCode(intakeSql, {
    profileId: profile.id, redirectUri, codeChallenge: body.code_challenge as string,
  })
  const target = new URL(redirectUri)
  target.searchParams.set('code', code)
  if (typeof body.state === 'string') target.searchParams.set('state', body.state)
  return NextResponse.json({ redirect: target.toString() }, { headers: { 'Cache-Control': 'no-store' } })
}
