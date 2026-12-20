import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { QuoteSetup } from './compose.ts'
import { askForMissing, quoteForChat, readBirthday } from './chat-quote.ts'

const TODAY = '2026-12-20'

test('birthdays: clear ones are read, unclear ones are not guessed', () => {
  const cases: Record<string, string | null> = {
    '97/08/07': '1997-08-07', '1997-08-07': '1997-08-07', '07/08/1997': '1997-08-07', '7.8.1997': '1997-08-07',
    '08/13/1997': '1997-08-13', '25/12/90': '1990-12-25', '5/5/90': '1990-05-05', '7 Aug 1997': '1997-08-07',
    '7th August 97': '1997-08-07', '7 ogos 1997': '1997-08-07', '3 Mac 2001': '2001-03-03', '1 Dis 05': '2005-12-01',
    '03/04/90': null, '15/08/07': null, '10/11/12': null, '31/02/1990': null, '07/08/2030': null, '29': null,
    '1997': null, '7 foo 1997': null, '970807': null, '': null,
  }
  for (const [text, want] of Object.entries(cases)) assert.equal(readBirthday(text, TODAY), want, text)
})

const row = (plan_option: string, age: number, smoker: boolean | null, premium_monthly: number) =>
  ({ effective_from: '2026-01-01', plan_option, age, gender: 'male' as const, smoker, premium_monthly })
const setup: QuoteSetup = {
  today: TODAY,
  prices: [row('assured_5', 29, false, 111), row('assured_5', 29, true, 222), row('insured_5k', 55, null, 333), row('assured_5', 10, false, 44)],
  templates: [
    { id: 'a', system_key: 'medical_health_assured', body: 'For {{person_name}}, born {{person_dob}}: RM {{price}}', is_active: true, media_file_name: 'A.pdf' },
    { id: 'i', system_key: 'medical_health_insured', body: 'RM {{price}}', is_active: false, media_file_name: null },
  ],
}
const lead = { full_name: 'Ali Abu', state: null, date_of_birth: '1971-06-25', gender: 'male' as const, smoking_status: 'smoker' as const }
const words = ['97/08/07\nMale\nNo. Smoker']

test('quotes from the chat, with the price list', () => {
  const quote = quoteForChat(setup, null, { birthday: '97/08/07', gender: 'male', smoker: false }, words, 'Andrew')
  assert.ok(quote && 'body' in quote)
  assert.equal(quote.body, 'For you, born 7 Aug 1997: RM 111')
  assert.deepEqual(quote.details, {
    date_of_birth: '1997-08-07', gender: 'male', smoker: false, age: 29, plan: '5% co-insurance', monthly: 111,
    brochure: { template_id: 'a', file_name: 'A.pdf' },
    from_chat: { date_of_birth: '1997-08-07', gender: 'male', smoking_status: 'non_smoker' },
  })
})

test('the chat comes first, the lead fills the gaps', () => {
  const quote = quoteForChat(setup, lead, { birthday: '97/08/07', gender: null, smoker: null }, words, 'Andrew')
  assert.ok(quote && 'body' in quote)
  assert.equal(quote.details.monthly, 222)
  assert.deepEqual(quote.details.from_chat, { date_of_birth: '1997-08-07' })
})

test('missing, invented and unclear details are asked for', () => {
  const none = { birthday: null, gender: null, smoker: null }
  assert.deepEqual(quoteForChat(setup, null, none, ['quote pls'], 'A'), { missing: ['birthday', 'gender', 'smoker'] })
  // Not in the client's words, so it isn't used.
  assert.deepEqual(quoteForChat(setup, null, { birthday: '01/02/1990', gender: 'male', smoker: false }, ['quote'], 'A'), { missing: ['birthday'] })
  // Unclear: not replaced by the lead's older date either.
  assert.deepEqual(quoteForChat(setup, lead, { ...none, birthday: '03/04/90' }, ['03/04/90'], 'A'), { missing: ['birthday'] })
  // Children don't need a smoking status.
  const child = quoteForChat(setup, null, { birthday: '2016-12-01', gender: 'male', smoker: null }, ['2016-12-01'], 'A')
  assert.ok(child && 'body' in child && child.details.monthly === 44)
})

test('no quote when the plan message is off, there is no price, or over 70', () => {
  const of = (birthday: string) => quoteForChat(setup, null, { birthday, gender: 'male', smoker: false }, [birthday], 'A')
  assert.equal(of('1971-12-01'), null)
  assert.equal(of('1990-01-01'), null)
  assert.equal(of('1950-01-01'), null)
})

test('asks only for what is missing, in the approved wording', () => {
  const answer = 'Can I have your:\n\nBirthday:\nGender:\nSmoker or not:\nOccupation:'
  assert.equal(askForMissing(answer, ['birthday', 'gender', 'smoker']), answer)
  assert.equal(askForMissing(answer, ['smoker']), 'Can I have your:\n\nSmoker or not:')
  assert.equal(askForMissing(answer, ['birthday', 'gender']), 'Can I have your:\n\nBirthday:\nGender:')
  assert.equal(askForMissing('Do you smoke?', ['smoker']), null)
})
