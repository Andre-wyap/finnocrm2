import type { Sql, TransactionSql } from 'postgres'
import { todayInMalaysia } from '../age.ts'
import { loadLivePrices } from '../medical/live-prices.ts'
import { OPTION_INFO } from '../medical/plans.ts'
import type { PriceRow } from '../medical/pricing.ts'
import {
  buildQuote,
  fillPlaceholders,
  leadValues,
  renderPersonMessage,
  templateForOption,
  whoLabel,
  type QuotedPerson,
  type QuoteInputPerson,
  type SystemTemplateKey,
} from './quote.ts'

export type QuoteTemplate = {
  id: string
  system_key: SystemTemplateKey
  body: string
  is_active: boolean
  media_file_name: string | null
}

export type QuoteSetup = { today: string; prices: PriceRow[]; templates: QuoteTemplate[] }

export type ComposedQuote = {
  people: QuotedPerson[]
  /** One message per quoted person, in order. Empty means no quote is possible. */
  messages: { template_id: string; body: string; description: string }[]
  /** Each brochure once. Sent after the last message. */
  brochures: { template_id: string; file_name: string; description: string }[]
  /** Sent instead when there are no messages. */
  thankYou: { template_id: string; body: string; description: string } | null
  /** What someone has to do by hand, for the lead history. */
  remarks: string[]
}

export async function loadQuoteSetup(sql: Sql | TransactionSql): Promise<QuoteSetup> {
  const today = todayInMalaysia()
  const prices = await loadLivePrices(sql, today)
  const templates = await sql<QuoteTemplate[]>`
    SELECT t.id, t.system_key, t.body, t.is_active, m.file_name AS media_file_name
    FROM wa_templates t
    LEFT JOIN wa_media m ON m.id = t.media_id
    WHERE t.system_key IS NOT NULL
  `
  return { today, prices, templates }
}

/** Works out everything a lead gets. Used by the worker and by Test Quote, so both always agree. */
export function composeQuote(
  setup: QuoteSetup,
  lead: { full_name: string; state: string | null },
  people: QuoteInputPerson[],
  senderName: string
): ComposedQuote {
  const values = leadValues(lead, senderName)
  const active = (key: SystemTemplateKey) =>
    setup.templates.find((t) => t.system_key === key && t.is_active)

  const quote = buildQuote(people, setup.prices, setup.today)
  const remarks = [...quote.remarks]
  const messages: ComposedQuote['messages'] = []
  const brochures: ComposedQuote['brochures'] = []

  for (const person of quote.quotable) {
    const template = active(templateForOption(person.price.option))
    if (!template) {
      remarks.push(`The message for this plan is switched off, send quote manually: ${whoLabel(person)}`)
      continue
    }
    messages.push({
      template_id: template.id,
      body: renderPersonMessage(template.body, person, values),
      description: `auto quote (${OPTION_INFO[person.price.option].label})`,
    })
    if (!template.media_file_name) {
      const remark = 'No brochure is attached to this plan’s message, send the brochure manually'
      if (!remarks.includes(remark)) remarks.push(remark)
    } else if (!brochures.some((b) => b.template_id === template.id)) {
      brochures.push({
        template_id: template.id,
        file_name: template.media_file_name,
        description: `brochure (${template.media_file_name})`,
      })
    }
  }

  let thankYou: ComposedQuote['thankYou'] = null
  if (messages.length === 0) {
    const template = active('quote_thank_you')
    if (template) {
      thankYou = {
        template_id: template.id,
        body: fillPlaceholders(template.body, values).trim(),
        description: 'thank-you message',
      }
    }
  }
  return { people: quote.people, messages, brochures, thankYou, remarks }
}
