import { createHash, randomBytes } from 'node:crypto'
import type { Sql } from 'postgres'

// Sign-in for the Claude connector (claude.md §8e): Claude sends the user to
// /connect-claude, they sign in and tap Allow, and Claude swaps the one-time
// code for tokens that act as that user. Only Claude's own addresses are allowed.

export const CLIENT_ID = 'claude'
export const SCOPE = 'crm'
const ACCESS_SECONDS = 60 * 60
const REFRESH_DAYS = 90
const CODE_MINUTES = 5

const CLAUDE_CALLBACKS = new Set([
  'https://claude.ai/api/mcp/auth_callback',
  'https://claude.com/api/mcp/auth_callback',
])

/** Claude on the web, desktop and phone, or Claude Code on the user's own computer. */
export function isClaudeRedirect(value: unknown): value is string {
  if (typeof value !== 'string') return false
  return CLAUDE_CALLBACKS.has(value) || /^http:\/\/(localhost|127\.0\.0\.1)(:\d{1,5})?\/callback$/.test(value)
}

export const appOrigin = (requestUrl: string): string =>
  new URL(process.env.NEXT_PUBLIC_APP_URL || requestUrl).origin

export const mcpUrl = (origin: string): string => `${origin}/api/mcp`

export type AuthorizeRequest = {
  client_id?: unknown
  redirect_uri?: unknown
  response_type?: unknown
  code_challenge?: unknown
  code_challenge_method?: unknown
  resource?: unknown
}

/** What's wrong with the link, or null. */
export function authorizeProblem(request: AuthorizeRequest, origin: string): string | null {
  if (!isClaudeRedirect(request.redirect_uri)) return 'This link didn’t come from Claude.'
  if (request.client_id !== CLIENT_ID || request.response_type !== 'code') return 'This link isn’t valid.'
  if (request.code_challenge_method !== 'S256' || typeof request.code_challenge !== 'string'
    || !/^[\w-]{43}$/.test(request.code_challenge)) return 'This link isn’t valid.'
  if (request.resource && String(request.resource).replace(/\/$/, '') !== mcpUrl(origin)) {
    return 'This link is for a different address.'
  }
  return null
}

const hash = (value: string): string => createHash('sha256').update(value).digest('hex')
const pkce = (verifier: string): string => createHash('sha256').update(verifier).digest('base64url')
const newSecret = (): string => randomBytes(32).toString('base64url')

export async function createCode(
  sql: Sql, input: { profileId: string; redirectUri: string; codeChallenge: string }
): Promise<string> {
  const code = newSecret()
  // Clears sign-ins that were never finished, and connections unused for 90 days.
  await sql`DELETE FROM claude_connections WHERE COALESCE(refresh_expires_at, code_expires_at) < now()`
  await sql`
    INSERT INTO claude_connections (profile_id, code_hash, code_expires_at, code_challenge, redirect_uri)
    VALUES (${input.profileId}::uuid, ${hash(code)}, now() + make_interval(mins => ${CODE_MINUTES}),
            ${input.codeChallenge}, ${input.redirectUri})
  `
  return code
}

export type Tokens = {
  access_token: string
  token_type: 'Bearer'
  expires_in: number
  refresh_token: string
  scope: string
}

function newTokens(): Tokens {
  return {
    access_token: newSecret(),
    token_type: 'Bearer',
    expires_in: ACCESS_SECONDS,
    refresh_token: newSecret(),
    scope: SCOPE,
  }
}

const tokenColumns = (sql: Sql, tokens: Tokens) => sql`
  access_hash = ${hash(tokens.access_token)},
  access_expires_at = now() + make_interval(secs => ${ACCESS_SECONDS}),
  refresh_hash = ${hash(tokens.refresh_token)},
  refresh_expires_at = now() + make_interval(days => ${REFRESH_DAYS})
`

const activeProfile = (sql: Sql) => sql`
  EXISTS (SELECT 1 FROM profiles p WHERE p.id = c.profile_id AND p.is_active)
`

/** Null when the code is wrong, used, expired or not for this client. */
export async function exchangeCode(
  sql: Sql, input: { code: string; redirectUri: string; verifier: string }
): Promise<Tokens | null> {
  const tokens = newTokens()
  const [row] = await sql<{ id: string; code_challenge: string; redirect_uri: string }[]>`
    UPDATE claude_connections c
    SET code_hash = NULL, code_expires_at = NULL, ${tokenColumns(sql, tokens)}
    WHERE code_hash = ${hash(input.code)} AND code_expires_at > now() AND ${activeProfile(sql)}
    RETURNING id, code_challenge, redirect_uri
  `
  if (!row) return null
  if (row.redirect_uri !== input.redirectUri || row.code_challenge !== pkce(input.verifier)) {
    await sql`DELETE FROM claude_connections WHERE id = ${row.id}::uuid`
    return null
  }
  return tokens
}

/** Each refresh token works once. An old one coming back later ends the connection. */
export async function refreshTokens(sql: Sql, refreshToken: string): Promise<Tokens | null> {
  const tokens = newTokens()
  const given = hash(refreshToken)
  const rows = await sql`
    UPDATE claude_connections c
    SET prev_refresh_hash = refresh_hash, refreshed_at = now(), ${tokenColumns(sql, tokens)}
    WHERE (refresh_hash = ${given}
        OR (prev_refresh_hash = ${given} AND refreshed_at > now() - interval '1 minute'))
      AND refresh_expires_at > now() AND ${activeProfile(sql)}
    RETURNING id
  `
  if (rows.length > 0) return tokens
  await sql`DELETE FROM claude_connections WHERE prev_refresh_hash = ${given}`
  return null
}

export type ConnectorUser = { id: string; full_name: string; isAdmin: boolean; hasInbox: boolean }

export async function connectorUser(sql: Sql, authHeader: string | null): Promise<ConnectorUser | null> {
  const token = authHeader?.match(/^Bearer ([\w-]+)$/i)?.[1]
  if (!token) return null
  const [user] = await sql<ConnectorUser[]>`
    UPDATE claude_connections c SET last_used_at = now()
    FROM profiles p
    WHERE c.access_hash = ${hash(token)} AND c.access_expires_at > now()
      AND p.id = c.profile_id AND p.is_active
    RETURNING p.id, p.full_name, p.role = 'admin' AS "isAdmin",
              (p.role = 'admin' OR (p.wa_enabled AND p.wa_inbox_enabled)) AS "hasInbox"
  `
  return user ?? null
}
