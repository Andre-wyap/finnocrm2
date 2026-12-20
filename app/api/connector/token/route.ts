import { NextRequest, NextResponse } from 'next/server'
import intakeSql from '@/lib/db/intake'
import { CLIENT_ID, exchangeCode, refreshTokens } from '@/lib/connector/oauth'

const reply = (body: object, status = 200) =>
  NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store', Pragma: 'no-cache' } })

export async function POST(req: NextRequest): Promise<NextResponse> {
  const form = new URLSearchParams(await req.text().catch(() => ''))
  const clientId = form.get('client_id')
  if (clientId !== null && clientId !== CLIENT_ID) return reply({ error: 'invalid_client' }, 401)

  try {
    switch (form.get('grant_type')) {
      case 'authorization_code': {
        const code = form.get('code')
        const redirectUri = form.get('redirect_uri')
        const verifier = form.get('code_verifier')
        if (!code || !redirectUri || !verifier) return reply({ error: 'invalid_request' }, 400)
        const tokens = await exchangeCode(intakeSql, { code, redirectUri, verifier })
        return tokens ? reply(tokens) : reply({ error: 'invalid_grant' }, 400)
      }
      case 'refresh_token': {
        const refreshToken = form.get('refresh_token')
        if (!refreshToken) return reply({ error: 'invalid_request' }, 400)
        const tokens = await refreshTokens(intakeSql, refreshToken)
        return tokens ? reply(tokens) : reply({ error: 'invalid_grant' }, 400)
      }
      default:
        return reply({ error: 'unsupported_grant_type' }, 400)
    }
  } catch (err) {
    console.error('[connector/token] failed:', (err as { code?: string }).code ?? (err as Error).name)
    return reply({ error: 'server_error' }, 500)
  }
}
