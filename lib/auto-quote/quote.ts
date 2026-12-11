// Medical auto quote (claude.md §8c): one WhatsApp message per person, then
// each plan's brochure once. Ported from andrew.my (lib/whatsapp/quote.ts); keep
// the two in step. Pure functions, so `npm test` can check them without a
// database. Prices only ever come from the rows passed in; nothing here invents
// a figure.

// Relative imports so `npm test` (plain Node, no path aliases) can load this file.
import { OPTION_INFO, type Plan, type PlanOption } from '../medical/plans.ts'
import {
  formatAmount,
  optionFigures,
  originalPrice,
  priceFor,
  type Gender,
  type PriceResult,
  type PriceRow,
} from '../medical/pricing.ts'

export type QuoteInputPerson = {
  name: string
  /** null for the person who filled in the form. */
  relationship: string | null
  dob: string | null
  gender: Gender | null
  smoker: boolean | null
}

export type QuotedPerson = {
  label: string
  name: string
  dob: string | null
  price: PriceResult
}

export type QuotablePerson = QuotedPerson & {
  price: PriceResult & { option: PlanOption; monthly: number }
}

export const SYSTEM_TEMPLATE_KEYS = [
  'medical_health_assured',
  'medical_health_insured',
  'quote_thank_you',
] as const
export type SystemTemplateKey = (typeof SYSTEM_TEMPLATE_KEYS)[number]

/** The template each plan's message uses. Its attachment is that plan's brochure. */
export const PLAN_TEMPLATE = {
  health_assured: 'medical_health_assured',
  health_insured: 'medical_health_insured',
} as const satisfies Record<Plan, SystemTemplateKey>

export const templateForOption = (option: PlanOption) => PLAN_TEMPLATE[OPTION_INFO[option].plan]

const RELATIONSHIP_LABELS: Record<string, string> = {
  spouse: 'Spouse',
  child: 'Child',
  parent: 'Parent',
  sibling: 'Sibling',
  friend: 'Friend',
  other: 'Other',
}

/** "You", "Spouse", and "Child 1", "Child 2" when a relationship repeats. */
function labels(people: QuoteInputPerson[]): string[] {
  const totals = new Map<string, number>()
  for (const p of people) {
    if (p.relationship) totals.set(p.relationship, (totals.get(p.relationship) ?? 0) + 1)
  }
  const seen = new Map<string, number>()
  return people.map((p) => {
    if (!p.relationship) return 'You'
    const n = (seen.get(p.relationship) ?? 0) + 1
    seen.set(p.relationship, n)
    const label = RELATIONSHIP_LABELS[p.relationship] ?? p.relationship
    return (totals.get(p.relationship) ?? 0) > 1 ? `${label} ${n}` : label
  })
}

/** Who a remark is about: "Tan Mei Ling" for the main person, "Spouse, Lim Ah Kow" otherwise. */
export const whoLabel = (p: Pick<QuotedPerson, 'label' | 'name'>) =>
  p.label === 'You' ? p.name : `${p.label}, ${p.name}`

/** Why someone isn't quoted, in plain words for the lead history. */
export function skipReason(person: QuotedPerson): string | null {
  switch (person.price.skipped) {
    case null:
      return null
    case 'over_70':
      return `Over 70, no auto quote, follow up manually: ${whoLabel(person)}`
    case 'no_dob':
      return `Date of birth is missing or not valid, send quote manually: ${whoLabel(person)}`
    case 'missing_details':
      return `Gender or smoking status is missing, send quote manually: ${whoLabel(person)}`
    case 'no_price':
      return `No price found, send quote manually: ${whoLabel(person)}`
  }
}

export function buildQuote(
  people: QuoteInputPerson[],
  prices: PriceRow[],
  today: string
): { people: QuotedPerson[]; quotable: QuotablePerson[]; remarks: string[] } {
  const personLabels = labels(people)
  const quoted: QuotedPerson[] = people.map((p, i) => ({
    label: personLabels[i],
    name: p.name,
    dob: p.dob,
    price: priceFor(prices, p, today),
  }))
  return {
    people: quoted,
    quotable: quoted.filter(
      (p): p is QuotablePerson => p.price.monthly !== null && p.price.option !== null
    ),
    remarks: quoted.flatMap((p) => skipReason(p) ?? []),
  }
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/** "2 Mar 1991". Read as a calendar date, so it never shifts with the timezone. */
export function formatDob(dob: string): string {
  const [y, m, d] = dob.split('-').map(Number)
  return `${d} ${MONTHS[m - 1]} ${y}`
}

export type PlaceholderValues = Partial<Record<string, string | null>>

const TAG = /\{\{\s*([a-z_]+)\s*\}\}/gi

/** Fills in the placeholders. Missing or unknown ones become empty, never the raw {{tag}}. */
export function fillPlaceholders(template: string, values: PlaceholderValues): string {
  return template.replace(TAG, (_, key: string) => values[key.toLowerCase()] ?? '')
}

/** One person's quote message, from their plan's template. */
export function renderPersonMessage(
  template: string,
  person: QuotablePerson,
  values: PlaceholderValues
): string {
  const { option, monthly, age } = person.price
  return fillPlaceholders(template, {
    ...values,
    person_label: person.label,
    person_name: person.name,
    person_dob: person.dob ? formatDob(person.dob) : '',
    age: age === null ? '' : String(age),
    plan: OPTION_INFO[option].label,
    price: formatAmount(monthly),
    original_price: formatAmount(originalPrice(monthly)),
    ...optionFigures(option),
  })
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

/** Values every auto quote message can use, whoever it's about. */
export function leadValues(lead: { full_name: string; state: string | null }, senderName: string): PlaceholderValues {
  const fullName = lead.full_name.trim()
  return {
    full_name: fullName,
    first_name: fullName.split(/\s+/)[0] ?? '',
    state: lead.state?.trim() ?? '',
    sender_name: senderName,
    agent_name: senderName,
  }
}

// ─── What each built-in template can use ──────────────────────────────────────

const COMMON = ['sender_name', 'agent_name', 'full_name', 'first_name', 'state']
const PERSON = ['person_name', 'person_dob', 'person_label', 'age', 'plan', 'price', 'original_price']

export const SYSTEM_TEMPLATE_PLACEHOLDERS: Record<SystemTemplateKey, string[]> = {
  medical_health_assured: [...PERSON, 'co_insurance', 'co_insurance_cap', ...COMMON],
  medical_health_insured: [...PERSON, 'deductible', ...COMMON],
  quote_thank_you: COMMON,
}

/** Figures a plan message can't go out without. */
const REQUIRED: Record<SystemTemplateKey, string[]> = {
  medical_health_assured: ['price', 'co_insurance'],
  medical_health_insured: ['price', 'deductible'],
  quote_thank_you: [],
}

/**
 * Checks an edited built-in template. A mistyped {{tag}} would go out to clients
 * as a blank (e.g. "RM  / month"), so it's refused here instead.
 */
export function systemTemplateError(key: SystemTemplateKey, body: string): string | null {
  const used = new Set([...body.matchAll(TAG)].map((m) => m[1].toLowerCase()))
  const unknown = [...used].filter((tag) => !SYSTEM_TEMPLATE_PLACEHOLDERS[key].includes(tag))
  if (unknown.length) {
    return `This message can't use ${unknown.map((t) => `{{${t}}}`).join(', ')}`
  }
  const leftover = body.replace(TAG, '')
  if (leftover.includes('{{') || leftover.includes('}}')) {
    return 'One of the {{placeholders}} is not written correctly'
  }
  const missing = REQUIRED[key].filter((tag) => !used.has(tag))
  if (missing.length) {
    return `This message must include ${missing.map((t) => `{{${t}}}`).join(' and ')}`
  }
  return null
}
