import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readIncomingMessage } from './incoming.ts'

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
