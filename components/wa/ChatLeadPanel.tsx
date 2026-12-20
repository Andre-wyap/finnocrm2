'use client'

import Link from 'next/link'
import { useCallback, useEffect, useState } from 'react'
import { ExternalLink } from 'lucide-react'
import { apiFetch } from '@/lib/api/client'
import { insuranceAge } from '@/lib/age'
import { STATUS_LABELS } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Select } from '@/components/ui/select'
import type { Lead, LeadStatus, WaChat } from '@/types'

type FoundLead = { id: string; full_name: string; mobile: string; agent_name: string | null }

function LinkLead({ chat, onChange }: { chat: WaChat; onChange: () => void }) {
  const [query, setQuery] = useState('')
  const [found, setFound] = useState<FoundLead[] | null>(null)
  const [error, setError] = useState('')

  useEffect(() => {
    const term = query.trim()
    if (term.length < 2) return
    let current = true
    const timer = setTimeout(async () => {
      const res = await apiFetch(`/api/leads?limit=8&q=${encodeURIComponent(term)}`).catch(() => null)
      if (!current) return
      if (res?.ok) {
        setError('')
        setFound((await res.json()).leads)
      } else setError('Search failed. Please try again.')
    }, 300)
    return () => { current = false; clearTimeout(timer) }
  }, [query])

  async function link(leadId: string) {
    setError('')
    const res = await apiFetch(`/api/wa/chats/${chat.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ lead_id: leadId }),
    }).catch(() => null)
    if (res?.ok) return onChange()
    const data = await res?.json().catch(() => null)
    setError(data?.error ?? 'Couldn’t link this chat. Please try again.')
  }

  const results = query.trim().length >= 2 ? found : null
  return (
    <div className="space-y-3">
      <div>
        <h3 className="text-sm font-semibold text-text-primary">Not Linked to a Lead</h3>
        <p className="mt-1 text-sm text-text-secondary">Find the lead to show their details here.</p>
      </div>
      <Input
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        aria-label="Search leads"
        placeholder="Name, mobile or email"
      />
      {error && <p role="alert" className="text-sm text-red-500">{error}</p>}
      {results?.length === 0 && <p className="text-sm text-text-secondary">No leads found.</p>}
      <ul className="space-y-1.5">
        {results?.map((lead) => (
          <li key={lead.id}>
            <button
              onClick={() => link(lead.id)}
              className="w-full rounded-button border border-border px-3 py-2 text-left transition-colors hover:border-finno-500"
            >
              <span className="block text-sm font-medium text-text-primary">{lead.full_name}</span>
              <span className="block text-xs text-text-secondary">
                {lead.mobile} · {lead.agent_name ?? 'Unassigned'}
              </span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  )
}

function LeadDetails({ leadId, onChange }: { leadId: string; onChange: () => void }) {
  const [lead, setLead] = useState<Lead | null>(null)
  const [remark, setRemark] = useState('')
  const [saving, setSaving] = useState(false)
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')

  const load = useCallback(async () => {
    const res = await apiFetch(`/api/leads/${leadId}`).catch(() => null)
    if (res?.ok) setLead(await res.json())
    else setError('Couldn’t load this lead.')
  }, [leadId])
  useEffect(() => {
     
    load()
  }, [load])

  async function save(path: string, method: string, body: object, done: string): Promise<boolean> {
    setSaving(true)
    setError('')
    setNotice('')
    const res = await apiFetch(path, { method, body: JSON.stringify(body) }).catch(() => null)
    setSaving(false)
    if (!res?.ok) {
      setError('Not saved. Please try again.')
      return false
    }
    setNotice(done)
    return true
  }

  if (!lead) return <p className="text-sm text-text-secondary">{error || 'Loading…'}</p>

  const age = insuranceAge(lead.date_of_birth)
  const details: [string, string][] = [
    ['Mobile', lead.mobile],
    ['Date of Birth', lead.date_of_birth ? `${lead.date_of_birth.slice(0, 10)}${age !== null ? ` (age ${age})` : ''}` : '—'],
    ['Gender', lead.gender === 'male' ? 'Male' : lead.gender === 'female' ? 'Female' : '—'],
    ['Smoking', lead.smoking_status === 'smoker' ? 'Smoker' : lead.smoking_status === 'non_smoker' ? 'Non-smoker' : '—'],
    ['Source', lead.source],
  ]
  return (
    <div className="space-y-4">
      <Link
        href={`/leads/${lead.id}`}
        className="flex items-center gap-1.5 text-base font-bold text-finno-500 hover:underline"
      >
        {lead.full_name} <ExternalLink size={14} aria-hidden />
      </Link>
      <dl className="space-y-2 text-sm">
        {details.map(([label, value]) => (
          <div key={label}>
            <dt className="text-xs text-text-secondary">{label}</dt>
            <dd className="break-words text-text-primary">{value}</dd>
          </div>
        ))}
      </dl>
      <Select
        label="Status"
        value={lead.status}
        disabled={saving}
        onChange={async (event) => {
          const status = event.target.value as LeadStatus
          if (await save(`/api/leads/${lead.id}`, 'PATCH', { status }, 'Status saved.')) {
            setLead({ ...lead, status })
            onChange()
          }
        }}
      >
        {(Object.keys(STATUS_LABELS) as LeadStatus[]).map((status) => (
          <option key={status} value={status}>{STATUS_LABELS[status]}</option>
        ))}
      </Select>
      <div className="space-y-2">
        <textarea
          value={remark}
          onChange={(event) => setRemark(event.target.value)}
          rows={2}
          aria-label="Remark"
          placeholder="Add a remark…"
          className="w-full rounded-button border border-border bg-surface-base px-3 py-2.5 text-sm text-text-primary placeholder:text-text-secondary focus:border-finno-500 focus:outline-none focus:ring-3 focus:ring-finno-500/15"
        />
        <Button
          size="sm"
          variant="outline"
          disabled={!remark.trim() || saving}
          onClick={async () => {
            if (await save(`/api/leads/${lead.id}/activities`, 'POST', { content: remark }, 'Remark added.')) setRemark('')
          }}
        >
          Add Remark
        </Button>
      </div>
      {error && <p role="alert" className="text-sm text-red-500">{error}</p>}
      {notice && <p role="status" className="text-sm text-teal-700">{notice}</p>}
    </div>
  )
}

function Unlink({ chat, onChange }: { chat: WaChat; onChange: () => void }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  async function unlink() {
    setBusy(true)
    setError('')
    const res = await apiFetch(`/api/wa/chats/${chat.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ lead_id: null }),
    }).catch(() => null)
    setBusy(false)
    if (res?.ok) onChange()
    else setError('Not unlinked. Please try again.')
  }

  return (
    <div className="border-t border-border pt-4 text-xs text-text-secondary">
      {chat.matched_by === 'claude' ? 'Linked by Claude. ' : ''}Wrong lead?{' '}
      <button type="button" disabled={busy} onClick={unlink} className="font-medium text-finno-500 hover:underline">
        Unlink
      </button>
      {error && <p role="alert" className="mt-1 text-red-500">{error}</p>}
    </div>
  )
}

export function ChatLeadPanel({ chat, canLink, onChange }: { chat: WaChat; canLink: boolean; onChange: () => void }) {
  if (chat.lead_id) {
    return (
      <div className="space-y-5">
        {chat.lead_name
          ? <LeadDetails key={chat.lead_id} leadId={chat.lead_id} onChange={onChange} />
          : <p className="text-sm text-text-secondary">This chat’s lead is now assigned to someone else.</p>}
        {canLink && <Unlink chat={chat} onChange={onChange} />}
      </div>
    )
  }
  if (!canLink) return <p className="text-sm text-text-secondary">This chat isn’t linked to a lead.</p>
  return <LinkLead chat={chat} onChange={onChange} />
}
