// Reads one message out of an Evolution webhook. No database or network here.
//
// MESSAGES_UPSERT: anything received, or typed on the user's own phone.
// SEND_MESSAGE: sent through Evolution's API, which only the CRM uses.
// MESSAGES_SET: past messages, which the phone sends in batches after a QR scan.
// CONTACTS_UPSERT: people's names, sent after a QR scan and when one is saved.

export const WEBHOOK_EVENTS = ['MESSAGES_UPSERT', 'SEND_MESSAGE', 'MESSAGES_SET', 'CONTACTS_UPSERT'] as const

type Json = Record<string, unknown>

export type IncomingMessage = {
  instanceName: string
  phone: string | null
  /** WhatsApp's hidden ID, used when it doesn't share the number. */
  lid: string | null
  contactName: string | null
  messageId: string
  direction: 'in' | 'out'
  source: 'live' | 'crm' | 'history'
  body: string | null
  mediaType: string | null
  /** Set for photos, voice notes, files and stickers. Videos are never saved. */
  file?: IncomingFile
  sentAt: Date
}

export type IncomingFile = {
  mimeType: string | null
  fileName: string | null
  sizeBytes: number
  /** The message as Evolution needs it to download the file. */
  ref: { key: Json; message: Json }
}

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

const SAVED_TYPES = ['imageMessage', 'audioMessage', 'documentMessage', 'stickerMessage']
/** The rest (thumbnails, captions, waveforms) isn't needed to download the file. */
const FILE_FIELDS = ['url', 'directPath', 'mediaKey', 'mimetype', 'fileName', 'fileSha256', 'fileEncSha256', 'fileLength']

/** Evolution sends sizes as a number, as text, or split into two halves. */
function readSize(value: unknown): number {
  const halves = asObject(value)
  const size = halves ? Number(halves.high ?? 0) * 2 ** 32 + (Number(halves.low ?? 0) >>> 0) : Number(value)
  return Number.isFinite(size) ? size : 0
}

function readFile(type: string, content: Json): Omit<IncomingFile, 'ref'> & { message: Json } | null {
  const mimeType = asText(content.mimetype)?.split(';')[0].trim().toLowerCase() ?? null
  // A video can also be sent as a document.
  if (!SAVED_TYPES.includes(type) || mimeType?.startsWith('video/')) return null
  if (!content.mediaKey || !(content.directPath || content.url)) return null
  const fields = FILE_FIELDS.filter((name) => content[name] != null).map((name) => [name, content[name]])
  return {
    mimeType,
    fileName: asText(content.fileName)?.slice(0, 200) ?? null,
    sizeBytes: readSize(content.fileLength),
    message: { [type]: Object.fromEntries(fields) },
  }
}

type Content = { body: string | null; mediaType: string | null; file?: ReturnType<typeof readFile> }

function readContent(input: unknown): Content | null {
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
  return { body, mediaType: MEDIA[type] ?? 'other', file: readFile(type, content) }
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

const eventName = (root: Json | null) => asText(root?.event)?.replace(/[.-]/g, '_').toUpperCase()

function readMessage(root: Json, data: Json | null, source: IncomingMessage['source']): IncomingMessage | null {
  const instanceName = asText(root.instance)
  const key = asObject(data?.key)
  if (!data || !key || !instanceName) return null

  const messageId = asText(key.id)
  const contact = readContact(key)
  const read = readContent(data.message)
  if (!messageId || !contact || !read) return null
  const { file, ...content } = read

  const own = asText(root.sender)?.split(/[:@]/)[0]
  if (own && contact.phone === own) return null // the user's chat with themselves

  const fromMe = source === 'crm' || key.fromMe === true
  const seconds = Number(data.messageTimestamp)
  const dated = Number.isFinite(seconds) && seconds > 0
  if (source === 'history' && !dated) return null
  const name = asText(data.pushName)
  return {
    instanceName,
    ...contact,
    // On the user's own messages the name is theirs, not the client's. Evolution
    // fills in the bare number when it doesn't know the name.
    contactName: fromMe || (name && /^\d+$/.test(name)) ? null : name,
    messageId,
    direction: fromMe ? 'out' : 'in',
    source,
    ...content,
    ...(file && {
      file: {
        mimeType: file.mimeType, fileName: file.fileName, sizeBytes: file.sizeBytes,
        ref: { key: { id: messageId, remoteJid: key.remoteJid, fromMe: key.fromMe === true }, message: file.message },
      },
    }),
    sentAt: dated ? new Date(seconds * 1000) : new Date(),
  }
}

/** Null when there is nothing to save: groups, reactions, edits, other events. */
export function readIncomingMessage(payload: unknown): IncomingMessage | null {
  const root = asObject(payload)
  const event = eventName(root)
  if (!root || (event !== 'MESSAGES_UPSERT' && event !== 'SEND_MESSAGE')) return null
  return readMessage(root, asObject(root.data), event === 'SEND_MESSAGE' ? 'crm' : 'live')
}

/** A batch of past messages, or null when this is some other event. */
export function readHistory(payload: unknown): IncomingMessage[] | null {
  const root = asObject(payload)
  if (!root || eventName(root) !== 'MESSAGES_SET') return null
  const items = Array.isArray(root.data) ? root.data : []
  return items.flatMap((item) => readMessage(root, asObject(item), 'history') ?? [])
}

export type ContactName = { phone: string | null; lid: string | null; name: string }
export type ContactNames = {
  instanceName: string
  contacts: ContactName[]
  /** Names from the phone's own contacts come one at a time; big batches are names people chose themselves. */
  fromPhonebook: boolean
}

/** People's names, or null when this is some other event. */
export function readContactNames(payload: unknown): ContactNames | null {
  const root = asObject(payload)
  const instanceName = asText(root?.instance)
  if (!root || !instanceName || eventName(root) !== 'CONTACTS_UPSERT') return null
  const items = Array.isArray(root.data) ? root.data : []
  const contacts = items.flatMap((item): ContactName[] => {
    const data = asObject(item)
    const contact = data && readContact({ remoteJid: data.remoteJid })
    const name = asText(data?.pushName)?.slice(0, 200)
    // Evolution puts the bare number or ID where it has no name.
    return contact && name && !/^\+?[\d\s-]+$/.test(name) ? [{ ...contact, name }] : []
  })
  return { instanceName, contacts, fromPhonebook: items.length === 1 }
}

/** WhatsApp Business's automatic greeting. It isn't a reply, so the client is still waiting. */
export const GREETING_LIKE = 'thank you for contacting %! please let us know how we can help%'
export const isGreeting = (body: string | null): boolean =>
  /^thank you for contacting [^]*! please let us know how we can help/i.test(body ?? '')
