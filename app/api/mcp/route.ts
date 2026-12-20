import { NextRequest, NextResponse } from 'next/server'
import intakeSql from '@/lib/db/intake'
import { appOrigin, connectorUser } from '@/lib/connector/oauth'
import { callTool, INSTRUCTIONS, ToolError, toolList } from '@/lib/connector/tools'

// The address Claude connects to (MCP over HTTP). Each request stands alone:
// no sessions, and no stream for Claude to listen on.

const VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26']

type Rpc = { jsonrpc?: unknown; id?: unknown; method?: unknown; params?: Record<string, unknown> }

const result = (id: unknown, value: unknown) => NextResponse.json({ jsonrpc: '2.0', id, result: value })
const failure = (id: unknown, code: number, message: string, status = 200) =>
  NextResponse.json({ jsonrpc: '2.0', id, error: { code, message } }, { status })

export async function POST(req: NextRequest): Promise<NextResponse> {
  let user
  try {
    user = await connectorUser(intakeSql, req.headers.get('authorization'))
  } catch (err) {
    console.error('[mcp] sign-in check failed:', (err as { code?: string }).code ?? (err as Error).name)
    return failure(null, -32603, 'The CRM is unavailable. Try again shortly.', 503)
  }
  if (!user) {
    const metadata = `${appOrigin(req.url)}/.well-known/oauth-protected-resource/api/mcp`
    return NextResponse.json({ error: 'Sign in to the CRM' }, {
      status: 401,
      headers: { 'WWW-Authenticate': `Bearer resource_metadata="${metadata}"` },
    })
  }

  const rpc = await req.json().catch(() => null) as Rpc | null
  if (!rpc) return failure(null, -32700, 'Invalid JSON', 400)
  if (rpc.jsonrpc !== '2.0' || typeof rpc.method !== 'string') return failure(null, -32600, 'Invalid request', 400)
  // Notifications have no id and get no answer.
  if (rpc.id === undefined) return new NextResponse(null, { status: 202 })

  switch (rpc.method) {
    case 'initialize': {
      const asked = rpc.params?.protocolVersion
      return result(rpc.id, {
        protocolVersion: VERSIONS.find((version) => version === asked) ?? VERSIONS[0],
        capabilities: { tools: {} },
        serverInfo: { name: 'finno-crm', title: 'FINNO. CRM', version: '1.0.0' },
        instructions: INSTRUCTIONS,
      })
    }
    case 'ping':
      return result(rpc.id, {})
    case 'tools/list':
      return result(rpc.id, { tools: toolList() })
    case 'tools/call': {
      const text = (value: string, isError = false) =>
        result(rpc.id, { content: [{ type: 'text', text: value }], isError })
      try {
        return text(JSON.stringify(await callTool(user, String(rpc.params?.name), rpc.params?.arguments)))
      } catch (err) {
        if (err instanceof ToolError) return text(err.message, true)
        // Never the message itself: it can contain client details.
        console.error('[mcp] tool failed:', rpc.params?.name, (err as { code?: string }).code ?? (err as Error).name)
        return text('The CRM had a problem. Try again.', true)
      }
    }
    default:
      return failure(rpc.id, -32601, 'Method not found')
  }
}
