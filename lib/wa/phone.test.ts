import assert from 'node:assert/strict'
import { test } from 'node:test'
import { normalizeWhatsAppNumber } from './phone.ts'

test('Malaysian mobiles, however they are typed', () => {
  for (const input of ['0123456789', '012-345 6789', '+60 12-345 6789', '60123456789', '+60 0123456789', '123456789']) {
    assert.equal(normalizeWhatsAppNumber(input), '60123456789', input)
  }
  assert.equal(normalizeWhatsAppNumber('011-2345 6789'), '601123456789')
})

test('other numbers are left as they were', () => {
  assert.equal(normalizeWhatsAppNumber('+65 9123 4567'), '6591234567')
  assert.equal(normalizeWhatsAppNumber('03-1234 5678'), '60312345678')
  assert.equal(normalizeWhatsAppNumber(' '), null)
})
