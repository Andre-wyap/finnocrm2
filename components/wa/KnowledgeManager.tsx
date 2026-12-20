'use client'

import { useCallback, useEffect, useState } from 'react'
import { AlertTriangle, Pencil, Plus, Trash2 } from 'lucide-react'
import { apiFetch } from '@/lib/api/client'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Dialog } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { cn } from '@/lib/utils'
import type { WaReply } from '@/types'

const VIEWS = { draft: 'To Review', approved: 'Approved' } as const
type SmartReplies = { on: boolean; cap: number; calls: number; cost: number; problem: string | null }
const EMPTY = { topic: '', summary: '', body: '', keywords: '' }
const FIELD = 'w-full resize-y rounded-button border border-border bg-surface-base px-3 py-2.5 text-sm text-text-primary focus:border-finno-500 focus:outline-none focus:ring-3 focus:ring-finno-500/15'

async function request(path: string, method: string, body?: object): Promise<string | null> {
  const res = await apiFetch(path, { method, body: body && JSON.stringify(body) }).catch(() => null)
  if (res?.ok) return null
  const data = await res?.json().catch(() => null)
  return data?.error ?? 'Not saved. Please try again.'
}

/** Answers to common client questions. Only approved ones can be used in chats. */
export function KnowledgeManager() {
  const [replies, setReplies] = useState<WaReply[] | null>(null)
  const [smart, setSmart] = useState<SmartReplies | null>(null)
  const [view, setView] = useState<keyof typeof VIEWS>('draft')
  const [query, setQuery] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState('')
  const [editing, setEditing] = useState<WaReply | 'new' | null>(null)
  const [form, setForm] = useState(EMPTY)
  const [formError, setFormError] = useState('')
  const [deleting, setDeleting] = useState<WaReply | null>(null)

  const load = useCallback(async () => {
    const res = await apiFetch('/api/admin/wa/replies').catch(() => null)
    if (res?.ok) setReplies(await res.json())
    else setError('Couldn’t load the answers. Please refresh the page.')
  }, [])
  useEffect(() => {
     
    load()
    apiFetch('/api/admin/wa/smart-replies')
      .then(async (res) => { if (res.ok) setSmart(await res.json()) })
      .catch(() => {})
  }, [load])

  async function setStatus(reply: WaReply, status: WaReply['status']) {
    setBusy(reply.id)
    const problem = await request(`/api/admin/wa/replies/${reply.id}`, 'PATCH', { status })
    setError(problem ?? '')
    if (!problem) await load()
    setBusy('')
  }

  function open(reply: WaReply | 'new') {
    setEditing(reply)
    setFormError('')
    setForm(reply === 'new' ? EMPTY : { ...reply, keywords: reply.keywords.join(', ') })
  }

  async function save(approve: boolean) {
    const isNew = editing === 'new'
    setBusy('form')
    const problem = await request(
      isNew ? '/api/admin/wa/replies' : `/api/admin/wa/replies/${(editing as WaReply).id}`,
      isNew ? 'POST' : 'PATCH',
      {
        topic: form.topic, summary: form.summary, body: form.body, keywords: form.keywords.split(','),
        ...(approve && { status: 'approved' }),
      }
    )
    setBusy('')
    setFormError(problem ?? '')
    if (problem) return
    setEditing(null)
    if (isNew) setView('draft')
    await load()
  }

  async function remove() {
    setBusy('delete')
    const problem = await request(`/api/admin/wa/replies/${deleting!.id}`, 'DELETE')
    setBusy('')
    setFormError(problem ?? '')
    if (problem) return
    setDeleting(null)
    await load()
  }

  const term = query.trim().toLowerCase()
  const shown = replies?.filter((reply) =>
    reply.status === view &&
    [reply.topic, reply.summary, reply.body, ...reply.keywords].some((text) => text.toLowerCase().includes(term))
  )
  const count = (status: WaReply['status']) => replies?.filter((reply) => reply.status === status).length ?? 0

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <div className="flex gap-1 rounded-button bg-surface-subtle p-1" role="group" aria-label="Show answers">
          {(Object.keys(VIEWS) as (keyof typeof VIEWS)[]).map((key) => (
            <button
              key={key}
              type="button"
              aria-pressed={view === key}
              onClick={() => setView(key)}
              className={cn(
                'rounded-button px-3 py-1.5 text-sm font-medium transition-colors',
                view === key ? 'bg-surface-base text-finno-500 shadow-sm' : 'text-text-secondary hover:text-text-primary'
              )}
            >
              {VIEWS[key]} ({count(key)})
            </button>
          ))}
        </div>
        <div className="min-w-48 flex-1 sm:max-w-xs">
          <Input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            aria-label="Search answers"
            placeholder="Search answers"
          />
        </div>
        <Button size="sm" className="ml-auto" onClick={() => open('new')}>
          <Plus size={15} /> New Answer
        </Button>
      </div>
      <p className="text-sm text-text-secondary">
        Only approved answers can be used in chats. Keep premiums out: they come from the Auto Quote price sheet.
      </p>
      {smart && (
        <p className="text-sm text-text-secondary">
          <span className="font-semibold text-text-primary">
            Suggested replies: {!smart.on ? 'Off' : smart.cost >= smart.cap ? 'Paused' : 'On'}.
          </span>{' '}
          {!smart.on
            ? 'Add OPENAI_API_KEY in Hostinger to turn them on.'
            : `US$${smart.cost.toFixed(2)} of US$${smart.cap} used this month, ${smart.calls} messages read.`}
          {smart.on && smart.problem && <span className="text-red-500"> Last try failed: {smart.problem}.</span>}
        </p>
      )}
      {error && <p role="alert" className="text-sm text-red-500">{error}</p>}

      {!shown ? (
        !error && <Card className="py-12 text-center text-sm text-text-secondary">Loading…</Card>
      ) : shown.length === 0 ? (
        <Card className="py-12 text-center text-sm text-text-secondary">
          {term ? 'No answers match your search.' : view === 'draft' ? 'Nothing left to review.' : 'No approved answers yet.'}
        </Card>
      ) : (
        <div className="grid items-start gap-4 lg:grid-cols-2">
          {shown.map((reply) => (
            <Card key={reply.id} className="space-y-3 p-5">
              <div>
                <h2 className="font-semibold text-text-primary">{reply.topic}</h2>
                <p className="mt-0.5 text-sm text-text-secondary">{reply.summary}</p>
              </div>
              <p className="whitespace-pre-wrap break-words rounded-card rounded-br-[4px] bg-teal-100 px-3.5 py-2.5 text-sm text-text-primary">
                {reply.body}
              </p>
              {reply.status === 'draft' && reply.review_note && (
                <p className="flex gap-2 rounded-button bg-amber-50 px-3 py-2 text-sm text-amber-900">
                  <AlertTriangle size={15} className="mt-0.5 shrink-0" aria-hidden />
                  <span><span className="font-semibold">Check first:</span> {reply.review_note}</span>
                </p>
              )}
              <div className="flex items-center gap-2">
                {reply.status === 'draft' ? (
                  <Button size="sm" loading={busy === reply.id} disabled={busy !== ''} onClick={() => setStatus(reply, 'approved')}>
                    Approve
                  </Button>
                ) : (
                  <Button size="sm" variant="outline" loading={busy === reply.id} disabled={busy !== ''} onClick={() => setStatus(reply, 'draft')}>
                    Move to Review
                  </Button>
                )}
                <Button size="sm" variant="ghost" onClick={() => open(reply)}>
                  <Pencil size={14} /> Edit
                </Button>
                <button
                  type="button"
                  onClick={() => { setDeleting(reply); setFormError('') }}
                  className="ml-auto p-2 text-text-secondary hover:text-red-500"
                  aria-label={`Delete ${reply.topic}`}
                >
                  <Trash2 size={15} />
                </button>
              </div>
            </Card>
          ))}
        </div>
      )}

      <Dialog
        open={editing !== null}
        onClose={() => busy !== 'form' && setEditing(null)}
        title={editing === 'new' ? 'New Answer' : 'Edit Answer'}
      >
        <form onSubmit={(event) => { event.preventDefault(); save(false) }} className="space-y-4">
          <Input
            label="Question"
            value={form.topic}
            maxLength={100}
            required
            onChange={(event) => setForm({ ...form, topic: event.target.value })}
            placeholder="e.g. What Is a Deductible?"
          />
          <Input
            label="When to Use It"
            value={form.summary}
            maxLength={300}
            required
            onChange={(event) => setForm({ ...form, summary: event.target.value })}
            placeholder="e.g. Client asks what a deductible means"
          />
          <div>
            <label htmlFor="answer-body" className="mb-1.5 block text-sm font-medium text-text-primary">Answer</label>
            <textarea
              id="answer-body"
              value={form.body}
              rows={9}
              maxLength={4000}
              required
              onChange={(event) => setForm({ ...form, body: event.target.value })}
              className={FIELD}
            />
            <p className="mt-1 text-xs text-text-secondary">You can use {'{{first_name}}'} and {'{{agent_name}}'}.</p>
          </div>
          <Input
            label="Keywords"
            value={form.keywords}
            onChange={(event) => setForm({ ...form, keywords: event.target.value })}
            placeholder="Separated by commas, e.g. deductible, excess"
          />
          {formError && <p role="alert" className="text-sm text-red-500">{formError}</p>}
          <div className="flex flex-wrap justify-end gap-2 pt-2">
            <Button type="button" variant="ghost" disabled={busy === 'form'} onClick={() => setEditing(null)}>Cancel</Button>
            {editing !== 'new' && editing?.status === 'draft' ? (
              <>
                <Button type="submit" variant="outline" disabled={busy === 'form'}>Save Draft</Button>
                <Button
                  type="button"
                  loading={busy === 'form'}
                  onClick={(event) => { if (event.currentTarget.form!.reportValidity()) save(true) }}
                >
                  Save and Approve
                </Button>
              </>
            ) : (
              <Button type="submit" loading={busy === 'form'}>{editing === 'new' ? 'Save Draft' : 'Save'}</Button>
            )}
          </div>
        </form>
      </Dialog>

      <Dialog open={deleting !== null} onClose={() => busy !== 'delete' && setDeleting(null)} title="Delete Answer">
        <p className="text-sm text-text-secondary">
          Delete <span className="font-semibold text-text-primary">{deleting?.topic}</span>? This cannot be undone.
        </p>
        {formError && <p role="alert" className="mt-3 text-sm text-red-500">{formError}</p>}
        <div className="mt-5 flex justify-end gap-2">
          <Button variant="ghost" disabled={busy === 'delete'} onClick={() => setDeleting(null)}>Cancel</Button>
          <Button loading={busy === 'delete'} onClick={remove} className="border-red-500 bg-red-500 text-white hover:bg-red-600">
            Delete
          </Button>
        </div>
      </Dialog>
    </div>
  )
}
