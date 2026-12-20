import { renderWhatsAppTemplate } from './render.ts'

// Answers to common client questions (claude.md §8d). Premiums never go in here:
// they come from the Auto Quote price sheet.

export type ReplyInput = { topic: string; summary: string; body: string; keywords: string[] }

const LIMITS = { topic: 100, summary: 300, body: 4000 } as const
const LABELS = { topic: 'Question', summary: 'When to use it', body: 'Answer' } as const

/** Returns the cleaned answer, or what's wrong with it. */
export function parseReply(raw: unknown): ReplyInput | { error: string } {
  const input = (raw ?? {}) as Record<string, unknown>
  const text = { topic: '', summary: '', body: '' }
  for (const key of ['topic', 'summary', 'body'] as const) {
    const value = input[key]
    text[key] = typeof value === 'string' ? value.trim() : ''
    if (!text[key]) return { error: `${LABELS[key]} is required` }
    if (text[key].length > LIMITS[key]) return { error: `${LABELS[key]} must be ${LIMITS[key]} characters or fewer` }
  }
  const { unknownPlaceholders } = renderWhatsAppTemplate(text.body, {})
  if (unknownPlaceholders.length > 0) {
    return { error: `Unknown placeholder: {{${unknownPlaceholders[0]}}}` }
  }
  const words = Array.isArray(input.keywords) ? input.keywords : []
  const keywords = [...new Set(
    words.filter((word): word is string => typeof word === 'string').map((word) => word.trim().toLowerCase()).filter(Boolean)
  )]
  if (keywords.length > 30 || keywords.some((word) => word.length > 50)) {
    return { error: 'Use up to 30 keywords of 50 characters or fewer' }
  }
  return { ...text, keywords }
}
