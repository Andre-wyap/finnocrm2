import { NextRequest, NextResponse } from 'next/server'
import { appOrigin, SCOPE } from '@/lib/connector/oauth'

export function GET(req: NextRequest): NextResponse {
  const origin = appOrigin(req.url)
  return NextResponse.json({
    issuer: origin,
    authorization_endpoint: `${origin}/connect-claude`,
    token_endpoint: `${origin}/api/connector/token`,
    registration_endpoint: `${origin}/api/connector/register`,
    response_types_supported: ['code'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['none'],
    scopes_supported: [SCOPE],
  })
}
