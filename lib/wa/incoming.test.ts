import assert from 'node:assert/strict'
import { test } from 'node:test'
import { isGreeting, readContactNames, readHistory, readIncomingMessage } from './incoming.ts'

const payload = (data: object, event = 'messages.upsert') => ({
  event,
  instance: 'finno_x',
  sender: '60111111111@s.whatsapp.net',
  data: {
    key: { remoteJid: '60123456789@s.whatsapp.net', fromMe: false, id: 'M1' },
    pushName: 'Ali',
    message: { conversation: 'Hi' },
    messageTimestamp: 1766200000,
    ...data,
  },
})
const key = (extra: object) => ({ key: { remoteJid: '60123456789@s.whatsapp.net', fromMe: false, id: 'M1', ...extra } })

test('a client message', () => {
  assert.deepEqual(readIncomingMessage(payload({})), {
    instanceName: 'finno_x', phone: '60123456789', lid: null, contactName: 'Ali', messageId: 'M1',
    direction: 'in', source: 'live', body: 'Hi', mediaType: null, sentAt: new Date(1766200000 * 1000),
  })
})

test('own messages: typed on the phone, or sent by the CRM', () => {
  const typed = readIncomingMessage(payload({ ...key({ fromMe: true }), pushName: 'Você' }))
  assert.deepEqual([typed?.direction, typed?.source, typed?.contactName], ['out', 'live', null])
  const crm = readIncomingMessage(payload(key({ fromMe: true }), 'send.message'))
  assert.deepEqual([crm?.direction, crm?.source], ['out', 'crm'])
})

test('hidden numbers', () => {
  const hidden = readIncomingMessage(payload(key({ remoteJid: '999888777666@lid' })))
  assert.deepEqual([hidden?.phone, hidden?.lid], [null, '999888777666'])
  const both = readIncomingMessage(payload(key({ remoteJid: '999888777666@lid', remoteJidAlt: '60123456789:3@s.whatsapp.net' })))
  assert.deepEqual([both?.phone, both?.lid], ['60123456789', '999888777666'])
  const own = readIncomingMessage(payload(key({ remoteJid: '999888777666@lid', senderPn: '60111111111@s.whatsapp.net', fromMe: true })))
  assert.deepEqual([own?.phone, own?.lid], [null, '999888777666'])
})

test('media', () => {
  const read = (message: object) => {
    const m = readIncomingMessage(payload({ message }))
    return m && [m.mediaType, m.body]
  }
  assert.deepEqual(read({ imageMessage: { caption: 'My IC' } }), ['image', 'My IC'])
  assert.deepEqual(read({ messageContextInfo: {}, audioMessage: { seconds: 3 } }), ['audio', null])
  assert.deepEqual(read({ documentMessage: { fileName: 'policy.pdf' } }), ['document', 'policy.pdf'])
  assert.deepEqual(read({ ephemeralMessage: { message: { extendedTextMessage: { text: 'Hello' } } } }), [null, 'Hello'])
  assert.deepEqual(read({ viewOnceMessageV2: { message: { imageMessage: {} } } }), ['image', null])
})

test('not saved', () => {
  for (const remoteJid of ['123-456@g.us', 'status@broadcast', '123@newsletter', '0@s.whatsapp.net', '60111111111@s.whatsapp.net']) {
    assert.equal(readIncomingMessage(payload(key({ remoteJid }))), null, remoteJid)
  }
  assert.equal(readIncomingMessage(payload({ message: { reactionMessage: { text: '👍' } } })), null)
  assert.equal(readIncomingMessage(payload({ message: { protocolMessage: {} } })), null)
  assert.equal(readIncomingMessage(payload({}, 'connection.update')), null)
  for (const junk of [null, 'x', [], {}, { event: 'messages.upsert', instance: 'a', data: null }]) {
    assert.equal(readIncomingMessage(junk), null)
  }
})

test('past messages: a batch, without groups, undated ones or made-up names', () => {
  const item = (data: object) => payload(data).data
  const batch = readHistory({
    event: 'messages.set', instance: 'finno_x', sender: '60111111111@s.whatsapp.net', progress: 40,
    data: [
      item({}),
      item({ ...key({ id: 'M2' }), pushName: '60123456789' }),
      item(key({ id: 'M3', remoteJid: '123-456@g.us' })),
      item({ ...key({ id: 'M4' }), messageTimestamp: null }),
      item(key({ id: 'M5', remoteJid: '60111111111@s.whatsapp.net' })),
      item({ ...key({ id: 'M6', fromMe: true, remoteJid: '777@lid' }), pushName: 'Você' }),
      null,
    ],
  })
  assert.deepEqual(batch?.map((m) => [m.messageId, m.source, m.direction, m.contactName, m.phone ?? m.lid]), [
    ['M1', 'history', 'in', 'Ali', '60123456789'],
    ['M2', 'history', 'in', null, '60123456789'],
    ['M6', 'history', 'out', null, '777'],
  ])
  assert.equal(readHistory(payload({})), null)
  assert.equal(readIncomingMessage(payload({}, 'messages.set')), null)
})

test('names: numbers and groups are not names', () => {
  const read = (data: object[]) => readContactNames({ event: 'contacts.upsert', instance: 'finno_x', data })
  const ali = { remoteJid: '60123456789@s.whatsapp.net', pushName: 'Ali' }
  const names = read([ali, { remoteJid: '777@lid', pushName: 'Siti' }, { remoteJid: '888@lid', pushName: '888' },
    { remoteJid: '1-2@g.us', pushName: 'Group' }, { remoteJid: '999@lid', pushName: '+60 12-345 6789' }])
  assert.deepEqual(names, {
    instanceName: 'finno_x', fromPhonebook: false,
    contacts: [{ phone: '60123456789', lid: null, name: 'Ali' }, { phone: null, lid: '777', name: 'Siti' }],
  })
  assert.equal(read([ali])?.fromPhonebook, true)
  assert.equal(readContactNames(payload({})), null)
})

test('files to save: never videos', () => {
  const media = { mediaKey: 'k', directPath: '/p', jpegThumbnail: 'big', caption: 'My IC' }
  const read = (message: object) => readIncomingMessage(payload({ message }))?.file
  const photo = read({ imageMessage: { ...media, mimetype: 'image/jpeg', fileLength: { low: 277331, high: 0, unsigned: true } } })
  assert.deepEqual(photo, {
    mimeType: 'image/jpeg', fileName: null, sizeBytes: 277331,
    ref: {
      key: { id: 'M1', remoteJid: '60123456789@s.whatsapp.net', fromMe: false },
      message: { imageMessage: { mediaKey: 'k', directPath: '/p', mimetype: 'image/jpeg', fileLength: { low: 277331, high: 0, unsigned: true } } },
    },
  })
  assert.equal(read({ audioMessage: { ...media, mimetype: 'audio/ogg; codecs=opus', fileLength: '5' } })?.mimeType, 'audio/ogg')
  assert.equal(read({ documentWithCaptionMessage: { message: { documentMessage: { ...media, fileName: 'a.pdf' } } } })?.fileName, 'a.pdf')
  for (const message of [
    { videoMessage: { ...media, mimetype: 'video/mp4' } },
    { ptvMessage: { ...media, mimetype: 'video/mp4' } },
    { documentMessage: { ...media, mimetype: 'video/mp4' } },
    { imageMessage: { mimetype: 'image/jpeg' } },
    { conversation: 'Hi' },
  ]) assert.equal(read(message), undefined)
})

test('the automatic greeting', () => {
  assert.equal(isGreeting('Thank you for contacting Andrew Yap Allianz! Please let us know how we can help you.'), true)
  assert.equal(isGreeting('Thank you for contacting us regarding this.'), false)
  assert.equal(isGreeting(null), false)
})
