import { NextRequest, NextResponse } from 'next/server'
import { requireAdmin } from '@/lib/auth/admin-guard'
import { withUser } from '@/lib/db/rls'
import { isUuid } from '@/lib/validation'
import type { AutoQuoteLink } from '@/types'

const MAX_SOURCE_LENGTH = 100
const MAX_PAGES_PER_USER = 20

// A user can have one or more auto quote landing pages; each page belongs to one user (claude.md §8c).

export async function GET(req: NextRequest): Promise<NextResponse> {
  const { profile, error } = await requireAdmin(req)
  if (error) return error

  const rows = await withUser(profile.id, (tx) =>
    tx<AutoQuoteLink[]>`
      SELECT source, profile_id, is_active FROM auto_quote_sources ORDER BY source
    `
  )
  return NextResponse.json([...rows])
}

class PageTaken extends Error {}

// Turn auto quote on for a user with the given pages (`sources`), replacing their list.
// Pages left out are removed. A page used by someone else is refused.
export async function PUT(req: NextRequest): Promise<NextResponse> {
  const { profile, error } = await requireAdmin(req)
  if (error) return error

  let body: { profile_id?: unknown; source?: unknown; sources?: unknown }
  try { body = await req.json() } catch {
    return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 })
  }

  const profileId = body.profile_id
  if (typeof profileId !== 'string' || !isUuid(profileId)) {
    return NextResponse.json({ error: 'Invalid profile_id' }, { status: 422 })
  }
  const raw = Array.isArray(body.sources) ? body.sources : [body.source]
  if (raw.some((item) => item !== undefined && typeof item !== 'string')) {
    return NextResponse.json({ error: 'Invalid sources' }, { status: 422 })
  }
  const sources = [...new Set((raw as (string | undefined)[]).map((item) => (item ?? '').trim()).filter(Boolean))]
  if (sources.length === 0) {
    return NextResponse.json({ error: 'At least one landing page source is required' }, { status: 422 })
  }
  if (sources.length > MAX_PAGES_PER_USER) {
    return NextResponse.json({ error: `A user can have at most ${MAX_PAGES_PER_USER} pages` }, { status: 422 })
  }
  const tooLong = sources.find((item) => item.length > MAX_SOURCE_LENGTH)
  if (tooLong) {
    return NextResponse.json(
      { error: `Landing page source must be ${MAX_SOURCE_LENGTH} characters or fewer` },
      { status: 422 }
    )
  }

  try {
    const result = await withUser(profile.id, async (tx) => {
      // Locked so the user can't be deactivated between this check and the save.
      const [target] = await tx<{ is_active: boolean; wa_enabled: boolean }[]>`
        SELECT is_active, wa_enabled FROM profiles WHERE id = ${profileId}::uuid FOR UPDATE
      `
      if (!target) return { error: 'User not found', status: 404 }
      if (!target.is_active) return { error: 'This user is inactive', status: 409 }
      if (!target.wa_enabled) {
        return { error: 'Enable WhatsApp for this user first', status: 409 }
      }

      const [holder] = await tx<{ source: string; full_name: string }[]>`
        SELECT q.source, p.full_name FROM auto_quote_sources q JOIN profiles p ON p.id = q.profile_id
        WHERE q.source = ANY(${sources}::text[]) AND q.profile_id <> ${profileId}::uuid
        ORDER BY q.source
        LIMIT 1
      `
      if (holder) {
        return {
          error: `“${holder.source}” is ${holder.full_name}’s page. Turn it off for them first, or use another page`,
          status: 409,
        }
      }

      // Pages taken off the list are removed, so their unsent quotes stop (§8c).
      await tx`
        DELETE FROM auto_quote_sources
        WHERE profile_id = ${profileId}::uuid AND source <> ALL(${sources}::text[])
      `
      const links = await tx<AutoQuoteLink[]>`
        INSERT INTO auto_quote_sources (source, profile_id, is_active)
        SELECT unnest(${sources}::text[]), ${profileId}::uuid, true
        ON CONFLICT (source) DO UPDATE
          SET is_active = true
          WHERE auto_quote_sources.profile_id = EXCLUDED.profile_id
        RETURNING source, profile_id, is_active
      `
      // Another admin took one of the pages after the check above.
      if (links.length !== sources.length) throw new PageTaken()
      return { links: [...links] }
    })
    if ('error' in result) {
      return NextResponse.json({ error: result.error }, { status: result.status })
    }
    return NextResponse.json(result.links)
  } catch (err) {
    if (err instanceof PageTaken || (err as { code?: string }).code === '23505') {
      return NextResponse.json({ error: 'One of these pages is already used by another user' }, { status: 409 })
    }
    console.error('[admin/auto-quote PUT] save failed:', err)
    return NextResponse.json({ error: 'Failed to save auto quote' }, { status: 500 })
  }
}

// Turn auto quote off for one user (?profile_id=). Their pages are kept so it can be turned back on.
export async function DELETE(req: NextRequest): Promise<NextResponse> {
  const { profile, error } = await requireAdmin(req)
  if (error) return error

  const profileId = req.nextUrl.searchParams.get('profile_id')
  if (!profileId || !isUuid(profileId)) {
    return NextResponse.json({ error: 'Invalid profile_id' }, { status: 422 })
  }
  await withUser(profile.id, async (tx) => {
    await tx`UPDATE auto_quote_sources SET is_active = false WHERE profile_id = ${profileId}::uuid`
  })
  return NextResponse.json({ ok: true })
}
