import { NextRequest, NextResponse } from 'next/server'
import { requireAuth } from '@/lib/auth/admin-guard'
import { withUser } from '@/lib/db/rls'
import { isUuid } from '@/lib/validation'
import { CHAT_FILTERS, listChats, type ChatFilter } from '@/lib/wa/chats'

const PAGE = 50

// ?filter= ?q= ?offset= ?lead_id= · ?scope=all and ?archived=true are admin only.
export async function GET(req: NextRequest): Promise<NextResponse> {
  const { profile, error } = await requireAuth(req)
  if (error) return error

  const p = req.nextUrl.searchParams
  const leadId = p.get('lead_id') ?? undefined
  if (leadId && !isUuid(leadId)) return NextResponse.json({ error: 'Invalid lead_id' }, { status: 422 })
  const isAdmin = profile.role === 'admin'
  const archived = isAdmin && p.get('archived') === 'true'
  const everyone = isAdmin && (archived || Boolean(leadId) || p.get('scope') === 'all')
  const filter = CHAT_FILTERS.find((f) => f === p.get('filter')) as ChatFilter | undefined
  const offset = Math.max(Number.parseInt(p.get('offset') ?? '0', 10) || 0, 0)

  const rows = await withUser(profile.id, (tx) => listChats(tx, {
    filter, archived, leadId, offset,
    search: p.get('q') ?? '',
    ownerId: everyone ? undefined : profile.id,
    limit: PAGE + 1,
  }))
  return NextResponse.json({ chats: rows.slice(0, PAGE), has_more: rows.length > PAGE })
}
