import { insuranceAge, todayInMalaysia } from '../age.ts'
import { OPTION_INFO, SMOKER_FROM_AGE } from '../medical/plans.ts'
import type { Gender } from '../medical/pricing.ts'
import type { WaQuoteDetails } from '../../types/index.ts'
import { composeQuote, type QuoteSetup } from './compose.ts'

// Quotes inside a WhatsApp chat (claude.md §8d). GPT only points at the client's
// words; the date is read here and the price comes from the quote engine.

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

/** What GPT found in the chat. `birthday` is copied from the client's message. */
export type FoundDetails = { birthday: string | null; gender: Gender | null; smoker: boolean | null }

export type QuoteLead = {
  full_name: string
  state: string | null
  date_of_birth: string | null
  gender: Gender | null
  smoking_status: 'smoker' | 'non_smoker' | null
}

export type ChatQuote =
  | { missing: ('birthday' | 'gender' | 'smoker')[] }
  | { body: string; details: WaQuoteDetails }
  /** No quote is possible: over 70, no price, or the plan's message is off. */
  | null

/** What the client wrote comes first; the lead fills in the rest. */
export function quoteForChat(
  setup: QuoteSetup, lead: QuoteLead | null, found: FoundDetails, clientWords: string[], senderName: string
): ChatQuote {
  // Only a date the client really typed counts.
  const written = found.birthday?.trim()
  const typed = Boolean(written && clientWords.some((words) => words.includes(written)))
  const chatDob = typed ? readBirthday(written!, setup.today) : null
  // Typed but unclear: ask again rather than quietly using an older date.
  const dob = chatDob ?? (typed ? null : lead?.date_of_birth ?? null)
  const gender = found.gender ?? lead?.gender ?? null
  const smoker = found.smoker ?? (lead?.smoking_status ? lead.smoking_status === 'smoker' : null)

  const age = insuranceAge(dob, setup.today)
  const missing: ('birthday' | 'gender' | 'smoker')[] = []
  if (age === null) missing.push('birthday')
  if (!gender) missing.push('gender')
  if (smoker === null && (age === null || age >= SMOKER_FROM_AGE)) missing.push('smoker')
  if (missing.length > 0) return { missing }

  const name = lead?.full_name.trim() || 'you'
  const quote = composeQuote(
    setup, { full_name: name, state: lead?.state ?? null },
    [{ name, relationship: null, dob, gender, smoker }], senderName
  )
  const [message] = quote.messages
  const { option, monthly } = quote.people[0].price
  if (!message || !option || monthly === null) return null
  const [brochure] = quote.brochures
  return {
    body: message.body,
    details: {
      date_of_birth: dob!, gender: gender!, smoker, age: age!, plan: OPTION_INFO[option].label, monthly,
      brochure: brochure ? { template_id: brochure.template_id, file_name: brochure.file_name } : null,
      from_chat: {
        ...(chatDob && { date_of_birth: chatDob }),
        ...(found.gender && { gender: found.gender }),
        ...(found.smoker !== null && { smoking_status: found.smoker ? 'smoker' : 'non_smoker' }),
      },
    },
  }
}

const LINES = {
  birthday: /birth|\bdob\b|lahir|生日/i,
  gender: /gender|\bsex\b|jantina|性别/i,
  smoker: /smok|rokok|抽烟/i,
}

/**
 * The approved answer that asks for quote details, keeping only the lines still
 * needed. Null if this answer doesn't ask for all three.
 */
export function askForMissing(answer: string, missing: ('birthday' | 'gender' | 'smoker')[]): string | null {
  const lines = answer.split('\n')
  if (!Object.values(LINES).every((line) => lines.some((text) => line.test(text)))) return null
  if (missing.length === 3) return answer
  const keep = missing.map((name) => LINES[name])
  // A line ending in ":" is a detail to fill in; the rest is the wording around it.
  const firstDetail = lines.findIndex((text) => Object.values(LINES).some((line) => line.test(text)))
  return lines
    .filter((text, i) => i < firstDetail || !/:\s*$/.test(text) || keep.some((line) => line.test(text)))
    .join('\n').trim()
}
