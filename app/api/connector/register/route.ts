import { NextRequest, NextResponse } from 'next/server'
import { CLIENT_ID, isClaudeRedirect, SCOPE } from '@/lib/connector/oauth'

// Claude registers itself before signing a user in. Every registration gets the
// same ID and nothing is stored: only Claude's own addresses are accepted.
export async function POST(req: NextRequest): Promise<NextResponse> {
  const body = await req.json().catch(() => null) as { redirect_uris?: unknown; client_name?: unknown } | null
  const uris = body?.redirect_uris
  if (!Array.isArray(uris) || uris.length === 0 || !uris.every(isClaudeRedirect)) {
    return NextResponse.json(
      { error: 'invalid_redirect_uri', error_description: 'Only Claude can connect to this CRM.' },
      { status: 400 }
    )
  }
  return NextResponse.json({
    client_id: CLIENT_ID,
    client_id_issued_at: Math.floor(Date.now() / 1000),
    client_name: 'Claude',
    redirect_uris: uris,
    grant_types: ['authorization_code', 'refresh_token'],
    response_types: ['code'],
    token_endpoint_auth_method: 'none',
    scope: SCOPE,
  }, { status: 201, headers: { 'Cache-Control': 'no-store' } })
}
