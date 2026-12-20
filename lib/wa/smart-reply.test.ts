import assert from 'node:assert/strict'
import { test } from 'node:test'
import { hidePersonal, readWaiting } from './smart-reply.ts'

const m = (direction: 'in' | 'out', body: string | null, media_type: string | null = null) =>
  ({ id: 'x', direction, body, media_type })

test('only plain text since our last reply is answered', () => {
  assert.deepEqual(readWaiting([m('in', null, 'image'), m('out', 'ok'), m('in', 'a'), m('in', 'b')]), ['a', 'b'])
  assert.equal(readWaiting([m('out', 'ok'), m('in', 'What is this?'), m('in', null, 'audio')]), null)
  assert.equal(readWaiting([m('out', 'ok'), m('in', 'My IC', 'image'), m('in', 'What is deductible?')]), null)
  assert.equal(readWaiting([m('in', 'a'), m('out', 'ok')]), null)
  assert.equal(readWaiting([]), null)
})

test('numbers and emails are hidden, dates and amounts stay', () => {
  assert.equal(
    hidePersonal('IC 900312-10-5473, call +60 12-345 6789 or a@b.com. Born 12-03-1990, budget 250'),
    'IC [number], call [number] or [email] Born 12-03-1990, budget 250'
  )
})
