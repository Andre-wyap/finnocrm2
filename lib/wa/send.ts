import intakeSql from '@/lib/db/intake'
import { withUser } from '@/lib/db/rls'
import { markQuoteSent } from '@/lib/wa/chat-lead'
import { recordQuote, settleSuggestion } from '@/lib/wa/chats'
import { sendBrochure, sendReply, type ReplyResult } from '@/lib/wa/reply'

export const MAX_MESSAGE = 4000

/** Sends a reply and, when it answers a suggestion, finishes that: brochures, lead details and history. */
export async function sendChatMessage(
  user: { id: string; full_name: string }, chatId: string, text: string, suggestionId: string | null
): Promise<ReplyResult & { warning?: string }> {
  const result = await sendReply(user.id, chatId, text)
  if (!result.ok || !suggestionId) return result
  // The message has gone, so a problem here mustn't look like a failed send.
  // Only the send that settles it gets a quote, so a second tap can't send the brochure twice.
  const quote = await withUser(user.id, (tx) => settleSuggestion(tx, suggestionId, chatId, 'sent', user.id))
    .then((settled) => settled?.quote)
    .catch(() => console.error('[wa/send] sent, but the suggestion is still open'))
  if (!quote) return result
  await withUser(user.id, (tx) => recordQuote(tx, chatId, quote, user))
    .catch((err: { code?: string }) => console.error('[wa/send] quote sent, but not noted on the lead:', err?.code))
  await markQuoteSent(intakeSql, chatId, quote)
    .catch((err: { code?: string }) => console.error('[wa/send] quote sent, but still open:', err?.code))
  let warning: string | null = null
  for (const brochure of quote.brochures) {
    warning = (await sendBrochure(user.id, chatId, brochure.template_id)) ?? warning
  }
  return warning ? { ok: true, warning } : result
}
