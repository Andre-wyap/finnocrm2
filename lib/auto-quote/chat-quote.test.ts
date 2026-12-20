import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { QuoteSetup } from './compose.ts'
import {
  askList, checkQuestion, familyRemark, mergePeople, plainQuestion, quoteForChat, readBirthday, readInfo, readName,
  type FoundPerson, type QuoteLead, type QuotePerson, type Relation,
} from './chat-quote.ts'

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
const lead: QuoteLead = { full_name: 'Ali Abu', state: null, date_of_birth: '1971-06-25', gender: 'male', smoking_status: 'smoker' }
const found = (relation: Relation, o: Partial<FoundPerson> = {}): FoundPerson =>
  ({ id: null, relation, name: null, birthday: null, gender: null, smoker: null, ...o })
const merge = (stored: QuotePerson[], people: FoundPerson[], text: string) => mergePeople(stored, people, [text], [text], TODAY)
const quote = (people: QuotePerson[], of: QuoteLead | null = null, more = {}) =>
  quoteForChat(setup, readInfo({ people, ...more }), of, 'Andrew')
const needs = (people: QuotePerson[], of: QuoteLead | null = null) =>
  quote(people, of).missing.map((item) => [item.person.relation, ...item.needs])
const ME = '97/08/07\nMale\nNo. Smoker'
const me = found('self', { birthday: '97/08/07', gender: 'male', smoker: false })

test('quotes the client from the chat and the price list', () => {
  const result = quote(merge([], [me], ME))
  assert.equal(result.body, 'For you, born 7 Aug 1997: RM 111')
  assert.deepEqual(result.people, [{
    key: 'p1', label: 'Self', date_of_birth: '1997-08-07', gender: 'male', smoker: false, age: 29, plan: '5% co-insurance', monthly: 111,
  }])
  assert.deepEqual(result.brochures, [{ template_id: 'a', file_name: 'A.pdf' }])
  assert.deepEqual(result.from_chat, { date_of_birth: '1997-08-07', gender: 'male', smoking_status: 'non_smoker' })
})

test('the chat comes first, the lead fills the gaps', () => {
  const result = quote(merge([], [found('self', { birthday: '97/08/07' })], ME), lead)
  assert.equal(result.people[0].monthly, 222)
  assert.deepEqual(result.from_chat, { date_of_birth: '1997-08-07' })
  assert.match(result.body, /^For Ali Abu,/)
  // A lead the CRM made only has a WhatsApp name, so it's never sent.
  assert.match(quote(merge([], [me], ME), lead, { lead_created: true }).body, /^For you,/)
  assert.match(quote(merge([], [me], ME), lead, { lead_created: true, name: 'Siti' }).body, /^For Siti,/)
})

test('a family is quoted together, each brochure once', () => {
  const text = `${ME} husband 1997-08-01 smoker, son 2016-12-01, daughter`
  const people = merge([], [
    me, found('husband', { birthday: '1997-08-01', smoker: true }), found('son', { birthday: '2016-12-01' }), found('daughter'),
  ], text)
  const result = quote(people)
  assert.deepEqual(result.people.map((person) => [person.label, person.monthly, person.smoker]),
    [['Self', 111, false], ['Husband', 222, true], ['Son', 44, null]])
  assert.equal(result.body.split('\n\n').length, 3)
  assert.match(result.body, /For your husband, .*\n\nFor your son,/)
  assert.equal(result.brochures.length, 1)
  // The relation gives the gender.
  assert.deepEqual(result.missing.map((item) => item.needs), [['birthday', 'smoker']])
})

test('people are updated, not added again', () => {
  const first = merge([], [found('wife', { birthday: '3 May 1992' }), found('son', { birthday: '2016-12-01' })], 'wife 3 May 1992, son 2016-12-01')
  first[0].quoted = first[1].quoted = { monthly: 1, plan: 'x', on: TODAY }
  const next = merge(first, [found('wife', { smoker: false }), found('son', { birthday: '2016-12-01' }), found('son', { birthday: '2018-01-01' })],
    'non smoker. son 2016-12-01 and 2018-01-01')
  assert.deepEqual(next.map((person) => [person.key, person.relation, person.quoted === null]),
    [['p1', 'wife', true], ['p2', 'son', false], ['p3', 'son', true]])
  assert.equal(merge(next, [found('son', { id: 'p3', smoker: true })], 'x').length, 3)
  assert.equal(merge([], Array.from({ length: 9 }, () => found('friend')), 'x').length, 6)
})

test('missing, invented and unclear details are asked for', () => {
  assert.deepEqual(needs(merge([], [found('self')], 'quote pls')), [['self', 'birthday', 'gender', 'smoker']])
  // Not in the client's words, so it isn't used.
  assert.deepEqual(needs(merge([], [{ ...me, birthday: '01/02/1990' }], 'quote')), [['self', 'birthday']])
  // Unclear: not replaced by the lead's older date either.
  const unclear = merge([], [found('self', { birthday: '03/04/90' })], '03/04/90')
  assert.deepEqual(needs(unclear, lead), [['self', 'birthday']])
  // Once cleared up, the old text doesn't bring the question back.
  const clear = merge(unclear, [found('self', { birthday: '3 Apr 1990' })], '3 Apr 1990')
  assert.equal(mergePeople(clear, [found('self', { birthday: '03/04/90' })], ['03/04/90', 'ok'], ['ok'], TODAY)[0].birthday, '1990-04-03')
})

test('no quote and no question when the plan message is off, there is no price, or over 70', () => {
  for (const birthday of ['1971-12-01', '1990-01-01', '1950-01-01']) {
    const result = quote(merge([], [{ ...me, birthday }], birthday))
    assert.deepEqual([result.people, result.missing], [[], []], birthday)
  }
})

test('the question only asks', () => {
  const people = merge([], [found('self', { gender: 'male', smoker: false }), found('wife', { birthday: '03/04/90' })], 'wife 03/04/90')
  const list = askList(quote(people).missing, { name: true, phone: false })
  assert.deepEqual(list, ['How to address you', 'Your birthday', 'Your wife’s birthday (03/04/90 could be two dates, so with the month in words)', 'Whether your wife smokes'])
  assert.equal(checkQuestion('Sure! May I have your birthday?', list), 'Sure! May I have your birthday?')
  assert.ok(checkQuestion('Is 03/04/90 the 3rd of April, and does she smoke?'.replace('3rd', 'third'), list))
  for (const bad of [null, '', 'Send me your birthday.', 'It is RM 200, ok?', 'You will be covered, ok? Birthday?', 'Born 1990?', 'Harga murah, boleh?', 'See https://x.co ?', 'a?'.repeat(300)]) {
    assert.equal(checkQuestion(bad, list), null, String(bad))
  }
  assert.match(plainQuestion(list), /\n• Your birthday\n/)
})

test('names must be typed by the client', () => {
  assert.equal(readName('Siti Nur', ['just call me siti nur']), 'Siti Nur')
  assert.equal(readName('陈美玲', ['我叫陈美玲']), '陈美玲')
  for (const bad of ['Ali', 'call me 012', '{{x}}', '']) assert.equal(readName(bad, ['call me 012 {{x}}']), null)
})

test('the family remark', () => {
  const people = merge([], [me, found('wife', { name: 'Mei', birthday: '3 May 1992', smoker: false }), found('son'), found('father', { birthday: '1950-01-01' })],
    `${ME} wife Mei 3 May 1992 1950-01-01`)
  people[0].quoted = { monthly: 111, plan: '5% co-insurance', on: TODAY }
  assert.equal(familyRemark(readInfo({ people }), null, TODAY), [
    'Family Quotes (from WhatsApp, updated 20 Dec 2026)',
    '• Self: 7 Aug 1997, male, non-smoker. Quoted RM 111/month (5% co-insurance) on 20 Dec 2026',
    '• Wife (Mei): 3 May 1992, female, non-smoker. Not quoted yet',
    '• Son: male. Still needed: birthday, smoking status',
    '• Father: 1 Jan 1950, male. Over 70, quote by hand',
  ].join('\n'))
  assert.equal(familyRemark(readInfo({ people: people.slice(0, 1) }), null, TODAY), null)
})
