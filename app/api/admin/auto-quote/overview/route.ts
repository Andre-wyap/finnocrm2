import { NextRequest, NextResponse } from 'next/server'
import { requireAdmin } from '@/lib/auth/admin-guard'
import { withUser } from '@/lib/db/rls'
import { todayInMalaysia } from '@/lib/age'
import type { AutoQuoteOverview } from '@/types'

/** Is auto quote ready, and is anything stuck? */
export async function GET(req: NextRequest): Promise<NextResponse> {
  const { profile, error } = await requireAdmin(req)
  if (error) return error

  const overview = await withUser<AutoQuoteOverview>(profile.id, async (tx) => {
    const links = await tx<AutoQuoteOverview['links']>`
      SELECT q.source, q.is_active, p.full_name, wi.status::text AS wa_status, wi.status_checked_at
      FROM auto_quote_sources q
      JOIN profiles p ON p.id = q.profile_id
      LEFT JOIN wa_instances wi ON wi.profile_id = p.id
      WHERE q.is_active
      ORDER BY p.full_name
    `
    const templates = await tx<AutoQuoteOverview['templates']>`
      SELECT system_key, is_active, media_id IS NOT NULL AS has_attachment
      FROM wa_templates
      WHERE system_key IS NOT NULL
    `
    const [counts] = await tx<{ has_live_prices: boolean; waiting: number; failed_this_week: number }[]>`
      SELECT EXISTS (
               SELECT 1 FROM medical_prices WHERE effective_from <= ${todayInMalaysia()}::text::date
             ) AS has_live_prices,
             (SELECT count(*)::int FROM leads
               WHERE auto_quote_status IN ('pending', 'queued') AND archived_at IS NULL) AS waiting,
             (SELECT count(*)::int FROM leads
               WHERE auto_quote_status = 'failed' AND archived_at IS NULL
                 AND created_at > now() - interval '7 days') AS failed_this_week
    `
    const disconnected = await tx<{ full_name: string }[]>`
      SELECT p.full_name
      FROM profiles p
      LEFT JOIN wa_instances wi ON wi.profile_id = p.id
      WHERE p.is_active AND p.wa_enabled AND wi.status IS DISTINCT FROM 'connected'
      ORDER BY p.full_name
    `
    return {
      links: [...links],
      templates: [...templates],
      ...counts,
      disconnected: disconnected.map((row) => row.full_name),
    }
  })
  return NextResponse.json(overview)
}
