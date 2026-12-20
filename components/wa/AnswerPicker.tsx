'use client'

import { useState } from 'react'
import { BookOpen } from 'lucide-react'
import { apiFetch } from '@/lib/api/client'
import { renderWhatsAppTemplate } from '@/lib/wa/render'
import { Button } from '@/components/ui/button'
import { Dialog } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import type { WaChat, WaReply } from '@/types'

type Answer = Pick<WaReply, 'id' | 'topic' | 'summary' | 'body' | 'keywords'>

/** Puts an approved answer in the reply box. Nothing is sent until the user taps Send. */
export function AnswerPicker({ chat, disabled, onPick }: {
  chat: WaChat
  disabled: boolean
  onPick: (text: string) => void
}) {
  const [open, setOpen] = useState(false)
  const [answers, setAnswers] = useState<Answer[] | null>(null)
  const [query, setQuery] = useState('')
  const [error, setError] = useState('')

  async function show() {
    setOpen(true)
    setQuery('')
    setError('')
    const res = await apiFetch('/api/wa/replies').catch(() => null)
    if (res?.ok) setAnswers(await res.json())
    else setError('Couldn’t load the answers. Please try again.')
  }

  const term = query.trim().toLowerCase()
  const found = answers?.filter((answer) =>
    [answer.topic, answer.summary, answer.body, ...answer.keywords].some((text) => text.toLowerCase().includes(term))
  )

  return (
    <>
      <Button size="sm" variant="ghost" className="mb-2" disabled={disabled} onClick={show}>
        <BookOpen size={15} /> Use an Answer
      </Button>
      <Dialog open={open} onClose={() => setOpen(false)} title="Use an Answer">
        <div className="space-y-3">
          <Input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            aria-label="Search answers"
            placeholder="Search, e.g. deductible"
          />
          {error && <p role="alert" className="text-sm text-red-500">{error}</p>}
          {!answers && !error && <p className="text-sm text-text-secondary">Loading…</p>}
          {answers?.length === 0 && (
            <p className="text-sm text-text-secondary">
              No approved answers yet. An admin approves them in WhatsApp Automation → Knowledge.
            </p>
          )}
          {answers && answers.length > 0 && found?.length === 0 && (
            <p className="text-sm text-text-secondary">No answers match your search.</p>
          )}
          <ul className="max-h-[50vh] space-y-1.5 overflow-y-auto">
            {found?.map((answer) => (
              <li key={answer.id}>
                <button
                  type="button"
                  onClick={() => {
                    onPick(renderWhatsAppTemplate(answer.body, { full_name: chat.lead_name, agent_name: chat.owner_name }).text)
                    setOpen(false)
                  }}
                  className="w-full rounded-button border border-border px-3 py-2 text-left transition-colors hover:border-finno-500"
                >
                  <span className="block text-sm font-medium text-text-primary">{answer.topic}</span>
                  <span className="line-clamp-2 text-xs text-text-secondary">{answer.body}</span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      </Dialog>
    </>
  )
}
