import { insuranceAge, todayInMalaysia } from '../age.ts'
import { MAX_QUOTE_AGE, OPTION_INFO, SMOKER_FROM_AGE } from '../medical/plans.ts'
import { formatAmount, type Gender } from '../medical/pricing.ts'
import type { WaQuoteDetails } from '../../types/index.ts'
import { composeQuote, type QuoteSetup } from './compose.ts'
import { formatDob } from './quote.ts'

// Quotes inside a WhatsApp chat, for the client and their family (claude.md §8d).
// GPT only points at the client's words; dates are read here and prices come
// from the quote engine. Pure functions, so `npm test` can check them.

const MONTHS: Record<string, number> = {
  jan: 1, feb: 2, mar: 3, mac: 3, apr: 4, may: 5, mei: 5, jun: 6, jul: 7, aug: 8, ogo: 8,
  sep: 9, oct: 10, okt: 10, nov: 11, dec: 12, dis: 12,
}

/**
 * Reads a birthday as Malaysians write it: day first, or year first. Null when it
 * could mean two dates (03/04/90), so it's asked again and never guessed.
 */
export function readBirthday(text: string, today: string = todayInMalaysia()): string | null {
  const thisYear = Number(today.slice(0, 4))
  const fullYear = (value: string) => {
    if (value.length !== 2) return Number(value)
    const year = 2000 + Number(value)
    return year > thisYear ? year - 100 : year
  }
  const make = (year: number, month: number, day: number) => {
    const date = [String(year).padStart(4, '0'), ...[month, day].map((n) => String(n).padStart(2, '0'))].join('-')
    return year >= 1900 && insuranceAge(date, today) !== null ? date : null
  }

  const clean = text.trim().toLowerCase()
  const named = clean.match(/^(\d{1,2})(?:st|nd|rd|th)?[\s\-/.]*([a-z]{3,9})\.?[\s,\-/.]*(\d{4}|\d{2})$/)
  if (named) {
    const month = MONTHS[named[2].slice(0, 3)]
    return month ? make(fullYear(named[3]), month, Number(named[1])) : null
  }
  const parts = clean.match(/^(\d{4}|\d{1,2})\s*[-/.\s]\s*(\d{1,2})\s*[-/.\s]\s*(\d{4}|\d{1,2})$/)
  if (!parts) return null
  const [a, b, c] = parts.slice(1)
  const [first, second, last] = [a, b, c].map(Number)
  if (a.length === 4) return c.length === 4 ? null : make(first, second, last)
  if (c.length === 4) return second > 12 ? make(last, first, second) : make(last, second, first)
  if (c.length !== 2 && a.length !== 2) return null
  if (first > 31) return make(fullYear(a), second, last)
  if (last <= 31 || c.length !== 2) return null // 15/08/07: 2007 or 2015?
  if (first <= 12 && second <= 12 && first !== second) return null
  return second > 12 ? make(fullYear(c), first, second) : make(fullYear(c), second, first)
}

// ─── Who wants a quote ───────────────────────────────────────────────────────

/** Fixed words, so nothing GPT makes up can reach a client. */
const RELATIONS = {
  self: { label: 'Self', gender: null, single: true },
  wife: { label: 'Wife', gender: 'female', single: true },
  husband: { label: 'Husband', gender: 'male', single: true },
  father: { label: 'Father', gender: 'male', single: true },
  mother: { label: 'Mother', gender: 'female', single: true },
  son: { label: 'Son', gender: 'male', single: false },
  daughter: { label: 'Daughter', gender: 'female', single: false },
  child: { label: 'Child', gender: null, single: false },
  brother: { label: 'Brother', gender: 'male', single: false },
  sister: { label: 'Sister', gender: 'female', single: false },
  friend: { label: 'Friend', gender: null, single: false },
  other: { label: 'Family member', gender: null, single: false },
} as const satisfies Record<string, { label: string; gender: Gender | null; single: boolean }>
export type Relation = keyof typeof RELATIONS
export const RELATION_NAMES = Object.keys(RELATIONS) as Relation[]

const MAX_PEOPLE = 6
/** Leaves room under the 4,000 characters a message may have. */
const MAX_BODY = 3400

export type QuotePerson = {
  key: string
  relation: Relation
  name: string | null
  birthday: string | null
  /** What they typed, when it could be two dates. */
  unclear: string | null
  gender: Gender | null
  smoker: boolean | null
  quoted: { monthly: number; plan: string; on: string } | null
}

/** Kept on the chat (`wa_chats.quote_info`). */
export type QuoteInfo = {
  people: QuotePerson[]
  /** How the client asked to be addressed. */
  name: string | null
  name_asked: boolean
  phone_asked: boolean
  /** The CRM made this chat's lead, so its name is only a WhatsApp name. */
  lead_created: boolean
}
export const readInfo = (value: Partial<QuoteInfo> | null): QuoteInfo => ({
  people: [], name: null, name_asked: false, phone_asked: false, lead_created: false, ...value,
})

export type FoundPerson = {
  id: string | null
  relation: Relation
  name: string | null
  /** Copied from the client's message. */
  birthday: string | null
  gender: Gender | null
  smoker: boolean | null
}

const typedIn = (words: string[], text: string) => words.some((word) => word.toLowerCase().includes(text.toLowerCase()))

/** A name the client really typed, or null. */
export function readName(name: string | null, words: string[]): string | null {
  const clean = name?.trim().replace(/\s+/g, ' ') ?? ''
  return /^\p{L}[\p{L}\p{M} .'’/@-]{0,59}$/u.test(clean) && typedIn(words, clean) ? clean : null
}

/** Adds what the client just said. `fresh` is what they wrote since our last reply. */
export function mergePeople(
  stored: QuotePerson[], found: FoundPerson[], words: string[], fresh: string[], today: string
): QuotePerson[] {
  const people = stored.map((person) => ({ ...person }))
  for (const item of found) {
    const typed = item.birthday?.trim()
    const written = typed && typedIn(words, typed) ? typed : null
    const birthday = written ? readBirthday(written, today) : null

    let person = people.find((p) => p.key === item.id && p.relation === item.relation)
      ?? people.find((p) => p.relation === item.relation
        && (RELATIONS[p.relation].single || (birthday !== null && p.birthday === birthday)))
    if (!person) {
      if (people.length >= MAX_PEOPLE) continue
      const last = Math.max(0, ...people.map((p) => Number(p.key.slice(1)) || 0))
      person = {
        key: `p${last + 1}`, relation: item.relation, name: null, birthday: null, unclear: null,
        gender: RELATIONS[item.relation].gender, smoker: null, quoted: null,
      }
      people.push(person)
    }

    const before = JSON.stringify([person.birthday, person.gender, person.smoker])
    person.name = readName(item.name, words) ?? person.name
    if (birthday) {
      person.birthday = birthday
      person.unclear = null
    } else if (written && typedIn(fresh, written)) {
      // Ask again rather than quietly using an older date.
      person.birthday = null
      person.unclear = written.slice(0, 30)
    }
    person.gender = RELATIONS[person.relation].gender ?? item.gender ?? person.gender
    person.smoker = item.smoker ?? person.smoker
    if (JSON.stringify([person.birthday, person.gender, person.smoker]) !== before) person.quoted = null
  }
  return people
}

// ─── Working out the quotes ──────────────────────────────────────────────────

export type QuoteLead = {
  full_name: string
  state: string | null
  date_of_birth: string | null
  gender: Gender | null
  smoking_status: 'smoker' | 'non_smoker' | null
}

type Need = 'birthday' | 'gender' | 'smoker'

/** What the client typed comes first; their lead fills in the rest. */
function withLead(person: QuotePerson, lead: QuoteLead | null): QuotePerson {
  if (person.relation !== 'self' || !lead) return person
  return {
    ...person,
    birthday: person.birthday ?? (person.unclear ? null : lead.date_of_birth),
    gender: person.gender ?? lead.gender,
    smoker: person.smoker ?? (lead.smoking_status ? lead.smoking_status === 'smoker' : null),
  }
}

function needsOf(person: QuotePerson, today: string): Need[] {
  const age = insuranceAge(person.birthday, today)
  if (age !== null && age > MAX_QUOTE_AGE) return []
  return [
    ...(age === null ? ['birthday' as const] : []),
    ...(person.gender ? [] : ['gender' as const]),
    ...(person.smoker === null && (age === null || age >= SMOKER_FROM_AGE) ? ['smoker' as const] : []),
  ]
}

export type ChatQuotes = {
  /** The quotes to send now, as one message. Empty when none are ready. */
  body: string
  people: WaQuoteDetails['people']
  brochures: WaQuoteDetails['brochures']
  from_chat: WaQuoteDetails['from_chat']
  missing: { person: QuotePerson; needs: Need[] }[]
}

/** Everyone who still needs a quote: priced if ready, listed if something is missing. */
export function quoteForChat(
  setup: QuoteSetup, info: QuoteInfo, lead: QuoteLead | null, senderName: string
): ChatQuotes {
  const result: ChatQuotes = { body: '', people: [], brochures: [], from_chat: {}, missing: [] }
  const ownName = info.name ?? (lead && !info.lead_created ? lead.full_name.trim() : null)
  for (const typed of info.people) {
    if (typed.quoted) continue
    const person = withLead(typed, lead)
    const needs = needsOf(person, setup.today)
    if (needs.length > 0) {
      result.missing.push({ person: typed, needs })
      continue
    }
    const name = person.relation === 'self'
      ? ownName || 'you'
      : person.name ?? `your ${RELATIONS[person.relation].label.toLowerCase()}`
    const quote = composeQuote(
      setup, { full_name: ownName || 'you', state: lead?.state ?? null },
      [{ name, relationship: null, dob: person.birthday, gender: person.gender, smoker: person.smoker }], senderName
    )
    const [message] = quote.messages
    const { option, monthly, age } = quote.people[0].price
    // Over 70, no price, or the plan's message is off: left for the user.
    if (!message || !option || monthly === null || result.body.length + message.body.length > MAX_BODY) continue

    result.body += `${result.body && '\n\n'}${message.body}`
    result.people.push({
      key: person.key, label: labelOf(person), date_of_birth: person.birthday!, gender: person.gender!,
      smoker: age! < SMOKER_FROM_AGE ? null : person.smoker, age: age!, plan: OPTION_INFO[option].label, monthly,
    })
    for (const { template_id, file_name } of quote.brochures) {
      if (!result.brochures.some((brochure) => brochure.template_id === template_id)) {
        result.brochures.push({ template_id, file_name })
      }
    }
    if (person.relation === 'self') {
      result.from_chat = {
        ...(typed.birthday && { date_of_birth: typed.birthday }),
        ...(typed.gender && { gender: typed.gender }),
        ...(typed.smoker !== null && { smoking_status: typed.smoker ? 'smoker' as const : 'non_smoker' as const }),
      }
    }
  }
  return result
}

// ─── Asking for what's missing ───────────────────────────────────────────────

export type Asks = { name: boolean; phone: boolean }

/** What to ask for, in plain words: for GPT to phrase, and for the fallback. */
export function askList(missing: ChatQuotes['missing'], asks: Asks): string[] {
  return [
    ...(asks.name ? ['How to address you'] : []),
    ...(asks.phone ? ['Your mobile number'] : []),
    ...missing.flatMap(({ person, needs }) => {
      const own = person.relation === 'self'
      const whose = own ? 'Your' : `${person.name ?? `Your ${RELATIONS[person.relation].label.toLowerCase()}`}’s`
      const who = own ? 'you smoke' : `${person.name ?? `your ${RELATIONS[person.relation].label.toLowerCase()}`} smokes`
      return needs.map((need) =>
        need === 'birthday'
          ? `${whose} birthday${person.unclear ? ` (${person.unclear} could be two dates, so with the month in words)` : ''}`
          : need === 'gender' ? `${whose} gender` : `Whether ${who}`
      )
    }),
  ]
}

export const plainQuestion = (list: string[]): string =>
  `May I have a few details for the quote?\n\n${list.map((item) => `• ${item}`).join('\n')}`

const NOT_ALLOWED = /https?:|www\.|\bRM\b|[$%]|price|premium|cheap|discount|cover|approv|guarantee|eligib|qualif|claim|promis|harga|diskaun|lulus|jamin|lindung|价|保费|折扣|批准|保证|理赔/i

/** GPT's wording, unless it says anything beyond asking. */
export function checkQuestion(text: string | null, list: string[]): string | null {
  const clean = text?.trim() ?? ''
  if (clean.length < 8 || clean.length > 500 || NOT_ALLOWED.test(clean) || !/[?？]/.test(clean)) return null
  // Only numbers the client typed, such as an unclear date, may be repeated.
  const known = list.join(' ')
  return (clean.match(/\d+/g) ?? []).every((digits) => known.includes(digits)) ? clean : null
}

// ─── The family remark ───────────────────────────────────────────────────────

export const labelOf = (person: Pick<QuotePerson, 'relation' | 'name'>): string =>
  person.name ? `${RELATIONS[person.relation].label} (${person.name})` : RELATIONS[person.relation].label

const NEED_WORDS: Record<Need, string> = { birthday: 'birthday', gender: 'gender', smoker: 'smoking status' }

/** One line each, for the lead's history and for GPT. */
export function describePerson(typed: QuotePerson, lead: QuoteLead | null, today: string): string {
  const person = withLead(typed, lead)
  const age = insuranceAge(person.birthday, today)
  const known = [
    person.birthday && formatDob(person.birthday),
    person.gender,
    person.smoker === null ? null : person.smoker ? 'smoker' : 'non-smoker',
  ].filter(Boolean).join(', ')
  const needs = needsOf(person, today).map((need) => NEED_WORDS[need])
  const state = person.quoted
    ? `Quoted RM ${formatAmount(person.quoted.monthly)}/month (${person.quoted.plan}) on ${formatDob(person.quoted.on)}`
    : age !== null && age > MAX_QUOTE_AGE ? 'Over 70, quote by hand'
      : needs.length > 0 ? `Still needed: ${needs.join(', ')}` : 'Not quoted yet'
  return `${labelOf(person)}: ${known ? `${known}. ` : ''}${state}`
}

/** Null until someone besides the client is involved: their own details are on the lead. */
export function familyRemark(info: QuoteInfo, lead: QuoteLead | null, today: string): string | null {
  if (!info.people.some((person) => person.relation !== 'self')) return null
  return [
    `Family Quotes (from WhatsApp, updated ${formatDob(today)})`,
    ...info.people.map((person) => `• ${describePerson(person, lead, today)}`),
  ].join('\n')
}
