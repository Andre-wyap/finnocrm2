import { NextRequest, NextResponse } from 'next/server'
import { appOrigin, mcpUrl, SCOPE } from '@/lib/connector/oauth'

// Tells Claude where to sign in. Also answers with the connector's path on the end.
export function GET(req: NextRequest): NextResponse {
  const origin = appOrigin(req.url)
  return NextResponse.json({
    resource: mcpUrl(origin),
    authorization_servers: [origin],
    scopes_supported: [SCOPE],
    bearer_methods_supported: ['header'],
    resource_name: 'FINNO. CRM',
  })
}
