import { NextRequest, NextResponse } from 'next/server'
import { requireAdmin } from '@/lib/auth/admin-guard'
import { withUser } from '@/lib/db/rls'
import { composeQuote, loadQuoteSetup } from '@/lib/auto-quote/compose'
import { OPTION_INFO } from '@/lib/medical/plans'

/** Shows exactly what a client would get. Sends nothing and saves nothing. */
export async function POST(req: NextRequest): Promise<NextResponse> {
  const { profile, error } = await requireAdmin(req)
  if (error) return error

  let body: { name?: unknown; date_of_birth?: unknown; gender?: unknown; smoking_status?: unknown }
  try { body = await req.json() } catch {
    return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 })
  }
  const name = typeof body.name === 'string' ? body.name.trim().slice(0, 100) : ''
  const dob = typeof body.date_of_birth === 'string' ? body.date_of_birth : ''
  if (!name) return NextResponse.json({ error: 'Enter a name' }, { status: 422 })
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dob)) {
    return NextResponse.json({ error: 'Enter a date of birth' }, { status: 422 })
  }
  if (body.gender !== 'male' && body.gender !== 'female') {
    return NextResponse.json({ error: 'Choose a gender' }, { status: 422 })
  }
  const gender = body.gender

  return withUser(profile.id, async (tx) => {
    const [sender] = await tx<{ full_name: string }[]>`
      SELECT p.full_name
      FROM auto_quote_sources q
      JOIN profiles p ON p.id = q.profile_id
      ORDER BY (q.profile_id = ${profile.id}::uuid) DESC, q.is_active DESC, p.full_name
      LIMIT 1
    `
    const quote = composeQuote(
      await loadQuoteSetup(tx),
      { full_name: name, state: null },
      [{ name, relationship: null, dob, gender, smoker: body.smoking_status === 'smoker' }],
      sender?.full_name ?? profile.full_name
    )
    const { age, option, monthly } = quote.people[0].price
    return NextResponse.json({
      age,
      option: option ? OPTION_INFO[option].label : null,
      monthly,
      messages: quote.messages.length > 0
        ? quote.messages.map((message) => message.body)
        : quote.thankYou ? [quote.thankYou.body] : [],
      brochures: quote.brochures.map((brochure) => brochure.file_name),
      remarks: quote.remarks,
    })
  })
}
