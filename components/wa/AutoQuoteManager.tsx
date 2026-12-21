'use client'

import { useCallback, useEffect, useState } from 'react'
import { AlertTriangle, CheckCircle2, FileText, Pencil, Trash2, Upload } from 'lucide-react'
import { apiFetch } from '@/lib/api/client'
import { OPTION_INFO, PLAN_OPTIONS, optionHasSmokerPrice, type PlanOption } from '@/lib/medical/plans'
import { readPriceSheet, type SheetResult } from '@/lib/medical/price-sheet'
import { formatAmount, type PriceRow } from '@/lib/medical/pricing'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Dialog } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Select } from '@/components/ui/select'
import type { AutoQuoteOverview, PriceListSummary, WaTemplate } from '@/types'

type Prices = { today: string; lists: PriceListSummary[]; live: PriceRow[] }

type TestResult = {
  age: number | null
  option: string | null
  monthly: number | null
  messages: string[]
  brochures: string[]
  remarks: string[]
}

const LIST_STATUS = { live: 'Live', upcoming: 'Starts later', old: 'Replaced' } as const
const PLAN_NAMES = {
  medical_health_assured: 'Health Assured',
  medical_health_insured: 'Health Insured',
} as const

/** Everything behind the WhatsApp auto quote (claude.md §8c), in one place. */
export function AutoQuoteManager({
  templates,
  onEditTemplate,
}: {
  templates: WaTemplate[]
  onEditTemplate: (template: WaTemplate) => void
}) {
  const [overview, setOverview] = useState<AutoQuoteOverview | null>(null)
  const [prices, setPrices] = useState<Prices | null>(null)
  const [loadError, setLoadError] = useState('')

  const load = useCallback(async () => {
    const [overviewRes, pricesRes] = await Promise.all([
      apiFetch('/api/admin/auto-quote/overview'),
      apiFetch('/api/admin/medical-prices'),
    ])
    if (!overviewRes.ok || !pricesRes.ok) {
      setLoadError('Could not load auto quote. Refresh the page to try again.')
      return
    }
    setLoadError('')
    setOverview(await overviewRes.json())
    setPrices(await pricesRes.json())
  }, [])

  // Reloads after a message is edited too, so the checklist stays right.
  useEffect(() => { load() }, [load, templates])

  if (loadError) return <Card className="py-12 text-center text-sm text-red-500">{loadError}</Card>
  if (!overview || !prices) {
    return <Card className="py-12 text-center text-sm text-text-secondary">Loading…</Card>
  }

  return (
    <div className="space-y-6">
      <StatusCard overview={overview} />
      <PricesCard prices={prices} onChange={load} />
      <MessagesCard templates={templates} onEdit={onEditTemplate} />
      <TestQuoteCard />
    </div>
  )
}

function SectionTitle({ title, hint }: { title: string; hint: string }) {
  return (
    <div>
      <h2 className="text-lg font-bold text-text-primary">{title}</h2>
      <p className="mt-1 text-sm text-text-secondary">{hint}</p>
    </div>
  )
}

function StatusCard({ overview }: { overview: AutoQuoteOverview }) {
  const { links } = overview
  const template = (key: keyof typeof PLAN_NAMES) =>
    overview.templates.find((item) => item.system_key === key)

  const checks: { ok: boolean; text: string }[] = [
    ...(links.length === 0
      ? [{ ok: false, text: 'Auto quote is off. Turn it on for a user in Manage Users' }]
      : links.map((link) => link.wa_status === 'connected'
        ? { ok: true, text: `Leads from “${link.source}” go to ${link.full_name}` }
        : {
            ok: false,
            text: `Leads from “${link.source}” go to ${link.full_name}, whose WhatsApp is not connected. They can connect it from their Profile page`,
          })),
    overview.has_live_prices
      ? { ok: true, text: 'A price list is live' }
      : { ok: false, text: 'No live price list. Leads get the thank-you message instead of a quote' },
    ...(Object.keys(PLAN_NAMES) as (keyof typeof PLAN_NAMES)[]).map((key) => {
      const item = template(key)
      if (!item?.is_active) return { ok: false, text: `The ${PLAN_NAMES[key]} message is off` }
      return item.has_attachment
        ? { ok: true, text: `The ${PLAN_NAMES[key]} message has its brochure` }
        : { ok: false, text: `The ${PLAN_NAMES[key]} message has no brochure attached` }
    }),
  ]
  const others = overview.disconnected.filter((name) => !links.some((link) => link.full_name === name))

  return (
    <Card className="space-y-4">
      <SectionTitle
        title="Status"
        hint="New leads from an auto quote page get their quote on WhatsApp within a minute or two, at any time of day."
      />
      <ul className="space-y-2">
        {checks.map((check) => (
          <li key={check.text} className="flex items-start gap-2 text-sm text-text-primary">
            {check.ok
              ? <CheckCircle2 size={16} className="mt-0.5 shrink-0 text-teal-600" aria-label="Ready" />
              : <AlertTriangle size={16} className="mt-0.5 shrink-0 text-amber-500" aria-label="Needs attention" />}
            {check.text}
          </li>
        ))}
      </ul>
      <p className="border-t border-border pt-3 text-sm text-text-secondary">
        {overview.waiting} {overview.waiting === 1 ? 'quote' : 'quotes'} waiting to send ·{' '}
        {overview.failed_this_week} failed in the last 7 days
        {others.length > 0 && <> · Other users not connected: {others.join(', ')}</>}
      </p>
    </Card>
  )
}

function PricesCard({ prices, onChange }: { prices: Prices; onChange: () => Promise<void> }) {
  const [sheet, setSheet] = useState('')
  const [preview, setPreview] = useState<SheetResult | null>(null)
  const [effectiveFrom, setEffectiveFrom] = useState(prices.today)
  const [fileKey, setFileKey] = useState(0)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [saved, setSaved] = useState('')
  const [deleteTarget, setDeleteTarget] = useState<PriceListSummary | null>(null)
  const [deleting, setDeleting] = useState(false)

  async function chooseFile(file: File | undefined) {
    setError('')
    setSaved('')
    setSheet('')
    setPreview(null)
    if (!file) return
    const text = await file.text()
    // Excel files are zip archives, which start with "PK".
    if (text.startsWith('PK')) {
      setError('This is an Excel file. In Excel, choose Save As, then CSV, and upload that file.')
      return
    }
    setSheet(text)
    setPreview(readPriceSheet(text))
  }

  async function save(event: React.FormEvent) {
    event.preventDefault()
    setSaving(true)
    setError('')
    try {
      const res = await apiFetch('/api/admin/medical-prices', {
        method: 'POST',
        body: JSON.stringify({ effective_from: effectiveFrom, sheet }),
      })
      const data = await res.json()
      if (!res.ok) { setError(data.error ?? 'Could not save the prices'); return }
      setSaved(`${data.count} prices saved.`)
      setSheet('')
      setPreview(null)
      setFileKey((key) => key + 1)
      await onChange()
    } finally {
      setSaving(false)
    }
  }

  async function deleteList() {
    if (!deleteTarget) return
    setDeleting(true)
    try {
      const res = await apiFetch(
        `/api/admin/medical-prices?effective_from=${deleteTarget.effective_from}`,
        { method: 'DELETE' }
      )
      if (!res.ok) { setError('Could not delete the price list'); return }
      setDeleteTarget(null)
      await onChange()
    } finally {
      setDeleting(false)
    }
  }

  return (
    <Card className="space-y-5">
      <SectionTitle
        title="Medical Prices"
        hint="Quotes only ever use prices from your uploaded sheet. The newest list that has started is the one used."
      />

      {prices.lists.length > 0 && (
        <div className="relative overflow-x-auto">
          <table className="w-full min-w-[22rem] text-left text-sm">
            <thead className="border-b border-border text-xs text-text-secondary">
              <tr>
                <th className="py-2 pr-3 font-medium">Live From</th>
                <th className="px-3 py-2 font-medium">Prices</th>
                <th className="px-3 py-2 font-medium">Status</th>
                <th className="py-2 pl-3"><span className="sr-only">Delete</span></th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border tabular-nums">
              {prices.lists.map((list) => (
                <tr key={list.effective_from}>
                  <td className="py-2 pr-3 text-text-primary">{list.effective_from}</td>
                  <td className="px-3 py-2 text-text-primary">{list.count}</td>
                  <td className="px-3 py-2">
                    <span className={`rounded-pill px-2 py-0.5 text-xs font-semibold ${
                      list.status === 'live' ? 'bg-teal-100 text-teal-700' : 'bg-gray-100 text-gray-500'
                    }`}>
                      {LIST_STATUS[list.status]}
                    </span>
                  </td>
                  <td className="py-2 pl-3 text-right">
                    <button
                      type="button"
                      onClick={() => setDeleteTarget(list)}
                      className="p-1.5 text-text-secondary hover:text-red-500"
                      aria-label={`Delete the price list from ${list.effective_from}`}
                    >
                      <Trash2 size={15} />
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {prices.live.length > 0 && <LivePrices prices={prices.live} />}

      <form onSubmit={save} className="space-y-4 rounded-card border border-border p-4">
        <div>
          <h3 className="text-sm font-semibold text-text-primary">Upload a Price Sheet</h3>
          <p className="mt-1 text-sm text-text-secondary">
            Save the sheet as CSV from Excel or Google Sheets. Keep the column headings as they are,
            such as “Male Non-Smoker 5% Co-payment” and “Female 5k deductible”, with “-” where
            there’s no price. Uploading for the same date replaces that list.
          </p>
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="flex flex-col gap-1.5">
            <label htmlFor="price-sheet" className="text-sm font-medium text-text-primary">Price Sheet</label>
            <input
              key={fileKey}
              id="price-sheet"
              type="file"
              accept=".csv,.tsv,.txt,text/csv,text/tab-separated-values"
              onChange={(event) => chooseFile(event.target.files?.[0])}
              className="block w-full text-sm text-text-secondary file:mr-3 file:rounded-button file:border-0 file:bg-finno-500/10 file:px-3 file:py-2.5 file:text-sm file:font-semibold file:text-finno-500"
            />
          </div>
          <Input
            label="Live From"
            type="date"
            value={effectiveFrom}
            onChange={(event) => setEffectiveFrom(event.target.value)}
            required
          />
        </div>
        {preview && <SheetPreview result={preview} />}
        {error && <p className="text-sm text-red-500">{error}</p>}
        {saved && <p className="text-sm text-teal-700">{saved}</p>}
        <Button type="submit" size="sm" loading={saving} disabled={!preview || preview.errors.length > 0}>
          <Upload size={14} /> Save Prices
        </Button>
      </form>

      <Dialog
        open={Boolean(deleteTarget)}
        onClose={() => !deleting && setDeleteTarget(null)}
        title="Delete Price List"
      >
        <p className="text-sm text-text-secondary">
          Delete the list from{' '}
          <span className="font-semibold text-text-primary">{deleteTarget?.effective_from}</span>?
          {deleteTarget?.status === 'live' &&
            ' It’s the one in use. Quotes will use the list before it, or stop if there isn’t one.'}
          {' '}This cannot be undone.
        </p>
        <div className="mt-5 flex justify-end gap-2">
          <Button variant="ghost" onClick={() => setDeleteTarget(null)} disabled={deleting}>Cancel</Button>
          <Button
            onClick={deleteList}
            loading={deleting}
            className="border-red-500 bg-red-500 text-white hover:bg-red-600"
          >
            Delete
          </Button>
        </div>
      </Dialog>
    </Card>
  )
}

function SheetPreview({ result }: { result: SheetResult }) {
  return (
    <div className="space-y-2 rounded-button bg-surface-subtle p-3 text-sm">
      {result.errors.length === 0 ? (
        <p className="text-text-primary">
          Found {result.prices.length} prices. Every age a quote needs is there.
        </p>
      ) : (
        <>
          <p className="font-medium text-red-500">Fix these in the sheet, then choose the file again:</p>
          <ul className="list-disc space-y-1 pl-5 text-red-500">
            {result.errors.slice(0, 12).map((error) => <li key={error}>{error}</li>)}
            {result.errors.length > 12 && <li>…and {result.errors.length - 12} more</li>}
          </ul>
        </>
      )}
      {result.warnings.length > 0 && (
        <ul className="list-disc space-y-1 pl-5 text-text-secondary">
          {result.warnings.map((warning) => <li key={warning}>{warning}</li>)}
        </ul>
      )}
    </div>
  )
}

const PRICE_COLUMNS = PLAN_OPTIONS.flatMap((option) =>
  (['male', 'female'] as const).flatMap((gender) =>
    (optionHasSmokerPrice(option) ? [false, true] : [null]).map((smoker) => ({
      key: `${option}|${gender}|${smoker}`,
      option,
      who: `${gender === 'male' ? 'Male' : 'Female'}${smoker === null ? '' : smoker ? ' smoker' : ' non-smoker'}`,
    }))
  )
)

function LivePrices({ prices }: { prices: PriceRow[] }) {
  const byCell = new Map(
    prices.map((row) => [
      `${row.age}|${row.plan_option as PlanOption}|${row.gender}|${row.smoker}`,
      Number(row.premium_monthly),
    ])
  )
  const ages = [...new Set(prices.map((row) => row.age))].sort((a, b) => a - b)

  return (
    <details className="rounded-card border border-border">
      <summary className="cursor-pointer px-4 py-3 text-sm font-medium text-text-primary">
        See the Live Prices (RM per month)
      </summary>
      <div className="max-h-[28rem] overflow-auto border-t border-border">
        <table className="w-full min-w-[60rem] text-right text-xs tabular-nums text-text-primary">
          <thead className="sticky top-0 bg-surface-base text-text-secondary">
            <tr>
              <th className="px-2 py-2 text-left font-medium">Age</th>
              {PRICE_COLUMNS.map((column) => (
                <th key={column.key} className="px-2 py-2 font-medium">
                  {OPTION_INFO[column.option].label}<br />{column.who}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {ages.map((age) => (
              <tr key={age}>
                <td className="px-2 py-1.5 text-left">{age}</td>
                {PRICE_COLUMNS.map((column) => {
                  const price = byCell.get(`${age}|${column.key}`)
                  return (
                    <td key={column.key} className="px-2 py-1.5">
                      {price === undefined ? <span className="text-text-secondary">—</span> : formatAmount(price)}
                    </td>
                  )
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
  )
}

function MessagesCard({
  templates,
  onEdit,
}: {
  templates: WaTemplate[]
  onEdit: (template: WaTemplate) => void
}) {
  return (
    <Card className="space-y-4">
      <SectionTitle
        title="Messages & Brochures"
        hint="The wording clients receive. Each plan’s brochure is the attachment on its message, and is sent after it."
      />
      <div className="divide-y divide-border">
        {templates.map((template) => (
          <div key={template.id} className="flex items-start gap-3 py-3 first:pt-0 last:pb-0">
            <div className="min-w-0 flex-1 space-y-1">
              <p className="text-sm font-semibold text-text-primary">
                {template.name}
                {!template.is_active && (
                  <span className="ml-2 rounded-pill bg-gray-100 px-2 py-0.5 text-xs font-semibold text-gray-500">Off</span>
                )}
              </p>
              {template.system_key !== 'quote_thank_you' && (
                <p className="flex items-center gap-1.5 text-xs text-text-secondary">
                  <FileText size={13} className="shrink-0" />
                  <span className="truncate">{template.media_file_name ?? 'No brochure attached yet'}</span>
                </p>
              )}
            </div>
            <Button variant="outline" size="sm" onClick={() => onEdit(template)}>
              <Pencil size={13} /> Edit
            </Button>
          </div>
        ))}
      </div>
    </Card>
  )
}

function TestQuoteCard() {
  const [form, setForm] = useState({
    name: 'Tan Mei Ling', date_of_birth: '', gender: 'female', smoking_status: 'non_smoker',
  })
  const [result, setResult] = useState<TestResult | null>(null)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)

  const set = (key: keyof typeof form) => (event: { target: { value: string } }) => {
    setForm((current) => ({ ...current, [key]: event.target.value }))
    setResult(null)
  }

  async function run(event: React.FormEvent) {
    event.preventDefault()
    setLoading(true)
    setError('')
    setResult(null)
    try {
      const res = await apiFetch('/api/admin/auto-quote/test', { method: 'POST', body: JSON.stringify(form) })
      const data = await res.json()
      if (!res.ok) { setError(data.error ?? 'Could not prepare the quote'); return }
      setResult(data)
    } finally {
      setLoading(false)
    }
  }

  return (
    <Card className="space-y-4">
      <SectionTitle title="Test a Quote" hint="See exactly what a client would get. Nothing is sent." />
      <form onSubmit={run} className="space-y-4">
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <Input label="Client Name" value={form.name} onChange={set('name')} required maxLength={100} />
          <Input label="Date of Birth" type="date" value={form.date_of_birth} onChange={set('date_of_birth')} required />
          <Select label="Gender" value={form.gender} onChange={set('gender')}>
            <option value="female">Female</option>
            <option value="male">Male</option>
          </Select>
          <Select label="Smoking Status" value={form.smoking_status} onChange={set('smoking_status')}>
            <option value="non_smoker">Non-smoker</option>
            <option value="smoker">Smoker</option>
          </Select>
        </div>
        {error && <p className="text-sm text-red-500">{error}</p>}
        <Button type="submit" size="sm" loading={loading}>Show Quote</Button>
      </form>

      {result && (
        <div className="space-y-3 border-t border-border pt-4">
          <p className="text-sm font-semibold text-text-primary">
            {result.monthly !== null
              ? `Insurance age ${result.age} · ${result.option} · RM ${formatAmount(result.monthly)}/month`
              : result.age !== null ? `Insurance age ${result.age} · No quote` : 'No quote'}
          </p>
          {result.remarks.map((remark) => (
            <p key={remark} className="flex items-start gap-2 text-sm text-text-primary">
              <AlertTriangle size={15} className="mt-0.5 shrink-0 text-amber-500" /> {remark}
            </p>
          ))}
          {result.messages.map((message) => (
            <p key={message} className="max-w-md whitespace-pre-wrap rounded-card bg-teal-50 p-4 text-sm text-text-primary">
              {message}
            </p>
          ))}
          {result.brochures.map((brochure) => (
            <p key={brochure} className="flex items-center gap-2 text-sm text-text-secondary">
              <FileText size={15} /> Then sends {brochure}
            </p>
          ))}
        </div>
      )}
    </Card>
  )
}
