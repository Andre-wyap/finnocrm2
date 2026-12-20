import { NextRequest, NextResponse } from 'next/server'
import { timingSafeEqual } from 'node:crypto'
import intakeSql from '@/lib/db/intake'
import { saveDueFiles } from '@/lib/wa/files'
import { saveContactNames, saveHistory, saveIncomingMessage } from '@/lib/wa/inbox'
import { readContactNames, readHistory, readIncomingMessage } from '@/lib/wa/incoming'
import { SETTLE_MS, suggestReplies } from '@/lib/wa/smart-reply'

// Evolution posts every message here for users with the inbox permission.
// On a 5xx it tries again for a while, so a short outage loses nothing.
// Message text and phone numbers never go into the server log.

function validSecret(req: NextRequest): boolean {
  const expected = Buffer.from(process.env.WA_WEBHOOK_SECRET ?? '')
  const actual = Buffer.from(req.headers.get('x-webhook-secret') ?? '')
  return expected.length > 0 && expected.length === actual.length && timingSafeEqual(expected, actual)
}

export async function POST(req: NextRequest): Promise<NextResponse> {
  if (!validSecret(req)) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  let payload: unknown
  try { payload = await req.json() } catch {
    return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 })
  }

  const names = readContactNames(payload)
  const history = readHistory(payload)
  const message = readIncomingMessage(payload)
  if (!names && !history && !message) return NextResponse.json({ result: 'ignored' })

  try {
    if (names) {
      const named = await saveContactNames(intakeSql, names)
      if (names.contacts.length > 1) console.log(`[wa/webhook] names: ${names.contacts.length} received, ${named} used`)
      return NextResponse.json({ result: 'saved', saved: named })
    }
    if (history) {
      const saved = await saveHistory(intakeSql, history)
      console.log(`[wa/webhook] past messages: ${history.length} received, ${saved} new`)
      void saveDueFiles(intakeSql)
      return NextResponse.json({ result: 'saved', saved })
    }
    const result = await saveIncomingMessage(intakeSql, message!)
    // Both carry on after the answer. The worker picks up anything they miss.
    if (result === 'saved' && message!.file) void saveDueFiles(intakeSql)
    if (result === 'saved' && message!.direction === 'in') {
      setTimeout(() => void suggestReplies(intakeSql), SETTLE_MS + 500).unref()
    }
    return NextResponse.json({ result })
  } catch (err) {
    const { code, name } = err as { code?: string; name?: string }
    console.error('[wa/webhook] save failed:', code ?? name)
    return NextResponse.json({ error: 'Could not save the message' }, { status: 500 })
  }
}
