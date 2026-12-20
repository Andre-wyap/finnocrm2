import { WEBHOOK_EVENTS } from '@/lib/wa/incoming'

/**
 * Thin server-side client for the self-hosted Evolution API (WhatsApp).
 * All calls carry the global apikey header — EVOLUTION_API_URL and
 * EVOLUTION_API_KEY are server-side secrets, never exposed to the browser.
 *
 * Evolution drives WhatsApp Web (Baileys), so "state" mirrors the phone's
 * pairing lifecycle: 'open' = connected, 'connecting' = QR pending,
 * 'close' = logged out / never paired.
 */

/**
 * unreachable: the request never got there, so nothing was sent.
 * ambiguous: no clear answer (timeout, dropped connection), so it may have been sent.
 * http: Evolution answered with an error.
 */
export type EvolutionErrorKind = 'unreachable' | 'ambiguous' | 'http'

export class EvolutionError extends Error {
  status: number
  kind: EvolutionErrorKind
  constructor(message: string, status: number, kind: EvolutionErrorKind = 'http') {
    super(message)
    this.name = 'EvolutionError'
    this.status = status
    this.kind = kind
  }
}

const NEVER_SENT_CODES = new Set([
  'ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'EHOSTUNREACH', 'ENETUNREACH', 'UND_ERR_CONNECT_TIMEOUT',
])

function fetchErrorKind(err: unknown): EvolutionErrorKind {
  const code = (err as { cause?: { code?: string } })?.cause?.code
  return code && NEVER_SENT_CODES.has(code) ? 'unreachable' : 'ambiguous'
}

function config(): { baseUrl: string; apiKey: string } {
  const baseUrl = process.env.EVOLUTION_API_URL?.replace(/\/+$/, '')
  const apiKey = process.env.EVOLUTION_API_KEY
  if (!baseUrl || !apiKey) {
    throw new EvolutionError('Evolution API is not configured (EVOLUTION_API_URL / EVOLUTION_API_KEY)', 500, 'unreachable')
  }
  return { baseUrl, apiKey }
}

async function evo<T = Record<string, unknown>>(
  path: string,
  init?: { method?: string; body?: unknown; timeoutMs?: number }
): Promise<T> {
  const { baseUrl, apiKey } = config()
  let res: Response
  try {
    res = await fetch(`${baseUrl}${path}`, {
      method: init?.method ?? 'GET',
      headers: {
        apikey: apiKey,
        'Content-Type': 'application/json',
      },
      body: init?.body !== undefined ? JSON.stringify(init.body) : undefined,
      cache: 'no-store',
      signal: AbortSignal.timeout(init?.timeoutMs ?? 15_000),
    })
  } catch (err) {
    throw new EvolutionError(
      `Evolution API unreachable: ${err instanceof Error ? err.message : String(err)}`, 502, fetchErrorKind(err)
    )
  }

  const text = await res.text()
  let data: unknown = null
  try { data = text ? JSON.parse(text) : null } catch { data = text }

  if (!res.ok) {
    const message =
      (data as { response?: { message?: unknown }; message?: unknown })?.response?.message ??
      (data as { message?: unknown })?.message ??
      text
    throw new EvolutionError(
      `Evolution API ${res.status}: ${typeof message === 'string' ? message : JSON.stringify(message)}`,
      res.status,
      // A proxy in front of Evolution gave up waiting: the message may have gone.
      res.status === 504 ? 'ambiguous' : 'http'
    )
  }
  return data as T
}

export type EvolutionConnectionState = 'open' | 'connecting' | 'close' | 'unknown'

/**
 * Create an instance. Safe to call again for an existing name (treated as OK).
 * fullHistory asks the phone for its past chats when the QR is scanned.
 */
export async function createInstance(instanceName: string, fullHistory: boolean): Promise<void> {
  const settings = {
    rejectCall: false, groupsIgnore: false, alwaysOnline: false, readMessages: false, readStatus: false,
    syncFullHistory: fullHistory,
  }
  try {
    await evo('/instance/create', {
      method: 'POST',
      body: { instanceName, integration: 'WHATSAPP-BAILEYS', qrcode: true, ...settings },
    })
  } catch (err) {
    // Re-creating an existing instance returns 403 "already in use" — idempotent for us.
    if (!(err instanceof EvolutionError && /already|in use/i.test(err.message))) throw err
    await evo(`/settings/set/${encodeURIComponent(instanceName)}`, { method: 'POST', body: settings })
  }
}

/** Request a pairing QR for an instance. Returns null qr when already connected. */
export async function connectInstance(
  instanceName: string
): Promise<{ qrBase64: string | null; pairingCode: string | null }> {
  const data = await evo<{
    base64?: string
    code?: string
    pairingCode?: string
    qrcode?: { base64?: string; code?: string; pairingCode?: string }
  }>(`/instance/connect/${encodeURIComponent(instanceName)}`)

  // Shape differs across Evolution versions: QR fields at the top level or under `qrcode`.
  const qrBase64 = data.base64 ?? data.qrcode?.base64 ?? null
  const pairingCode = data.pairingCode ?? data.qrcode?.pairingCode ?? null
  return { qrBase64, pairingCode }
}

export async function getConnectionState(instanceName: string): Promise<EvolutionConnectionState> {
  const data = await evo<{ instance?: { state?: string }; state?: string }>(
    `/instance/connectionState/${encodeURIComponent(instanceName)}`
  )
  const state = data.instance?.state ?? data.state
  if (state === 'open' || state === 'connecting' || state === 'close') return state
  return 'unknown'
}

/** The connected WhatsApp number (from ownerJid, e.g. "60123456789@s.whatsapp.net"). */
export async function getInstancePhoneNumber(instanceName: string): Promise<string | null> {
  const data = await evo<unknown>(
    `/instance/fetchInstances?instanceName=${encodeURIComponent(instanceName)}`
  )
  // v2 returns an array of instances; v1 wrapped each in { instance: {...} }.
  const list = Array.isArray(data) ? data : [data]
  for (const item of list) {
    const inst = (item as { instance?: { owner?: string; ownerJid?: string } })?.instance ?? item
    const jid = (inst as { ownerJid?: string; owner?: string })?.ownerJid ??
                (inst as { owner?: string })?.owner
    if (typeof jid === 'string' && jid) return jid.split('@')[0]
  }
  return null
}

/** Log the WhatsApp session out (keeps the instance registered). */
export async function logoutInstance(instanceName: string): Promise<void> {
  await evo(`/instance/logout/${encodeURIComponent(instanceName)}`, { method: 'DELETE' })
}

/** Remove the instance from Evolution entirely. */
export async function deleteInstance(instanceName: string): Promise<void> {
  await evo(`/instance/delete/${encodeURIComponent(instanceName)}`, { method: 'DELETE' })
}

function webhookTarget(): { url: string; secret: string } | null {
  const origin = process.env.NEXT_PUBLIC_APP_URL
  const secret = process.env.WA_WEBHOOK_SECRET
  return origin && secret ? { url: new URL('/api/wa/webhook', origin).toString(), secret } : null
}

export const inboxIsConfigured = (): boolean => webhookTarget() !== null

/** Start or stop passing this number's messages to the CRM inbox. Safe to repeat. */
export async function setInboxWebhook(instanceName: string, enabled: boolean): Promise<void> {
  const target = webhookTarget()
  if (!target) throw new Error('WA_WEBHOOK_SECRET or NEXT_PUBLIC_APP_URL is not set')
  await evo(`/webhook/set/${encodeURIComponent(instanceName)}`, {
    method: 'POST',
    body: {
      webhook: {
        enabled,
        url: target.url,
        headers: { 'x-webhook-secret': target.secret },
        byEvents: false,
        base64: false,
        events: enabled ? WEBHOOK_EVENTS : [],
      },
    },
  })
}

/**
 * Whether the number is on WhatsApp. Null when Evolution gives no clear answer,
 * so a lead is only ever flagged on a definite no.
 */
export async function isOnWhatsApp(instanceName: string, number: string): Promise<boolean | null> {
  const data = await evo<unknown>(`/chat/whatsappNumbers/${encodeURIComponent(instanceName)}`, {
    method: 'POST',
    body: { numbers: [number] },
  })
  const exists = Array.isArray(data) ? (data[0] as { exists?: unknown } | undefined)?.exists : undefined
  return typeof exists === 'boolean' ? exists : null
}

/** Downloads a file someone sent. WhatsApp deletes files from its servers after a while. */
export async function downloadFile(instanceName: string, ref: unknown): Promise<Buffer | null> {
  const data = await evo<{ base64?: string } | null>(
    `/chat/getBase64FromMediaMessage/${encodeURIComponent(instanceName)}`,
    { method: 'POST', timeoutMs: 60_000, body: { message: ref, convertToMp4: false } }
  )
  return data?.base64 ? Buffer.from(data.base64, 'base64') : null
}

/** Returns WhatsApp's ID for the message. */
export async function sendText(
  instanceName: string,
  number: string,
  text: string
): Promise<string | null> {
  const sent = await evo<{ key?: { id?: string } } | null>(
    `/message/sendText/${encodeURIComponent(instanceName)}`,
    { method: 'POST', body: { number, text } }
  )
  return sent?.key?.id ?? null
}

export async function sendMedia(
  instanceName: string,
  input: {
    number: string
    mimeType: string
    fileName: string
    base64: string
    caption?: string
  }
): Promise<unknown> {
  const mediaType = input.mimeType === 'application/pdf' ? 'document' : 'image'
  return evo(`/message/sendMedia/${encodeURIComponent(instanceName)}`, {
    method: 'POST',
    timeoutMs: 90_000,
    body: {
      number: input.number,
      mediatype: mediaType,
      mimetype: input.mimeType,
      caption: input.caption ?? '',
      media: input.base64,
      fileName: input.fileName,
    },
  })
}
