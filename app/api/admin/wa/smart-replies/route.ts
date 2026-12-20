import { NextRequest, NextResponse } from 'next/server'
import { requireAdmin } from '@/lib/auth/admin-guard'
import { withUser } from '@/lib/db/rls'
import { aiConfig } from '@/lib/wa/smart-reply'

/** Whether suggested replies are on, what they cost this month, and the last problem. */
export async function GET(req: NextRequest): Promise<NextResponse> {
  const { profile, error } = await requireAdmin(req)
  if (error) return error
  const [usage] = await withUser(profile.id, (tx) => tx<{ calls: number; cost: number; problem: string | null }[]>`
    SELECT calls, cost_usd::float8 AS cost,
           CASE WHEN last_error_at > COALESCE(last_ok_at, '-infinity') THEN last_error END AS problem
    FROM wa_ai_usage WHERE month = date_trunc('month', now() AT TIME ZONE 'Asia/Kuala_Lumpur')::date
  `)
  const { key, capUsd } = aiConfig()
  return NextResponse.json({
    on: key !== null, cap: capUsd, ...(usage ?? { calls: 0, cost: 0, problem: null }),
  })
}
