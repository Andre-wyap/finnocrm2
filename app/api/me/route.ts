import { NextRequest, NextResponse } from 'next/server'
import { resolveUser } from '@/lib/auth/verify'
import { withUser } from '@/lib/db/rls'

export async function GET(request: NextRequest): Promise<NextResponse> {
  const profile = await resolveUser(request.headers.get('authorization'))
  if (!profile) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const [inbox] = await withUser(profile.id, (tx) =>
    tx<{ on: boolean }[]>`SELECT current_user_has_inbox() AS "on"`
  )
  return NextResponse.json({ ...profile, wa_inbox_enabled: inbox.on })
}
