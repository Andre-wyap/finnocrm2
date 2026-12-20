import type { ReactNode } from 'react'
import { AlertTriangle, ChevronDown, Star } from 'lucide-react'
import { cn } from '@/lib/utils'
import { insuranceAge } from '@/lib/age'

function Detail({ label, wide, children }: { label: string; wide?: boolean; children: ReactNode }) {
  return (
    <div className={cn('min-w-0', wide && 'col-span-2')}>
      <dt className="text-xs text-text-secondary">{label}</dt>
      <dd className="mt-0.5 text-sm text-text-primary [overflow-wrap:anywhere]">{children}</dd>
    </div>
  )
}

// The grid's dropdowns only show a border on hover, so give them a visible edge
// and arrow here, where there is no hover.
function Dropdown({ className, children }: { className?: string; children: ReactNode }) {
  return (
    <div className={cn('relative', className)}>
      {children}
      <ChevronDown size={15} className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2" aria-hidden />
    </div>
  )
}

function formatDob(dob: string): string {
  return new Date(`${dob.slice(0, 10)}T00:00:00Z`).toLocaleDateString('en-MY', {
    timeZone: 'UTC',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  })
}

// One lead on a phone: everything the desktop grid shows, with no sideways
// scrolling. Status and assignee are passed in so they save exactly as they do
// in the grid; mobile and date of birth are edited from the lead itself.
export function LeadPhoneCard({
  lead, selected, onToggle, onOpen, status, statusStyle, assignee,
}: {
  lead: {
    full_name: string
    possible_duplicate: boolean
    mobile: string | null
    source: string | null
    date_of_birth: string | null
    highlighted_remark: string | null
  }
  selected: boolean
  onToggle: () => void
  onOpen: () => void
  status: ReactNode
  statusStyle: string
  assignee: ReactNode
}) {
  const age = lead.date_of_birth ? insuranceAge(lead.date_of_birth) : null

  return (
    <li className={cn('px-4 py-3', selected && 'bg-finno-500/5')}>
      <div className="flex items-center gap-1">
        <label className="-ml-3 flex h-11 w-11 shrink-0 items-center justify-center">
          <input
            type="checkbox"
            checked={selected}
            onChange={onToggle}
            aria-label={`Select ${lead.full_name}`}
            className="accent-finno-500 h-5 w-5"
          />
        </label>
        <button
          type="button"
          onClick={onOpen}
          className="flex min-h-11 min-w-0 flex-1 items-center gap-1.5 text-left text-base font-semibold text-finno-500"
        >
          {lead.possible_duplicate && (
            <AlertTriangle size={15} className="shrink-0 text-amber-500" aria-label="Possible duplicate" />
          )}
          <span className="min-w-0 [overflow-wrap:anywhere]">{lead.full_name}</span>
        </button>
        <Dropdown className={cn('w-36 shrink-0 rounded-pill', statusStyle)}>{status}</Dropdown>
      </div>

      <dl className="mt-1 grid grid-cols-2 gap-x-4 gap-y-3">
        <Detail label="Mobile">
          {lead.mobile ? (
            <a href={`tel:${lead.mobile.replace(/[^\d+]/g, '')}`} className="font-mono text-finno-500">
              {lead.mobile}
            </a>
          ) : '—'}
        </Detail>
        <Detail label="Date of Birth">
          {lead.date_of_birth ? formatDob(lead.date_of_birth) : '—'}
          {age !== null && <span className="block text-text-secondary">Age {age}</span>}
        </Detail>
        <Detail label="Source" wide>{lead.source || '—'}</Detail>
        <Detail label="Assigned To" wide>
          <Dropdown className="rounded-button border border-border">{assignee}</Dropdown>
        </Detail>
      </dl>

      {lead.highlighted_remark && (
        <p className="mt-3 flex items-start gap-1.5 rounded-button bg-amber-50 px-2.5 py-2 text-sm text-amber-700">
          <Star size={13} fill="currentColor" className="mt-1 shrink-0 text-amber-500" aria-label="Remark" />
          <span className="min-w-0 whitespace-pre-wrap [overflow-wrap:anywhere]">{lead.highlighted_remark}</span>
        </p>
      )}
    </li>
  )
}
