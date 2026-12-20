'use client'

import { use, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import { useAuth } from '@/lib/auth/context'
import { apiFetch } from '@/lib/api/client'
import { getLeadNav } from '@/lib/lead-nav'
import { insuranceAge } from '@/lib/age'
import { whatsappChatUrl } from '@/lib/wa/phone'
import { renderWhatsAppTemplate } from '@/lib/wa/render'
import { AutoQuoteStatus } from '@/components/wa/AutoQuoteStatus'
import { LeadChats } from '@/components/wa/LeadChats'
import { flowDurationLabel } from '@/lib/wa/schedule'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Select } from '@/components/ui/select'
import { STATUS_LABELS, StatusBadge } from '@/components/ui/badge'
import {
  AlertTriangle, ArrowLeft, MessageCircle, MessageSquare, Phone,
  ArrowRight, Edit2, UserCheck, Send, Archive, ArchiveRestore,
  ChevronLeft, ChevronRight, Star, Clock3, Workflow, XCircle,
} from 'lucide-react'
import type { LeadStatus, ActivityType, WaFlow, WaFlowRun, WaTemplate } from '@/types'

// ── Types ────────────────────────────────────────────────────────────────────

type LeadDetail = {
  id: string
  full_name: string
  date_of_birth: string | null
  gender: string | null
  smoking_status: string | null
  mobile: string
  email: string | null
  state: string | null
  source: string
  product_interest: string[]
  status: LeadStatus
  assigned_agent_id: string | null
  assigned_by: string | null
  assigned_at: string | null
  case_size: number | null
  possible_duplicate: boolean
  not_on_whatsapp: boolean
  highlighted_activity_id: string | null
  created_at: string
  updated_at: string
  agent_name: string | null
  assigned_by_name: string | null
}

type ActivityRow = {
  id: string
  type: ActivityType
  content: string | null
  field_name: string | null
  old_value: string | null
  new_value: string | null
  created_at: string
  actor_name: string | null
}

type AssignableUser = {
  id: string
  full_name: string
  role: string
  team_id: string | null
  team_name: string | null
}

type FormDraft = {
  full_name: string
  date_of_birth: string
  gender: string
  smoking_status: string
  mobile: string
  email: string
  state: string
  product_interest: string[]
  case_size: string
  status: LeadStatus
}

// ── Constants ─────────────────────────────────────────────────────────────────

const PRODUCTS = [
  { value: 'medical', label: 'Medical' },
  { value: 'critical_illness', label: 'Critical Illness' },
  { value: 'life', label: 'Life' },
  { value: 'personal_accident', label: 'Personal Accident' },
]

const FIELD_LABELS: Record<string, string> = {
  full_name: 'Full Name',
  date_of_birth: 'Date of Birth',
  gender: 'Gender',
  smoking_status: 'Smoking Status',
  mobile: 'Mobile',
  email: 'Email',
  state: 'State',
  case_size: 'Case Size',
  status: 'Status',
  product_interest: 'Product Interest',
}

const QUICK_REMARKS = [
  'No pick up',
  'Already whatsapp',
  'Appointment set',
  'Not health',
  'General remark',
]

// ── Helpers ───────────────────────────────────────────────────────────────────

function formatActivityTime(ts: string): string {
  const date = new Date(ts)
  const datePart = date.toLocaleDateString('en-MY', {
    timeZone: 'Asia/Kuala_Lumpur',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  })
  const timePart = date.toLocaleTimeString('en-MY', {
    timeZone: 'Asia/Kuala_Lumpur',
    hour: '2-digit',
    minute: '2-digit',
  })
  return `${datePart}, ${timePart}`
}

function formatCreatedAt(ts: string): string {
  return new Date(ts).toLocaleDateString('en-MY', {
    timeZone: 'Asia/Kuala_Lumpur',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  })
}

function formatNextSend(ts: string): string {
  return new Date(ts).toLocaleString('en-MY', {
    timeZone: 'Asia/Kuala_Lumpur',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  })
}

function leadToDraft(lead: LeadDetail): FormDraft {
  return {
    full_name: lead.full_name,
    date_of_birth: lead.date_of_birth ?? '',
    gender: lead.gender ?? '',
    smoking_status: lead.smoking_status ?? '',
    mobile: lead.mobile,
    email: lead.email ?? '',
    state: lead.state ?? '',
    product_interest: lead.product_interest ?? ['medical'],
    case_size: lead.case_size !== null ? String(lead.case_size) : '',
    status: lead.status,
  }
}

// ── Activity icon ─────────────────────────────────────────────────────────────

function ActivityIcon({ type }: { type: ActivityType }) {
  const icon: Record<ActivityType, React.ReactNode> = {
    remark:        <MessageSquare size={14} />,
    call:          <Phone size={14} />,
    status_change: <ArrowRight size={14} />,
    field_change:  <Edit2 size={14} />,
    assignment:    <UserCheck size={14} />,
    archive:       <Archive size={14} />,
    restore:       <ArchiveRestore size={14} />,
    wa_message:    <MessageCircle size={14} />,
  }
  const bg: Record<ActivityType, string> = {
    remark:        'bg-blue-100 text-blue-600',
    call:          'bg-teal-100 text-teal-600',
    status_change: 'bg-violet-100 text-violet-600',
    field_change:  'bg-gray-100 text-gray-500',
    assignment:    'bg-finno-500/10 text-finno-500',
    archive:       'bg-amber-100 text-amber-600',
    restore:       'bg-green-100 text-green-600',
    wa_message:    'bg-teal-100 text-teal-600',
  }
  return (
    <span className={`flex items-center justify-center w-7 h-7 rounded-full shrink-0 ${bg[type]}`}>
      {icon[type]}
    </span>
  )
}

function ActivityContent({ activity }: { activity: ActivityRow }) {
  if (activity.type === 'field_change') {
    const label = FIELD_LABELS[activity.field_name ?? ''] ?? activity.field_name ?? 'Field'
    return (
      <p className="text-sm text-text-secondary">
        <span className="font-medium text-text-primary">{label}</span>
        {': '}
        <span className="line-through opacity-60">{activity.old_value || '—'}</span>
        {' → '}
        <span>{activity.new_value || '—'}</span>
      </p>
    )
  }
  if (activity.type === 'status_change') {
    return (
      <p className="text-sm text-text-secondary">
        Status changed from{' '}
        <span className="font-medium">{activity.old_value}</span>
        {' → '}
        <span className="font-medium">{activity.new_value}</span>
      </p>
    )
  }
  return (
    <p className="whitespace-pre-line text-sm text-text-secondary">
      {activity.content || '—'}
    </p>
  )
}

// ── Page ──────────────────────────────────────────────────────────────────────

export default function LeadDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params)
  const router = useRouter()
  const { profile } = useAuth()

  const [lead, setLead] = useState<LeadDetail | null>(null)
  const [activities, setActivities] = useState<ActivityRow[]>([])
  const [loading, setLoading] = useState(true)
  const [notFound, setNotFound] = useState(false)
  const [draft, setDraft] = useState<FormDraft | null>(null)
  const [dirty, setDirty] = useState(false)
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState('')
  const [quickRemark, setQuickRemark] = useState('')
  const [remarkText, setRemarkText] = useState('')
  const [remarkSubmitting, setRemarkSubmitting] = useState(false)
  const [agents, setAgents] = useState<AssignableUser[]>([])
  const [selectedAgentId, setSelectedAgentId] = useState('')
  const [assigning, setAssigning] = useState(false)
  const [assignError, setAssignError] = useState('')
  const [lostConfirm, setLostConfirm] = useState(false)
  const [markingLost, setMarkingLost] = useState(false)
  const [dismissingDuplicate, setDismissingDuplicate] = useState(false)
  const [navigating, setNavigating] = useState(false)
  const [highlighting, setHighlighting] = useState(false)
  const [waTemplates, setWaTemplates] = useState<WaTemplate[]>([])
  const [selectedWaTemplateId, setSelectedWaTemplateId] = useState('')
  const [waTemplatesLoading, setWaTemplatesLoading] = useState(false)
  const [waSending, setWaSending] = useState(false)
  const [waMessage, setWaMessage] = useState('')
  const [waError, setWaError] = useState('')
  const [waFlows, setWaFlows] = useState<WaFlow[]>([])
  const [selectedWaFlowId, setSelectedWaFlowId] = useState('')
  const [activeWaRun, setActiveWaRun] = useState<WaFlowRun | null>(null)
  const [waRunLoading, setWaRunLoading] = useState(false)
  const [waRunStarting, setWaRunStarting] = useState(false)
  const [waRunCancelling, setWaRunCancelling] = useState(false)
  const [waRunError, setWaRunError] = useState('')
  const remarkRef = useRef<HTMLTextAreaElement>(null)

  const isAdminOrSubadmin = profile?.role === 'admin' || profile?.role === 'subadmin'

  // Previous / next navigation walks the ordered lead list the user came from,
  // and Back returns to that list — both stashed in sessionStorage on row click.
  // Empty when the card was opened directly (prev/next disabled; Back falls back
  // to browser history).
  const nav = useMemo(() => getLeadNav(), [])
  const navIds = nav.ids
  const navIndex = navIds.indexOf(id)
  const prevId = navIndex > 0 ? navIds[navIndex - 1] : null
  const nextId = navIndex >= 0 && navIndex < navIds.length - 1 ? navIds[navIndex + 1] : null

  const loadActivities = useCallback(async () => {
    const res = await apiFetch(`/api/leads/${id}/activities`)
    if (res.ok) setActivities(await res.json())
  }, [id])

  const loadLead = useCallback(async () => {
    const res = await apiFetch(`/api/leads/${id}`)
    if (res.status === 404) { setNotFound(true); setLoading(false); return }
    if (!res.ok) { setLoading(false); return }
    const data: LeadDetail = await res.json()
    setLead(data)
    setDraft(leadToDraft(data))
    setLoading(false)
  }, [id])

  const loadActiveWaRun = useCallback(async () => {
    const res = await apiFetch(`/api/wa/runs?lead_id=${id}`)
    if (res.ok) setActiveWaRun(await res.json())
  }, [id])

  useEffect(() => {
    loadLead()
    loadActivities()
  }, [loadLead, loadActivities])

  // Reset the transient edit/remark state whenever we move to a different lead
  // (prev/next navigation reuses this same page component without remounting).
  useEffect(() => {
    setDirty(false)
    setSaveError('')
    setQuickRemark('')
    setRemarkText('')
    setSelectedAgentId('')
    setLostConfirm(false)
    setSelectedWaTemplateId('')
    setSelectedWaFlowId('')
    setActiveWaRun(null)
    setWaMessage('')
    setWaError('')
    setWaRunError('')
  }, [id])

  useEffect(() => {
    if (!isAdminOrSubadmin) return
    apiFetch('/api/agents')
      .then((r) => r.json())
      .then(setAgents)
      .catch(() => {})
  }, [isAdminOrSubadmin])

  useEffect(() => {
    if (!profile?.wa_enabled) return
    setWaTemplatesLoading(true)
    setWaRunLoading(true)
    Promise.all([
      apiFetch('/api/wa/templates').then(async (res) => {
        if (res.ok) setWaTemplates(await res.json())
      }),
      apiFetch('/api/wa/flows').then(async (res) => {
        if (res.ok) setWaFlows(await res.json())
      }),
      loadActiveWaRun(),
    ]).finally(() => {
      setWaTemplatesLoading(false)
      setWaRunLoading(false)
    })
  }, [profile?.wa_enabled, loadActiveWaRun])

  useEffect(() => {
    if (!activeWaRun?.id || activeWaRun.status !== 'running') return
    const timer = window.setInterval(loadActiveWaRun, 30_000)
    return () => window.clearInterval(timer)
  }, [activeWaRun?.id, activeWaRun?.status, loadActiveWaRun])

  function setField<K extends keyof FormDraft>(key: K, value: FormDraft[K]) {
    setDraft((d) => d ? { ...d, [key]: value } : d)
    setDirty(true)
  }

  function toggleProduct(product: string) {
    setDraft((d) => {
      if (!d) return d
      const has = d.product_interest.includes(product)
      const next = has
        ? d.product_interest.filter((p) => p !== product)
        : [...d.product_interest, product]
      return { ...d, product_interest: next.length > 0 ? next : d.product_interest }
    })
    setDirty(true)
  }

  function handleDiscard() {
    if (lead) { setDraft(leadToDraft(lead)); setDirty(false); setSaveError('') }
  }

  // Persist the customer-info + status draft. Returns true on success; sets
  // saveError and returns false on a validation or request failure. Does not
  // reload — callers decide whether to refetch or navigate away.
  async function persistDraft(): Promise<boolean> {
    if (!draft) return true
    if (!draft.full_name.trim()) { setSaveError('Full name is required'); return false }
    if (!draft.mobile.trim()) { setSaveError('Mobile is required'); return false }
    const body: Record<string, unknown> = {
      full_name: draft.full_name,
      date_of_birth: draft.date_of_birth || null,
      gender: draft.gender || null,
      smoking_status: draft.smoking_status || null,
      mobile: draft.mobile,
      email: draft.email || null,
      state: draft.state || null,
      case_size: draft.case_size ? parseFloat(draft.case_size) : null,
      status: draft.status,
      product_interest: draft.product_interest,
    }
    const res = await apiFetch(`/api/leads/${id}`, { method: 'PATCH', body: JSON.stringify(body) })
    if (!res.ok) {
      const data = await res.json()
      setSaveError(data.error ?? 'Failed to save')
      return false
    }
    return true
  }

  // Post the pending remark (quick + free text), if any. No-op when empty.
  async function persistRemark(): Promise<void> {
    const remarkContent = [quickRemark.trim(), remarkText.trim()].filter(Boolean).join(': ')
    if (!remarkContent) return
    await apiFetch(`/api/leads/${id}/activities`, {
      method: 'POST',
      body: JSON.stringify({ content: remarkContent }),
    })
  }

  async function handleSave() {
    setSaving(true)
    setSaveError('')
    try {
      if (!(await persistDraft())) return
      setDirty(false)
      await loadLead()
      await loadActivities()
    } finally {
      setSaving(false)
    }
  }

  async function handleAddRemark() {
    setRemarkSubmitting(true)
    try {
      await persistRemark()
      setQuickRemark('')
      setRemarkText('')
      await loadActivities()
      remarkRef.current?.focus()
    } finally {
      setRemarkSubmitting(false)
    }
  }

  // Save any pending field/status edits and remark in one shot, used by the
  // Back / Previous / Next actions so nothing is silently lost on leaving.
  async function saveAll(): Promise<boolean> {
    if (dirty) {
      if (!(await persistDraft())) return false
      setDirty(false)
    }
    await persistRemark()
    return true
  }

  async function handleSaveAndGo(targetId: string | null) {
    if (!targetId || navigating) return
    setNavigating(true)
    setSaveError('')
    try {
      if (await saveAll()) router.push(`/leads/${targetId}`)
    } finally {
      setNavigating(false)
    }
  }

  // Back to the list the card was opened from (its own tab is restored by the
  // Leads page). Falls back to browser history if opened directly.
  function goToList() {
    if (nav.returnTo) router.push(nav.returnTo)
    else router.back()
  }

  function handleBack() {
    if (navigating) return
    goToList()
  }

  async function handleSaveAndBack() {
    if (navigating) return
    setNavigating(true)
    setSaveError('')
    try {
      if (await saveAll()) goToList()
    } finally {
      setNavigating(false)
    }
  }

  // Star a remark so its text shows on the Leads list; star it again to clear.
  async function handleToggleHighlight(activityId: string) {
    if (highlighting) return
    setHighlighting(true)
    try {
      const next = lead?.highlighted_activity_id === activityId ? null : activityId
      const res = await apiFetch(`/api/leads/${id}`, {
        method: 'PATCH',
        body: JSON.stringify({ highlighted_activity_id: next }),
      })
      if (res.ok) await loadLead()
    } finally {
      setHighlighting(false)
    }
  }

  async function handleAssign() {
    if (!selectedAgentId) return
    setAssigning(true)
    setAssignError('')
    try {
      const res = await apiFetch(`/api/leads/${id}/assign`, {
        method: 'POST',
        body: JSON.stringify({ agent_id: selectedAgentId }),
      })
      if (!res.ok) {
        const data = await res.json()
        setAssignError(data.error ?? 'Assignment failed')
        return
      }
      setSelectedAgentId('')
      await loadLead()
      await loadActivities()
    } finally {
      setAssigning(false)
    }
  }

  async function handleMarkAsLost() {
    setMarkingLost(true)
    try {
      const res = await apiFetch(`/api/leads/${id}`, {
        method: 'PATCH',
        body: JSON.stringify({ status: 'lost' }),
      })
      if (res.ok) {
        setLostConfirm(false)
        setDirty(false)
        await loadLead()
        await loadActivities()
      }
    } finally {
      setMarkingLost(false)
    }
  }

  async function handleDismissDuplicate() {
    setDismissingDuplicate(true)
    try {
      const res = await apiFetch(`/api/leads/${id}`, {
        method: 'PATCH',
        body: JSON.stringify({ possible_duplicate: false }),
      })
      if (res.ok) await loadLead()
    } finally {
      setDismissingDuplicate(false)
    }
  }

  async function handleSendWhatsAppTemplate() {
    if (!selectedWaTemplateId) return
    setWaSending(true)
    setWaMessage('')
    setWaError('')
    try {
      const res = await apiFetch('/api/wa/send', {
        method: 'POST',
        body: JSON.stringify({ lead_id: id, template_id: selectedWaTemplateId }),
      })
      const data = await res.json()
      if (!res.ok) {
        setWaError(data.error ?? 'Could not queue WhatsApp message')
        return
      }
      setWaMessage(
        'Message queued. It normally sends within one minute, subject to quiet hours and the daily cap.'
      )
    } finally {
      setWaSending(false)
    }
  }

  async function handleStartWhatsAppFlow() {
    if (!selectedWaFlowId) return
    setWaRunStarting(true)
    setWaRunError('')
    try {
      const res = await apiFetch('/api/wa/runs', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ flow_id: selectedWaFlowId, lead_ids: [id] }),
      })
      const data = await res.json()
      if (!res.ok) {
        setWaRunError(data.skipped?.[0]?.reason ?? data.error ?? 'Could not start flow')
        return
      }
      setSelectedWaFlowId('')
      await loadActiveWaRun()
    } finally {
      setWaRunStarting(false)
    }
  }

  async function handleCancelWhatsAppFlow() {
    if (!activeWaRun) return
    setWaRunCancelling(true)
    setWaRunError('')
    try {
      const res = await apiFetch(`/api/wa/runs/${activeWaRun.id}/cancel`, { method: 'POST' })
      const data = await res.json()
      if (!res.ok) {
        setWaRunError(data.error ?? 'Could not cancel flow')
        return
      }
      await loadActiveWaRun()
    } finally {
      setWaRunCancelling(false)
    }
  }

  // ── Render ──────────────────────────────────────────────────────────────────

  if (loading) {
    return (
      <div className="py-24 text-center text-text-secondary text-sm">Loading…</div>
    )
  }
  if (notFound || !lead || !draft) {
    return (
      <div className="py-24 text-center text-text-secondary text-sm">
        Lead not found or you do not have access.{' '}
        <button onClick={() => router.push('/')} className="text-finno-500 hover:underline">
          Back to Leads
        </button>
      </div>
    )
  }

  const leadWhatsappUrl = whatsappChatUrl(lead.mobile)
  const dobAge = insuranceAge(draft.date_of_birth)
  const selectedWaTemplate = waTemplates.find((template) => template.id === selectedWaTemplateId)
  const waPreview = selectedWaTemplate
    ? renderWhatsAppTemplate(selectedWaTemplate.body, {
        full_name: lead.full_name,
        agent_name: profile?.full_name,
        state: lead.state,
        product_interest: lead.product_interest,
      }).text
    : ''
  const canSendWhatsApp = profile?.wa_enabled && lead.assigned_agent_id === profile.id
  const selectedWaFlow = waFlows.find((flow) => flow.id === selectedWaFlowId)
  const selectedWaFlowDelay = selectedWaFlow?.steps.reduce(
    (total, step) => total + step.delay_minutes,
    0
  ) ?? 0
  const hasRunningWaFlow = activeWaRun?.status === 'running'

  return (
    <div className="phone-fields">
      {/* Back to the list (top of page). Previous/Next between leads live in the
          status box on the right. */}
      <div className="flex items-center gap-2 mb-4">
        <Button
          variant="ghost"
          size="sm"
          onClick={handleBack}
          disabled={navigating}
          className="flex items-center gap-1.5"
        >
          <ArrowLeft size={16} /> Back
        </Button>
        <Button
          size="sm"
          onClick={handleSaveAndBack}
          loading={navigating}
          className="flex items-center gap-1.5"
        >
          <ArrowLeft size={16} /> Save &amp; Back
        </Button>
      </div>

      {/* Page header */}
      <div className="flex items-start gap-3 mb-6 flex-wrap">
        <div className="flex-1 min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-2xl font-bold text-text-primary">{lead.full_name}</h1>
            <StatusBadge status={lead.status} />
            {lead.possible_duplicate && (
              <span className="flex items-center gap-1.5 text-xs text-amber-600 font-medium">
                <AlertTriangle size={13} /> Possible duplicate
                <button
                  onClick={handleDismissDuplicate}
                  disabled={dismissingDuplicate}
                  className="underline hover:no-underline text-amber-500 hover:text-amber-700 transition-colors disabled:opacity-50"
                >
                  {dismissingDuplicate ? 'Dismissing…' : 'Dismiss'}
                </button>
              </span>
            )}
          </div>
          <p className="text-xs text-text-secondary mt-1">
            Source: <span className="font-medium">{lead.source}</span>
            {' · '}
            Created: {formatCreatedAt(lead.created_at)}
          </p>
        </div>
      </div>

      {/* Phones: the panels stack, which puts the status box far down the page,
          so the same field is repeated here. */}
      <div className="sm:hidden mb-4">
        <Select
          id="status-top"
          label="Status"
          value={draft.status}
          onChange={(e) => setField('status', e.target.value as LeadStatus)}
        >
          {(Object.keys(STATUS_LABELS) as LeadStatus[]).map((s) => (
            <option key={s} value={s}>{STATUS_LABELS[s]}</option>
          ))}
        </Select>
      </div>

      {/* Two-panel layout */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 items-start">

        {/* ── Left: Customer info ─────────────────────────────────────────── */}
        <div className="bg-surface-base rounded-card shadow-[0_1px_3px_rgba(0,0,0,0.07),0_4px_16px_rgba(0,0,0,0.05)] p-4 sm:p-6 space-y-4">
          <h2 className="text-sm font-semibold uppercase tracking-wide text-text-secondary">
            Customer Information
          </h2>

          <Input
            label="Full Name"
            value={draft.full_name}
            onChange={(e) => setField('full_name', e.target.value)}
            required
          />

          <div className="grid grid-cols-2 items-end gap-3">
            <Input
              label={dobAge !== null ? `Date of Birth · Age ${dobAge}` : 'Date of Birth'}
              type="date"
              value={draft.date_of_birth}
              onChange={(e) => setField('date_of_birth', e.target.value)}
            />
            <Select
              label="Gender"
              value={draft.gender}
              onChange={(e) => setField('gender', e.target.value)}
            >
              <option value="">— Select —</option>
              <option value="male">Male</option>
              <option value="female">Female</option>
            </Select>
          </div>

          <Select
            label="Smoking Status"
            value={draft.smoking_status}
            onChange={(e) => setField('smoking_status', e.target.value)}
          >
            <option value="">— Select —</option>
            <option value="non_smoker">Non-Smoker</option>
            <option value="smoker">Smoker</option>
          </Select>

          <Input
            label="Mobile"
            type="tel"
            value={draft.mobile}
            onChange={(e) => setField('mobile', e.target.value)}
            required
          />

          {lead.not_on_whatsapp && (
            <p className="flex items-start gap-2 text-sm text-text-primary">
              <AlertTriangle size={15} className="mt-0.5 shrink-0 text-amber-500" />
              This number isn’t on WhatsApp. Please call instead.
            </p>
          )}

          {leadWhatsappUrl && (
            <a
              href={leadWhatsappUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex h-10 w-full items-center justify-center gap-2 rounded-button bg-teal-500 px-4 text-sm font-semibold text-white transition-all duration-200 ease-out hover:bg-teal-600 hover:shadow-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-500 focus-visible:ring-offset-2"
            >
              <MessageCircle size={16} /> WhatsApp
            </a>
          )}

          <Input
            label="Email"
            type="email"
            value={draft.email}
            onChange={(e) => setField('email', e.target.value)}
          />

          <div className="grid grid-cols-2 gap-3">
            <Input
              label="State"
              value={draft.state}
              onChange={(e) => setField('state', e.target.value)}
              placeholder="e.g. Selangor"
            />
            <div className="flex flex-col gap-1.5">
              <label className="text-sm font-medium text-text-primary">Case Size (RM)</label>
              <div className="relative">
                <span className="absolute left-3 top-1/2 -translate-y-1/2 text-sm text-text-secondary pointer-events-none">
                  RM
                </span>
                <input
                  type="number"
                  min="0"
                  step="0.01"
                  value={draft.case_size}
                  onChange={(e) => setField('case_size', e.target.value)}
                  className="h-11 w-full rounded-button border border-border bg-surface-base pl-10 pr-3 text-sm text-text-primary focus:outline-none focus:border-finno-500 focus:ring-3 focus:ring-finno-500/15"
                  placeholder="0.00"
                />
              </div>
            </div>
          </div>

          {/* Product interest */}
          <div className="flex flex-col gap-2">
            <span className="text-sm font-medium text-text-primary">Product Interest</span>
            <div className="grid grid-cols-2 gap-2">
              {PRODUCTS.map((p) => {
                const checked = draft.product_interest.includes(p.value)
                return (
                  <label
                    key={p.value}
                    className={`flex items-center gap-2.5 px-3 py-2.5 rounded-button border cursor-pointer transition-colors text-sm select-none ${
                      checked
                        ? 'border-finno-500 bg-finno-500/5 text-finno-500 font-medium'
                        : 'border-border text-text-secondary hover:border-finno-500/50'
                    }`}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => toggleProduct(p.value)}
                      className="accent-finno-500"
                    />
                    {p.label}
                  </label>
                )
              })}
            </div>
          </div>

          {/* Read-only fields */}
          <div className="pt-2 border-t border-border space-y-2">
            <div className="flex justify-between gap-3 text-sm">
              <span className="text-text-secondary">Source</span>
              <span className="text-right min-w-0 [overflow-wrap:anywhere] font-medium text-text-primary">{lead.source}</span>
            </div>
            <div className="flex justify-between text-sm">
              <span className="text-text-secondary">Assigned Agent</span>
              <span className="font-medium text-text-primary">
                {lead.agent_name ?? <span className="italic text-text-secondary">Unassigned</span>}
              </span>
            </div>
            {lead.assigned_at && (
              <div className="flex justify-between text-sm">
                <span className="text-text-secondary">Assigned On</span>
                <span className="text-text-primary">{formatCreatedAt(lead.assigned_at)}</span>
              </div>
            )}
          </div>

          {/* Assign / Reassign section — admin/subadmin */}
          {isAdminOrSubadmin && (
            <div className="pt-3 border-t border-border space-y-2">
              <p className="text-xs font-semibold uppercase tracking-wide text-text-secondary">
                {lead.status === 'unassigned' ? 'Assign Lead' : 'Reassign Lead'}
              </p>
              <div className="flex gap-2">
                <Select
                  value={selectedAgentId}
                  onChange={(e) => setSelectedAgentId(e.target.value)}
                  className="flex-1"
                >
                  <option value="">Select user…</option>
                  {agents.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.full_name}{a.team_name ? ` (${a.team_name})` : ''}
                    </option>
                  ))}
                </Select>
                <Button
                  size="sm"
                  onClick={handleAssign}
                  disabled={!selectedAgentId || selectedAgentId === lead.assigned_agent_id}
                  loading={assigning}
                >
                  {lead.status === 'unassigned' ? 'Assign' : 'Reassign'}
                </Button>
              </div>
              {assignError && <p className="text-xs text-red-500">{assignError}</p>}
            </div>
          )}

          {/* Save / Discard */}
          {/* Stays at the bottom of the screen on phones while there are edits */}
          {(saveError || dirty) && (
            <div className="space-y-4 max-sm:sticky max-sm:bottom-0 max-sm:z-10 max-sm:-mx-4 max-sm:border-t max-sm:border-border max-sm:bg-surface-base max-sm:px-4 max-sm:py-3">
              {saveError && <p className="text-sm text-red-500">{saveError}</p>}
              {dirty && (
                <div className="flex gap-3 sm:pt-2">
                  <Button onClick={handleSave} loading={saving} className="flex-1">
                    Save Changes
                  </Button>
                  <Button variant="ghost" onClick={handleDiscard} disabled={saving}>
                    Discard
                  </Button>
                </div>
              )}
            </div>
          )}

          {/* Mark as Lost */}
          {lead.status !== 'lost' && (
            <div className="pt-3 border-t border-border">
              {lostConfirm ? (
                <div className="flex items-center gap-3 flex-wrap">
                  <p className="text-sm text-text-secondary flex-1">Mark this lead as lost?</p>
                  <Button
                    size="sm"
                    onClick={handleMarkAsLost}
                    loading={markingLost}
                    className="bg-red-500 hover:bg-red-600 text-white border-red-500"
                  >
                    Confirm Lost
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => setLostConfirm(false)}
                    disabled={markingLost}
                  >
                    Cancel
                  </Button>
                </div>
              ) : (
                <button
                  onClick={() => setLostConfirm(true)}
                  className="text-sm text-text-secondary hover:text-red-500 transition-colors"
                >
                  Mark as Lost
                </button>
              )}
            </div>
          )}
        </div>

        {/* ── Right: Activity feed ────────────────────────────────────────── */}
        <div className="bg-surface-base rounded-card shadow-[0_1px_3px_rgba(0,0,0,0.07),0_4px_16px_rgba(0,0,0,0.05)] p-4 sm:p-6 flex flex-col gap-5">
          <h2 className="text-sm font-semibold uppercase tracking-wide text-text-secondary">
            Activity History
          </h2>

          {/* Add remark */}
          <div className="space-y-2">
            <Select
              label="Quick remark"
              value={quickRemark}
              onChange={(e) => setQuickRemark(e.target.value)}
            >
              <option value="">Select quick remark…</option>
              {QUICK_REMARKS.map((remark) => (
                <option key={remark} value={remark}>{remark}</option>
              ))}
            </Select>
            <textarea
              ref={remarkRef}
              value={remarkText}
              onChange={(e) => setRemarkText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) handleAddRemark()
              }}
              placeholder="Add a remark… (⌘ Enter to submit)"
              rows={3}
              className="w-full rounded-button border border-border bg-surface-base px-3 py-2.5 text-sm text-text-primary placeholder:text-text-secondary focus:outline-none focus:border-finno-500 focus:ring-3 focus:ring-finno-500/15 resize-none"
            />
            <Button
              size="sm"
              variant="outline"
              onClick={handleAddRemark}
              disabled={!quickRemark.trim() && !remarkText.trim()}
              loading={remarkSubmitting}
              className="flex items-center gap-1.5"
            >
              <Send size={13} /> Add Remark
            </Button>
          </div>

          {/* Status box — quick pipeline-stage change. Saved together with any
              field edits and pending remark by the Previous / Next actions below
              (and by Save & Back at the top of the page). */}
          <div className="rounded-card border border-border bg-surface-subtle p-4 space-y-3">
            <Select
              label="Status"
              value={draft.status}
              onChange={(e) => setField('status', e.target.value as LeadStatus)}
            >
              <option value="unassigned">Unassigned</option>
              <option value="lead">Lead</option>
              <option value="approach">Approach</option>
              <option value="follow_up">Follow-up</option>
              <option value="potential">Potential</option>
              <option value="closed">Closed</option>
              <option value="issued">Issued</option>
              <option value="lost">Lost</option>
            </Select>

            {/* Previous / Next through the list the user came from — both save first */}
            <div className="grid grid-cols-2 gap-2">
              <Button
                variant="outline"
                size="sm"
                onClick={() => handleSaveAndGo(prevId)}
                disabled={!prevId || navigating}
                className="max-sm:px-2 whitespace-nowrap flex items-center justify-center gap-1"
              >
                <ChevronLeft size={15} /> Previous
              </Button>
              <Button
                size="sm"
                onClick={() => handleSaveAndGo(nextId)}
                disabled={!nextId || navigating}
                loading={navigating}
                className="max-sm:px-2 whitespace-nowrap flex items-center justify-center gap-1"
              >
                Next & Save <ChevronRight size={15} />
              </Button>
            </div>
            {(prevId || nextId) && navIndex >= 0 && (
              <p className="text-xs text-text-secondary text-center">
                {navIndex + 1} of {navIds.length}
              </p>
            )}
          </div>

          <AutoQuoteStatus leadId={id} onChange={loadActivities} />

          {(profile?.role === 'admin' || profile?.wa_inbox_enabled) && <LeadChats leadId={id} />}

          {profile?.wa_enabled && (
            <div className="rounded-card border border-teal-500/25 bg-teal-50/60 p-4 space-y-3">
              <div className="flex items-center gap-2">
                <MessageCircle size={16} className="text-teal-600" />
                <h3 className="text-sm font-semibold text-text-primary">Send WhatsApp Template</h3>
              </div>

              {!canSendWhatsApp ? (
                <p className="text-sm text-text-secondary">
                  Only the lead&apos;s assigned WhatsApp-enabled agent can send a template.
                </p>
              ) : (
                <>
                  <Select
                    label="Template"
                    value={selectedWaTemplateId}
                    onChange={(event) => {
                      setSelectedWaTemplateId(event.target.value)
                      setWaMessage('')
                      setWaError('')
                    }}
                    disabled={waTemplatesLoading}
                  >
                    <option value="">
                      {waTemplatesLoading ? 'Loading templates…' : 'Select template…'}
                    </option>
                    {waTemplates.map((template) => (
                      <option key={template.id} value={template.id}>{template.name}</option>
                    ))}
                  </Select>

                  {selectedWaTemplate && (
                    <div className="rounded-button border border-border bg-white p-3 space-y-2">
                      <p className="text-sm text-text-secondary whitespace-pre-wrap">{waPreview}</p>
                      {selectedWaTemplate.media_file_name && (
                        <p className="text-xs font-medium text-teal-700">
                          Attachment: {selectedWaTemplate.media_file_name}
                        </p>
                      )}
                    </div>
                  )}

                  {waTemplates.length === 0 && !waTemplatesLoading && (
                    <p className="text-xs text-text-secondary">
                      No active templates are available. Ask an admin to create one.
                    </p>
                  )}
                  {waError && <p className="text-sm text-red-500">{waError}</p>}
                  {waMessage && <p className="text-sm text-teal-700">{waMessage}</p>}
                  <Button
                    size="sm"
                    variant="accent"
                    onClick={handleSendWhatsAppTemplate}
                    disabled={!selectedWaTemplateId}
                    loading={waSending}
                  >
                    <Send size={14} /> Send Template
                  </Button>

                  <div className="border-t border-teal-500/20 pt-3 space-y-3">
                    <div className="flex items-center gap-2">
                      <Workflow size={15} className="text-teal-600" />
                      <h4 className="text-sm font-semibold text-text-primary">Follow-up Flow</h4>
                    </div>

                    {waRunLoading ? (
                      <p className="text-sm text-text-secondary">Checking active flow…</p>
                    ) : hasRunningWaFlow && activeWaRun ? (
                      <div className="rounded-button border border-teal-200 bg-white p-3 space-y-2">
                        <div className="flex items-start justify-between gap-3">
                          <div>
                            <p className="text-sm font-semibold text-text-primary">{activeWaRun.flow_name}</p>
                            <p className="text-xs text-text-secondary mt-0.5">
                              {activeWaRun.current_step} of {activeWaRun.total_steps} steps sent
                            </p>
                          </div>
                          <span className="rounded-pill bg-teal-100 px-2 py-0.5 text-xs font-semibold text-teal-700">
                            Running
                          </span>
                        </div>
                        <div className="h-1.5 overflow-hidden rounded-full bg-teal-100">
                          <div
                            className="h-full rounded-full bg-teal-500 transition-all"
                            style={{
                              width: `${activeWaRun.total_steps
                                ? (activeWaRun.current_step / activeWaRun.total_steps) * 100
                                : 0}%`,
                            }}
                          />
                        </div>
                        {activeWaRun.next_send_at && (
                          <p className="flex items-center gap-1.5 text-xs text-text-secondary">
                            <Clock3 size={13} />
                            Next send: {formatNextSend(activeWaRun.next_send_at)} MYT
                          </p>
                        )}
                        {activeWaRun.last_error && (
                          <p className="rounded-button bg-amber-50 px-2.5 py-2 text-xs text-amber-700">
                            {activeWaRun.last_error}
                          </p>
                        )}
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={handleCancelWhatsAppFlow}
                          loading={waRunCancelling}
                          className="text-red-500 hover:bg-red-50"
                        >
                          <XCircle size={14} /> Cancel Flow
                        </Button>
                      </div>
                    ) : (
                      <>
                        {activeWaRun && (
                          <div className={`rounded-button border p-3 ${
                            activeWaRun.status === 'failed'
                              ? 'border-red-200 bg-red-50'
                              : activeWaRun.status === 'completed'
                                ? 'border-teal-200 bg-white'
                                : 'border-gray-200 bg-white'
                          }`}>
                            <div className="flex items-start justify-between gap-3">
                              <div>
                                <p className="text-sm font-semibold text-text-primary">
                                  {activeWaRun.flow_name}
                                </p>
                                <p className="text-xs text-text-secondary mt-0.5">
                                  {activeWaRun.current_step} of {activeWaRun.total_steps} steps sent
                                </p>
                              </div>
                              <span className={`rounded-pill px-2 py-0.5 text-xs font-semibold capitalize ${
                                activeWaRun.status === 'failed'
                                  ? 'bg-red-100 text-red-700'
                                  : activeWaRun.status === 'completed'
                                    ? 'bg-teal-100 text-teal-700'
                                    : 'bg-gray-100 text-gray-600'
                              }`}>
                                {activeWaRun.status}
                              </span>
                            </div>
                            {activeWaRun.last_error && (
                              <p className="mt-2 text-xs text-red-700">{activeWaRun.last_error}</p>
                            )}
                          </div>
                        )}
                        <Select
                          label="Flow"
                          value={selectedWaFlowId}
                          onChange={(event) => {
                            setSelectedWaFlowId(event.target.value)
                            setWaRunError('')
                          }}
                        >
                          <option value="">Select flow…</option>
                          {waFlows.map((flow) => (
                            <option key={flow.id} value={flow.id}>{flow.name}</option>
                          ))}
                        </Select>
                        {selectedWaFlow && (
                          <p className="text-xs text-text-secondary">
                            {selectedWaFlow.steps.length}{' '}
                            {selectedWaFlow.steps.length === 1 ? 'step' : 'steps'} over approximately{' '}
                            {flowDurationLabel(selectedWaFlowDelay)}.
                          </p>
                        )}
                        {waFlows.length === 0 && (
                          <p className="text-xs text-text-secondary">
                            No active flows are available. Ask an admin to create one.
                          </p>
                        )}
                        <Button
                          size="sm"
                          variant="accent"
                          onClick={handleStartWhatsAppFlow}
                          disabled={!selectedWaFlowId}
                          loading={waRunStarting}
                        >
                          <Workflow size={14} /> Start Flow
                        </Button>
                      </>
                    )}
                    {waRunError && <p className="text-sm text-red-500">{waRunError}</p>}
                  </div>
                </>
              )}
            </div>
          )}

          {/* Feed */}
          {activities.length === 0 ? (
            <p className="text-sm text-text-secondary text-center py-6">No activity yet.</p>
          ) : (
            <ul className="space-y-4">
              {activities.map((a) => {
                const isHighlighted = a.id === lead.highlighted_activity_id
                return (
                  <li
                    key={a.id}
                    className={`flex gap-3 ${isHighlighted ? 'rounded-card bg-amber-50 ring-1 ring-amber-200 p-2 -m-2' : ''}`}
                  >
                    <ActivityIcon type={a.type} />
                    <div className="flex-1 min-w-0">
                      <div className="flex items-baseline justify-between gap-2 mb-0.5">
                        <span className="text-xs font-semibold text-text-primary truncate">
                          {a.actor_name ?? '—'}
                        </span>
                        <div className="flex items-center gap-2 shrink-0">
                          <span className="text-xs text-text-secondary">
                            {formatActivityTime(a.created_at)}
                          </span>
                          {a.type === 'remark' && (
                            <button
                              onClick={() => handleToggleHighlight(a.id)}
                              disabled={highlighting}
                              title={isHighlighted ? 'Remove highlight' : 'Highlight on the leads list'}
                              aria-label={isHighlighted ? 'Remove highlight' : 'Highlight on the leads list'}
                              className={`transition-colors disabled:opacity-50 ${
                                isHighlighted
                                  ? 'text-amber-500 hover:text-amber-600'
                                  : 'text-border hover:text-amber-500'
                              }`}
                            >
                              <Star size={14} fill={isHighlighted ? 'currentColor' : 'none'} />
                            </button>
                          )}
                        </div>
                      </div>
                      <ActivityContent activity={a} />
                    </div>
                  </li>
                )
              })}
            </ul>
          )}
        </div>
      </div>
    </div>
  )
}
