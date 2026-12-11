import { NextRequest, NextResponse } from 'next/server'
import { requireAdmin } from '@/lib/auth/admin-guard'
import { withUser } from '@/lib/db/rls'
import { isUuid } from '@/lib/validation'
import type { AutoQuoteLink } from '@/types'

const MAX_SOURCE_LENGTH = 100

// The auto quote landing page is linked to exactly one user (claude.md §8c).

export async function GET(req: NextRequest): Promise<NextResponse> {
  const { profile, error } = await requireAdmin(req)
  if (error) return error

  const rows = await withUser(profile.id, (tx) =>
    tx<AutoQuoteLink[]>`
      SELECT source, profile_id, is_active FROM auto_quote_sources LIMIT 1
    `
  )
  return NextResponse.json(rows[0] ?? null)
}

// Turn auto quote on for a user. Replaces whoever held the page before.
export async function PUT(req: NextRequest): Promise<NextResponse> {
  const { profile, error } = await requireAdmin(req)
  if (error) return error

  let body: { profile_id?: unknown; source?: unknown }
  try { body = await req.json() } catch {
    return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 })
  }

  const profileId = body.profile_id
  if (typeof profileId !== 'string' || !isUuid(profileId)) {
    return NextResponse.json({ error: 'Invalid profile_id' }, { status: 422 })
  }
  const source = typeof body.source === 'string' ? body.source.trim() : ''
  if (!source) return NextResponse.json({ error: 'Landing page source is required' }, { status: 422 })
  if (source.length > MAX_SOURCE_LENGTH) {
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

      const [link] = await tx<AutoQuoteLink[]>`
        INSERT INTO auto_quote_sources (source, profile_id, is_active)
        VALUES (${source}, ${profileId}::uuid, true)
        ON CONFLICT ((true)) DO UPDATE
          SET source = EXCLUDED.source, profile_id = EXCLUDED.profile_id, is_active = true
        RETURNING source, profile_id, is_active
      `
      return { link }
    })
    if ('error' in result) {
      return NextResponse.json({ error: result.error }, { status: result.status })
    }
    return NextResponse.json(result.link)
  } catch (err) {
    console.error('[admin/auto-quote PUT] save failed:', err)
    return NextResponse.json({ error: 'Failed to save auto quote' }, { status: 500 })
  }
}

// Turn auto quote off. The source is kept so it can be turned back on.
export async function DELETE(req: NextRequest): Promise<NextResponse> {
  const { profile, error } = await requireAdmin(req)
  if (error) return error

  await withUser(profile.id, async (tx) => {
    await tx`UPDATE auto_quote_sources SET is_active = false`
  })
  return NextResponse.json({ ok: true })
}
