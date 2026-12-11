'use client'

import { useCallback, useEffect, useState } from 'react'
import { AlertTriangle, CheckCircle2, Clock, XCircle } from 'lucide-react'
import { apiFetch } from '@/lib/api/client'
import type { AutoQuoteStatus as Status, LeadAutoQuote, WaJobStatus } from '@/types'

const LABELS: Record<Status, { text: string; className: string }> = {
  pending: { text: 'Preparing', className: 'bg-amber-100 text-amber-700' },
  queued: { text: 'Sending', className: 'bg-amber-100 text-amber-700' },
  sent: { text: 'Sent', className: 'bg-teal-100 text-teal-700' },
  skipped: { text: 'No Quote Sent', className: 'bg-gray-100 text-gray-500' },
  failed: { text: 'Not Sent', className: 'bg-red-100 text-red-600' },
}

const ICONS: Record<WaJobStatus, React.ReactNode> = {
  pending: <Clock size={14} className="text-amber-500" aria-label="Waiting" />,
  processing: <Clock size={14} className="text-amber-500" aria-label="Sending" />,
  sent: <CheckCircle2 size={14} className="text-teal-600" aria-label="Sent" />,
  failed: <XCircle size={14} className="text-red-500" aria-label="Not sent" />,
  cancelled: <XCircle size={14} className="text-text-secondary" aria-label="Cancelled" />,
}

const time = (value: string) =>
  new Date(value).toLocaleString('en-MY', {
    timeZone: 'Asia/Kuala_Lumpur', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit',
  })

/** Auto quote progress on the lead card. Shows nothing for other leads. */
export function AutoQuoteStatus({ leadId, onChange }: { leadId: string; onChange: () => void }) {
  const [quote, setQuote] = useState<LeadAutoQuote | null>(null)

  const load = useCallback(async () => {
    const res = await apiFetch(`/api/leads/${leadId}/auto-quote`)
    return res.ok ? ((await res.json()) as LeadAutoQuote | null) : null
  }, [leadId])

  useEffect(() => {
    let current = true
    setQuote(null)
    load().then((next) => { if (current) setQuote(next) }).catch(() => {})
    return () => { current = false }
  }, [load])

  const inProgress = quote !== null && (
    quote.status === 'pending' || quote.status === 'queued'
    || quote.messages.some((m) => m.status === 'pending' || m.status === 'processing')
  )
  useEffect(() => {
    if (!inProgress) return
    let current = true
    const timer = window.setInterval(() => {
      load().then((next) => {
        if (!current || !next) return
        setQuote((previous) => {
          if (JSON.stringify(previous) === JSON.stringify(next)) return previous
          return next
        })
      }).catch(() => {})
    }, 15_000)
    return () => { current = false; window.clearInterval(timer) }
  }, [inProgress, load])

  // A new status comes with new history entries.
  const signature = quote && `${quote.status}:${quote.messages.map((m) => m.status).join()}`
  useEffect(() => { if (signature) onChange() }, [signature, onChange])

  if (!quote) return null
  const label = LABELS[quote.status]
  return (
    <div className="space-y-3 rounded-card border border-border bg-surface-subtle p-4">
      <div className="flex items-center justify-between gap-3">
        <h3 className="text-sm font-semibold text-text-primary">Auto Quote</h3>
        <span className={`rounded-pill px-2 py-0.5 text-xs font-semibold ${label.className}`}>{label.text}</span>
      </div>
      {quote.note && (
        <p className="flex items-start gap-2 text-sm text-text-primary">
          <AlertTriangle size={15} className="mt-0.5 shrink-0 text-amber-500" /> {quote.note}
        </p>
      )}
      {quote.messages.length > 0 && (
        <ul className="space-y-2">
          {quote.messages.map((message) => (
            <li key={message.id} className="flex items-start gap-2 text-sm">
              <span className="mt-0.5 shrink-0">{ICONS[message.status]}</span>
              <span className="min-w-0 break-words text-text-secondary">
                <span className="text-text-primary first-letter:uppercase inline-block">{message.description}</span>
                {message.sent_at
                  ? ` · ${time(message.sent_at)}`
                  : message.last_error && message.last_error !== quote.note ? ` · ${message.last_error}` : ''}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
