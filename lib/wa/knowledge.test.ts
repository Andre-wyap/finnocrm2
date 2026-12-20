import assert from 'node:assert/strict'
import { test } from 'node:test'
import { parseReply } from './knowledge.ts'

const good = { topic: ' Waiting Period ', summary: 'asks', body: 'Hi {{first_name}}', keywords: ['Wait', 'wait ', '', 3] }

test('cleans an answer', () => {
  assert.deepEqual(parseReply(good), { topic: 'Waiting Period', summary: 'asks', body: 'Hi {{first_name}}', keywords: ['wait'] })
})

test('refuses missing text, mistyped placeholders and junk', () => {
  assert.deepEqual(parseReply({ ...good, body: '  ' }), { error: 'Answer is required' })
  assert.deepEqual(parseReply({ ...good, body: 'Hi {{frist_name}}' }), { error: 'Unknown placeholder: {{frist_name}}' })
  assert.deepEqual(parseReply({ ...good, topic: 'x'.repeat(101) }), { error: 'Question must be 100 characters or fewer' })
  assert.deepEqual(parseReply(null), { error: 'Question is required' })
})
