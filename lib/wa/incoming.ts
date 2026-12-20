// Reads one message out of an Evolution webhook. No database or network here.
//
// MESSAGES_UPSERT: anything received, or typed on the user's own phone.
// SEND_MESSAGE: sent through Evolution's API, which only the CRM uses.

export const WEBHOOK_EVENTS = ['MESSAGES_UPSERT', 'SEND_MESSAGE'] as const

export type IncomingMessage = {
  instanceName: string
  phone: string | null
  /** WhatsApp's hidden ID, used when it doesn't share the number. */
  lid: string | null
  contactName: string | null
  messageId: string
  direction: 'in' | 'out'
  source: 'live' | 'crm'
  body: string | null
  mediaType: string | null
  sentAt: Date
}

type Json = Record<string, unknown>

const asObject = (value: unknown): Json | null =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Json) : null
/** Postgres text can't hold the zero character. */
const asText = (value: unknown): string | null =>
  typeof value === 'string' ? value.replace(/\0/g, '').trim() || null : null

const WRAPPERS = [
  'ephemeralMessage', 'viewOnceMessage', 'viewOnceMessageV2', 'viewOnceMessageV2Extension',
  'documentWithCaptionMessage',
]
/** Not messages a person would read in the chat. */
const IGNORED = new Set([
  'reactionMessage', 'encReactionMessage', 'protocolMessage', 'editedMessage', 'pollUpdateMessage',
  'keepInChatMessage', 'pinInChatMessage', 'senderKeyDistributionMessage', 'messageContextInfo', 'base64',
])
const MEDIA: Record<string, string> = {
  imageMessage: 'image',
  videoMessage: 'video',
  ptvMessage: 'video',
  audioMessage: 'audio',
  documentMessage: 'document',
  stickerMessage: 'sticker',
  locationMessage: 'location',
  liveLocationMessage: 'location',
  contactMessage: 'contact',
  contactsArrayMessage: 'contact',
}

function readContent(input: unknown): { body: string | null; mediaType: string | null } | null {
  let message = asObject(input)
  for (let depth = 0; message && depth < 5; depth++) {
    const wrapper = WRAPPERS.find((key) => asObject(message?.[key]))
    if (!wrapper) break
    message = asObject(asObject(message[wrapper])?.message)
  }
  if (!message) return null

  const text = asText(message.conversation) ?? asText(asObject(message.extendedTextMessage)?.text)
  if (text) return { body: text, mediaType: null }

  const type = Object.keys(message).find((key) => !IGNORED.has(key) && asObject(message[key]))
  if (!type) return null
  const content = asObject(message[type])!
  const body = asText(content.caption)
    ?? asText(content.selectedDisplayText)
    ?? asText(content.title)
    ?? asText(content.fileName)
  return { body, mediaType: MEDIA[type] ?? 'other' }
}

function readContact(key: Json): { phone: string | null; lid: string | null } | null {
  const chat = asText(key.remoteJid)
  // One-to-one chats only: no groups, status posts, broadcasts or channels.
  if (!chat || !/@(s\.whatsapp\.net|c\.us|lid)$/.test(chat)) return null

  let phone: string | null = null
  let lid: string | null = null
  for (const value of [chat, asText(key.remoteJidAlt), asText(key.senderPn), asText(key.senderLid)]) {
    // "60123456789:12@s.whatsapp.net": the part after ":" is the device.
    const match = value?.match(/^(\d+)(?::\d+)?@(s\.whatsapp\.net|c\.us|lid)$/)
    if (!match) continue
    if (match[2] === 'lid') lid ??= match[1]
    // For our own messages senderPn is our number, not the client's.
    else if (match[1].length >= 7 && !(key.fromMe === true && value === asText(key.senderPn) && value !== chat)) {
      phone ??= match[1]
    }
  }
  return phone || lid ? { phone, lid } : null
}

/** Null when there is nothing to save: groups, reactions, edits, other events. */
export function readIncomingMessage(payload: unknown): IncomingMessage | null {
  const root = asObject(payload)
  const event = asText(root?.event)?.replace(/[.-]/g, '_').toUpperCase()
  const instanceName = asText(root?.instance)
  const data = asObject(root?.data)
  const key = asObject(data?.key)
  if (!root || !data || !key || !instanceName) return null
  if (event !== 'MESSAGES_UPSERT' && event !== 'SEND_MESSAGE') return null

  const messageId = asText(key.id)
  const contact = readContact(key)
  const content = readContent(data.message)
  if (!messageId || !contact || !content) return null

  const own = asText(root.sender)?.split(/[:@]/)[0]
  if (own && contact.phone === own) return null // the user's chat with themselves

  const fromMe = event === 'SEND_MESSAGE' || key.fromMe === true
  const seconds = Number(data.messageTimestamp)
  return {
    instanceName,
    ...contact,
    // On the user's own messages the name is theirs, not the client's.
    contactName: fromMe ? null : asText(data.pushName),
    messageId,
    direction: fromMe ? 'out' : 'in',
    source: event === 'SEND_MESSAGE' ? 'crm' : 'live',
    ...content,
    sentAt: Number.isFinite(seconds) && seconds > 0 ? new Date(seconds * 1000) : new Date(),
  }
}
