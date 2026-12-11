import { NextRequest, NextResponse } from 'next/server'
import intakeSql from '@/lib/db/intake'
import { findAutoAssignee, type AutoAssignee } from '@/lib/auto-quote/assignee'

const VALID_PRODUCTS = ['medical', 'critical_illness', 'life', 'personal_accident'] as const
type ValidProduct = (typeof VALID_PRODUCTS)[number]

const INTAKE_SECRET = process.env.INTAKE_SECRET

function isValidDateParts(year: number, month: number, day: number): boolean {
  const date = new Date(Date.UTC(year, month - 1, day))
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  )
}

function normalizeDateOfBirth(value: unknown): { value: string | null; error?: string } {
  if (value === null || value === undefined || value === '') return { value: null }
  if (typeof value !== 'string') return { value: null, error: 'date_of_birth must be a string' }

  const raw = value.trim()
  if (!raw) return { value: null }

  const iso = raw.match(/^(\d{4})-(\d{2})-(\d{2})(?:T.*)?$/)
  if (iso) {
    const [, y, m, d] = iso
    const year = Number(y)
    const month = Number(m)
    const day = Number(d)
    if (isValidDateParts(year, month, day)) return { value: `${y}-${m}-${d}` }
  }

  const malaysia = raw.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/)
  if (malaysia) {
    const [, d, m, y] = malaysia
    const year = Number(y)
    const month = Number(m)
    const day = Number(d)
    if (isValidDateParts(year, month, day)) {
      return {
        value: `${y}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`,
      }
    }
  }

  return { value: null, error: 'date_of_birth must be YYYY-MM-DD or DD/MM/YYYY' }
}

/** Forms send "Male" or "Non-smoker" as often as the stored value; anything else is left blank. */
function normalizeChoice<T extends string>(value: unknown, choices: readonly T[]): T | null {
  if (typeof value !== 'string') return null
  const normalized = value.trim().toLowerCase().replace(/[\s-]+/g, '_')
  return choices.find((choice) => choice === normalized) ?? null
}

export async function POST(request: NextRequest): Promise<NextResponse> {
  // 1. Shared-secret check — n8n/WordPress must send X-Intake-Secret.
  // Missing server config fails closed so intake never becomes public by accident.
  if (!INTAKE_SECRET) {
    console.error('[intake] INTAKE_SECRET is not configured')
    return NextResponse.json({ error: 'Intake is not configured' }, { status: 500 })
  }

  if (request.headers.get('x-intake-secret') !== INTAKE_SECRET) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  // 2. Parse body
  let body: Record<string, unknown>
  try {
    body = await request.json()
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 })
  }

  // 3. Required fields
  const full_name = typeof body.full_name === 'string' ? body.full_name.trim() : ''
  const mobile = typeof body.mobile === 'string' ? body.mobile.trim() : ''

  if (!full_name || !mobile) {
    return NextResponse.json({ error: 'full_name and mobile are required' }, { status: 422 })
  }

  // 4. Optional fields — validate or default
  const parsedDateOfBirth = normalizeDateOfBirth(body.date_of_birth)
  if (parsedDateOfBirth.error) {
    return NextResponse.json({ error: parsedDateOfBirth.error }, { status: 422 })
  }
  const date_of_birth = parsedDateOfBirth.value
  const gender = normalizeChoice(body.gender, ['male', 'female'])
  const smoking_status = normalizeChoice(body.smoking_status, ['smoker', 'non_smoker'])
  const email = typeof body.email === 'string' && body.email ? body.email.trim() : null
  const source =
    typeof body.source === 'string' && body.source.trim() ? body.source.trim() : 'unknown'

  // product_interest — defaults to ['medical'] if absent or fully invalid
  let product_interest: ValidProduct[]
  if (Array.isArray(body.product_interest)) {
    product_interest = (body.product_interest as unknown[]).filter(
      (p): p is ValidProduct => VALID_PRODUCTS.includes(p as ValidProduct)
    )
  } else if (
    typeof body.product_interest === 'string' &&
    VALID_PRODUCTS.includes(body.product_interest as ValidProduct)
  ) {
    product_interest = [body.product_interest as ValidProduct]
  } else {
    product_interest = []
  }
  if (product_interest.length === 0) product_interest = ['medical']

  // 5. Duplicate check — same mobile submitted in the last 24 h
  let possible_duplicate = false
  try {
    const [{ count }] = await intakeSql<{ count: string }[]>`
      SELECT COUNT(*)::text AS count
      FROM leads
      WHERE mobile = ${mobile}
        AND created_at > NOW() - INTERVAL '24 hours'
    `
    possible_duplicate = parseInt(count, 10) > 0
  } catch (err) {
    console.error('[intake] duplicate check failed:', err)
    return NextResponse.json({ error: 'Database error' }, { status: 500 })
  }

  // 5b. Resolve the owning team from the source → team map.
  // An unmapped source leaves team_id NULL — an orphan lead visible only to
  // subadmin/admin until an admin maps the source (or assigns it directly).
  let team_id: string | null = null
  try {
    const rows = await intakeSql<{ team_id: string }[]>`
      SELECT team_id FROM team_sources WHERE source = ${source}
    `
    team_id = rows[0]?.team_id ?? null
  } catch (err) {
    console.error('[intake] team_sources lookup failed:', err)
    return NextResponse.json({ error: 'Database error' }, { status: 500 })
  }

  // 5c. Auto quote landing page: its leads go straight to the linked user (§8c).
  // The worker then sends the quote; intake only marks the lead as pending.
  // A failed lookup must never lose the lead, so it falls back to the pool.
  let autoAssignee: AutoAssignee | null = null
  try {
    autoAssignee = await findAutoAssignee(intakeSql, source)
  } catch (err) {
    console.error('[intake] auto-assign lookup failed, using the pool:', err)
  }

  // 6. Insert — intake_role has BYPASSRLS so no SET LOCAL needed
  const insertLead = (assignee: AutoAssignee | null): Promise<string> =>
    intakeSql.begin(async (tx) => {
      const [row] = await tx<{ id: string }[]>`
        INSERT INTO leads (
          full_name, date_of_birth, gender, smoking_status,
          email, mobile, source, team_id, product_interest,
          status, assigned_agent_id, assigned_at, possible_duplicate, raw_payload
          ${assignee ? tx`, auto_quote_status` : tx``}
        ) VALUES (
          ${full_name},
          ${date_of_birth}::date,
          ${gender}::gender,
          ${smoking_status}::smoking_status,
          ${email},
          ${mobile},
          ${source},
          ${assignee ? assignee.team_id : team_id}::uuid,
          ${tx.array(product_interest)}::product[],
          ${assignee ? 'lead' : 'unassigned'}::lead_status,
          ${assignee?.id ?? null}::uuid,
          ${assignee ? new Date() : null}::timestamptz,
          ${possible_duplicate},
          ${JSON.stringify(body)}::jsonb
          ${assignee ? tx`, 'pending'` : tx``}
        )
        RETURNING id
      `
      if (assignee) {
        await tx`
          INSERT INTO activities (lead_id, user_id, type, content)
          VALUES (
            ${row.id}::uuid, NULL, 'assignment',
            ${`Auto-assigned to ${assignee.full_name} (source ${source})`}
          )
        `
      }
      return row.id
    })

  let leadId: string
  try {
    try {
      leadId = await insertLead(autoAssignee)
    } catch (err) {
      if (!autoAssignee) throw err
      console.error('[intake] auto-assign failed, saving to the pool:', err)
      autoAssignee = null
      leadId = await insertLead(null)
    }
  } catch (err) {
    console.error('[intake] insert failed:', err)
    return NextResponse.json({ error: 'Database error' }, { status: 500 })
  }

  return NextResponse.json({
    ok: true,
    id: leadId,
    team_id: autoAssignee ? autoAssignee.team_id : team_id,
    possible_duplicate,
    auto_assigned: autoAssignee !== null,
  })
}
