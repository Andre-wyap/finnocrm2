import intakeSql from '@/lib/db/intake'
import { withUser } from '@/lib/db/rls'
import { crmMessagesToday } from '@/lib/wa/chats'
import { EvolutionError, sendText } from '@/lib/wa/evolution'
import { saveIncomingMessage } from '@/lib/wa/inbox'
import { getWhatsAppSafetyConfig } from '@/lib/wa/schedule'

// A reply typed on the WhatsApp page. Sent straight away rather than through the
// queue, at any hour, but counted in the daily cap. Never retried by itself.

type Target = {
  phone: string | null
  lid: string | null
  lead_id: string | null
  lead_agent_id: string | null
  instance_name: string | null
  wa_status: string | null
}

export type ReplyResult = { ok: true } | { ok: false; status: number; error: string }

const refuse = (status: number, error: string): ReplyResult => ({ ok: false, status, error })

export async function sendReply(profileId: string, chatId: string, text: string): Promise<ReplyResult> {
  const target = await withUser(profileId, async (tx) => {
    const [row] = await tx<Target[]>`
      SELECT c.phone, c.lid, c.lead_id, l.assigned_agent_id AS lead_agent_id,
             wi.instance_name, wi.status::text AS wa_status
      FROM wa_chats c
      LEFT JOIN leads l ON l.id = c.lead_id
      LEFT JOIN wa_instances wi ON wi.profile_id = c.owner_profile_id
      WHERE c.id = ${chatId}::uuid AND c.archived_at IS NULL
        AND c.owner_profile_id = ${profileId}::uuid AND current_user_has_inbox()
    `
    return row
  })
  if (!target) return refuse(403, 'Only the owner of this WhatsApp number can reply.')
  // A lead this user can no longer see has no agent here either.
  if (target.lead_id && target.lead_agent_id !== profileId) {
    return refuse(409, 'This lead is now assigned to someone else, so you can’t reply from here.')
  }
  if (!target.instance_name || target.wa_status === 'disconnected') {
    return refuse(409, 'Your WhatsApp isn’t connected. Reconnect it on your Profile page.')
  }
  const { dailySendCap } = getWhatsAppSafetyConfig()
  if ((await crmMessagesToday(intakeSql, profileId)) >= dailySendCap) {
    return refuse(429, `You’ve reached today’s limit of ${dailySendCap} messages from the CRM. Reply from your phone instead.`)
  }

  let messageId: string | null
  try {
    messageId = await sendText(target.instance_name, target.phone ?? `${target.lid}@lid`, text)
  } catch (err) {
    const kind = err instanceof EvolutionError ? err.kind : 'ambiguous'
    console.error('[wa/reply] send failed:', kind, err instanceof EvolutionError ? err.status : '')
    if (kind === 'ambiguous') {
      return refuse(502, 'WhatsApp didn’t confirm it. Check your phone before sending it again.')
    }
    return refuse(502, 'Not sent. Check that your WhatsApp is connected, then try again.')
  }

  // Shown straight away. If this fails, Evolution's own copy still saves it.
  if (messageId) {
    await saveIncomingMessage(intakeSql, {
      instanceName: target.instance_name,
      phone: target.phone,
      lid: target.lid,
      contactName: null,
      messageId,
      direction: 'out',
      source: 'crm',
      body: text,
      mediaType: null,
      sentAt: new Date(),
    }).catch(() => console.error('[wa/reply] sent, but not saved yet'))
  }
  return { ok: true }
}
