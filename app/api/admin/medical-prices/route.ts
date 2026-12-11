import { NextRequest, NextResponse } from 'next/server'
import { requireAdmin } from '@/lib/auth/admin-guard'
import { withUser } from '@/lib/db/rls'
import { insuranceAge, todayInMalaysia } from '@/lib/age'
import { loadLivePrices } from '@/lib/medical/live-prices'
import { readPriceSheet } from '@/lib/medical/price-sheet'
import type { PriceListSummary } from '@/types'

// Price lists for the auto quote (claude.md §8c). Every figure comes from the
// admin's uploaded sheet; nothing here fills in or estimates one.

const MAX_SHEET_LENGTH = 1_000_000

function isRealDate(value: unknown): value is string {
  // insuranceAge already rejects dates that don't exist, such as 31 February.
  return typeof value === 'string'
    && /^\d{4}-\d{2}-\d{2}$/.test(value)
    && insuranceAge(value, '9999-12-31') !== null
}

export async function GET(req: NextRequest): Promise<NextResponse> {
  const { profile, error } = await requireAdmin(req)
  if (error) return error

  const today = todayInMalaysia()
  return withUser(profile.id, async (tx) => {
    const rows = await tx<{ effective_from: string; count: number }[]>`
      SELECT effective_from::text, count(*)::int AS count
      FROM medical_prices
      GROUP BY effective_from
      ORDER BY effective_from DESC
    `
    const liveDate = rows.find((row) => row.effective_from <= today)?.effective_from
    const lists: PriceListSummary[] = rows.map((row) => ({
      ...row,
      status: row.effective_from === liveDate ? 'live' : row.effective_from > today ? 'upcoming' : 'old',
    }))
    return NextResponse.json({ today, lists, live: await loadLivePrices(tx, today) })
  })
}

/** Saves a whole price list at once. The same date again replaces that list. */
export async function POST(req: NextRequest): Promise<NextResponse> {
  const { profile, error } = await requireAdmin(req)
  if (error) return error

  let body: { effective_from?: unknown; sheet?: unknown }
  try { body = await req.json() } catch {
    return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 })
  }
  const effectiveFrom = body.effective_from
  if (!isRealDate(effectiveFrom)) {
    return NextResponse.json({ error: 'Choose the date these prices start' }, { status: 422 })
  }
  if (typeof body.sheet !== 'string' || body.sheet.length > MAX_SHEET_LENGTH) {
    return NextResponse.json({ error: 'Choose a price sheet saved as CSV' }, { status: 422 })
  }

  const { prices, errors } = readPriceSheet(body.sheet)
  if (errors.length > 0) {
    return NextResponse.json({ error: `The sheet has a problem: ${errors[0]}` }, { status: 422 })
  }

  try {
    await withUser(profile.id, async (tx) => {
      await tx`DELETE FROM medical_prices WHERE effective_from = ${effectiveFrom}::text::date`
      await tx`
        INSERT INTO medical_prices (effective_from, plan_option, age, gender, smoker, premium_monthly)
        SELECT ${effectiveFrom}::text::date, r.plan_option, r.age, r.gender, r.smoker, r.premium_monthly
        FROM jsonb_to_recordset(${JSON.stringify(prices)}::text::jsonb) AS r(
          plan_option text, age integer, gender gender, smoker boolean, premium_monthly numeric
        )
      `
    })
    return NextResponse.json({ ok: true, count: prices.length }, { status: 201 })
  } catch (err) {
    console.error('[admin/medical-prices POST] save failed:', err)
    return NextResponse.json({ error: 'Could not save the prices' }, { status: 500 })
  }
}

export async function DELETE(req: NextRequest): Promise<NextResponse> {
  const { profile, error } = await requireAdmin(req)
  if (error) return error

  const effectiveFrom = new URL(req.url).searchParams.get('effective_from')
  if (!isRealDate(effectiveFrom)) {
    return NextResponse.json({ error: 'Invalid date' }, { status: 400 })
  }
  await withUser(profile.id, async (tx) => {
    await tx`DELETE FROM medical_prices WHERE effective_from = ${effectiveFrom}::text::date`
  })
  return NextResponse.json({ ok: true })
}
