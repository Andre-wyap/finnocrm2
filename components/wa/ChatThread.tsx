'use client'

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Send, Sparkles } from 'lucide-react'
import { apiFetch } from '@/lib/api/client'
import { AnswerPicker } from '@/components/wa/AnswerPicker'
import { Button } from '@/components/ui/button'
import { formatDob } from '@/lib/auto-quote/quote'
import { formatAmount } from '@/lib/medical/pricing'
import { cn } from '@/lib/utils'
import type { WaChat, WaChatMessage, WaQuoteDetails, WaSuggestion } from '@/types'

const quoteLine = (person: WaQuoteDetails['people'][number]) => [
  `Born ${formatDob(person.date_of_birth)}`,
  `Age ${person.age}`,
  person.gender === 'male' ? 'Male' : 'Female',
  ...(person.smoker === null ? [] : [person.smoker ? 'Smoker' : 'Non-smoker']),
  person.plan,
  `RM ${formatAmount(person.monthly)}/month`,
].join(' · ')
const fileNames = (quote: WaQuoteDetails) => quote.brochures.map((brochure) => brochure.file_name).join(' and ')

const PAGE = 50
const REFRESH_MS = 5000
const ZONE = 'Asia/Kuala_Lumpur'
const dayOf = (iso: string) =>
  new Date(iso).toLocaleDateString('en-MY', { timeZone: ZONE, weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' })
const timeOf = (iso: string) =>
  new Date(iso).toLocaleTimeString('en-MY', { timeZone: ZONE, hour: 'numeric', minute: '2-digit' })

const MEDIA_LABELS: Record<string, string> = {
  image: 'Photo', video: 'Video', audio: 'Voice note', document: 'File',
  sticker: 'Sticker', location: 'Location', contact: 'Contact',
}
export const mediaLabel = (type: string) => MEDIA_LABELS[type] ?? 'Message'

interface ChatThreadProps {
  chatId: string
  /** Set on the WhatsApp page. Without it the conversation is read-only. */
  myId?: string
  onChat?: (chat: WaChat) => void
  onSent?: () => void
  className?: string
}

/** One conversation. Give it a key of the chat id so switching chats starts fresh. */
export function ChatThread({ chatId, myId, onChat, onSent, className }: ChatThreadProps) {
  const [chat, setChat] = useState<WaChat | null>(null)
  const [messages, setMessages] = useState<WaChatMessage[]>([])
  const [hasMore, setHasMore] = useState(false)
  const [limit, setLimit] = useState(PAGE)
  const [problem, setProblem] = useState('')
  const [text, setText] = useState('')
  const [sending, setSending] = useState(false)
  const [suggestion, setSuggestion] = useState<WaSuggestion | null>(null)
  /** The suggestion the text in the box started from. */
  const [editedFrom, setEditedFrom] = useState<WaSuggestion | null>(null)
  const [sendError, setSendError] = useState('')
  const scroller = useRef<HTMLDivElement>(null)
  const atBottom = useRef(true)
  const heightBefore = useRef<number | null>(null)
  const latest = useRef(0)

  const load = useCallback(async () => {
    const turn = ++latest.current
    try {
      const res = await apiFetch(`/api/wa/chats/${chatId}?limit=${limit}`)
      if (turn !== latest.current) return
      if (!res.ok) {
        setProblem(res.status === 404 ? 'This chat isn’t available any more.' : 'Couldn’t load this chat. Trying again…')
        return
      }
      const data = await res.json() as { chat: WaChat; messages: WaChatMessage[]; has_more: boolean; suggestion?: WaSuggestion | null }
      if (turn !== latest.current) return
      setProblem('')
      setChat(data.chat)
      setMessages(data.messages)
      setHasMore(data.has_more)
      setSuggestion(data.suggestion ?? null)
      onChat?.(data.chat)
    } catch {
      if (turn === latest.current) setProblem('Couldn’t load this chat. Trying again…')
    }
  }, [chatId, limit, onChat])

  useEffect(() => {
     
    load()
    const timer = setInterval(() => { if (!document.hidden) load() }, REFRESH_MS)
    return () => clearInterval(timer)
  }, [load])

  // Stay at the newest message, unless the reader has scrolled up.
  useLayoutEffect(() => {
    const el = scroller.current
    if (!el) return
    if (heightBefore.current !== null) {
      el.scrollTop += el.scrollHeight - heightBefore.current
      heightBefore.current = null
    } else if (atBottom.current) {
      el.scrollTop = el.scrollHeight
    }
  }, [messages])

  async function send(suggested?: WaSuggestion) {
    const body = suggested?.body ?? text.trim()
    if (!body || sending) return
    setSending(true)
    setSendError('')
    try {
      const res = await apiFetch(`/api/wa/chats/${chatId}/messages`, {
        method: 'POST',
        body: JSON.stringify({ text: body, suggestion_id: (suggested ?? editedFrom)?.id }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        setSendError(data.error ?? 'Not sent. Please try again.')
        return
      }
      if (data.warning) setSendError(data.warning)
      if (!suggested) setText('')
      setEditedFrom(null)
      setSuggestion(null)
      atBottom.current = true
      await load()
      onSent?.()
    } catch {
      setSendError('The connection dropped. Check your phone before sending it again.')
    } finally {
      setSending(false)
    }
  }

  async function dismiss(id: string) {
    setSuggestion(null)
    latest.current++ // ignore a refresh already on its way, which would bring it back
    await apiFetch(`/api/wa/suggestions/${id}`, { method: 'DELETE', body: JSON.stringify({ chat_id: chatId }) }).catch(() => null)
  }

  const reassigned = Boolean(chat?.lead_id && chat.lead_agent_id !== myId)
  const blocked = !chat || !myId
    ? null
    : chat.owner_profile_id !== myId
      ? `Only ${chat.owner_name} can reply from this number.`
      : reassigned
        ? 'This lead is now assigned to someone else, so you can’t reply from here.'
        : null

  return (
    <div className={cn('flex min-h-0 flex-col', className)}>
      <div
        ref={scroller}
        onScroll={(event) => {
          const el = event.currentTarget
          atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 60
        }}
        className="min-h-0 flex-1 space-y-1.5 overflow-y-auto bg-surface-subtle px-4 py-4"
        tabIndex={0}
        aria-label="Messages"
      >
        {problem && <p role="status" className="text-center text-sm text-text-secondary">{problem}</p>}
        {!chat && !problem && <p className="text-center text-sm text-text-secondary">Loading…</p>}
        {hasMore && (
          <div className="text-center">
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                heightBefore.current = scroller.current?.scrollHeight ?? null
                atBottom.current = false
                setLimit((n) => n + PAGE)
              }}
            >
              Show Earlier Messages
            </Button>
          </div>
        )}
        {messages.map((message, index) => {
          const day = dayOf(message.sent_at)
          const newDay = index === 0 || dayOf(messages[index - 1].sent_at) !== day
          const out = message.direction === 'out'
          return (
            <div key={message.id}>
              {newDay && <p className="py-2 text-center text-xs font-medium text-text-secondary">{day}</p>}
              <div className={cn('flex', out ? 'justify-end' : 'justify-start')}>
                <div className={cn(
                  'max-w-[85%] rounded-card px-3.5 py-2 text-sm text-text-primary sm:max-w-[75%]',
                  out ? 'rounded-br-[4px] bg-teal-100' : 'rounded-bl-[4px] border border-border bg-surface-base'
                )}>
                  <span className="sr-only">{out ? 'Sent: ' : 'Received: '}</span>
                  {message.media_type && (
                    <p className="text-xs font-semibold text-text-secondary">
                      {mediaLabel(message.media_type)} · open WhatsApp to view
                    </p>
                  )}
                  {message.body && <p className="whitespace-pre-wrap break-words">{message.body}</p>}
                  <p className="mt-0.5 text-right text-[11px] text-text-secondary">
                    {message.source === 'crm' && 'From CRM · '}{timeOf(message.sent_at)}
                  </p>
                </div>
              </div>
            </div>
          )
        })}
      </div>

      {myId && chat && (
        <div className="border-t border-border bg-surface-base p-3">
          {blocked ? (
            <p className="py-1 text-center text-sm text-text-secondary">{blocked}</p>
          ) : (
            <>
              {sendError && <p role="alert" className="mb-2 text-sm text-red-500">{sendError}</p>}
              {suggestion && suggestion.id !== editedFrom?.id && (
                <div className="mb-2 rounded-card border border-teal-500/40 bg-teal-100/40 p-3">
                  <p className="flex items-center gap-1.5 text-xs font-semibold text-teal-700">
                    <Sparkles size={13} aria-hidden /> Suggested Reply · {suggestion.topic}
                  </p>
                  <p className="mt-1.5 max-h-40 overflow-y-auto whitespace-pre-wrap break-words text-sm text-text-primary">
                    {suggestion.body}
                  </p>
                  {suggestion.quote && (suggestion.quote.people.length > 0 || suggestion.quote.other_agent) && (
                    <div className="mt-2 space-y-0.5 border-t border-teal-500/30 pt-2 text-xs text-text-secondary">
                      {suggestion.quote.people.length > 0 && (
                        <>
                          <p className="font-semibold">Check the details:</p>
                          {suggestion.quote.people.map((person) => (
                            <p key={person.key}><span className="font-semibold">{person.label}:</span> {quoteLine(person)}</p>
                          ))}
                          <p>
                            {suggestion.quote.brochures.length > 0
                              ? `Sent with it: ${fileNames(suggestion.quote)}`
                              : 'No brochure is attached to this plan’s message, so send it from your phone.'}
                          </p>
                        </>
                      )}
                      {suggestion.quote.other_agent && (
                        <p className="text-amber-800">This number is already another agent’s lead, so no new lead was made.</p>
                      )}
                    </div>
                  )}
                  <div className="mt-2.5 flex flex-wrap gap-2">
                    <Button size="sm" variant="accent" disabled={sending} onClick={() => send(suggestion)}>Send This</Button>
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={sending}
                      onClick={() => { setText(suggestion.body); setEditedFrom(suggestion) }}
                    >
                      Edit
                    </Button>
                    <Button size="sm" variant="ghost" disabled={sending} onClick={() => dismiss(suggestion.id)}>Dismiss</Button>
                  </div>
                </div>
              )}
              <AnswerPicker
                chat={chat}
                disabled={sending}
                onPick={(answer) => setText((current) => (current.trim() ? `${current.trimEnd()}\n\n${answer}` : answer))}
              />
              {editedFrom?.quote && editedFrom.quote.brochures.length > 0 && (
                <p className="mb-2 text-xs text-text-secondary">
                  Sent with this: {fileNames(editedFrom.quote)}.{' '}
                  <button
                    type="button"
                    disabled={sending}
                    onClick={() => setEditedFrom(null)}
                    className="font-semibold text-finno-500 hover:underline"
                  >
                    Send as a normal message
                  </button>
                </p>
              )}
              <div className="flex items-end gap-2">
                <textarea
                  value={text}
                  onChange={(event) => setText(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) send()
                  }}
                  rows={2}
                  maxLength={4000}
                  readOnly={sending}
                  aria-label="Message"
                  placeholder="Write a reply…"
                  className="max-h-40 min-h-11 flex-1 resize-y rounded-button border border-border bg-surface-base px-3 py-2.5 text-sm text-text-primary placeholder:text-text-secondary focus:border-finno-500 focus:outline-none focus:ring-3 focus:ring-finno-500/15"
                />
                <Button variant="accent" onClick={() => send()} disabled={!text.trim()} loading={sending}>
                  {!sending && <Send size={15} />} Send
                </Button>
              </div>
            </>
          )}
        </div>
      )}
    </div>
  )
}
