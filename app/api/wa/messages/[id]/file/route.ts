import { NextRequest, NextResponse } from 'next/server'
import { requireAuth } from '@/lib/auth/admin-guard'
import { withUser } from '@/lib/db/rls'
import { isUuid } from '@/lib/validation'
import { VIEWABLE } from '@/lib/wa/viewable'

/** A saved photo, voice note or file. RLS allows only the number's own user and admins. */
export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }): Promise<NextResponse> {
  const { profile, error } = await requireAuth(req)
  if (error) return error
  const { id } = await params
  const [file] = isUuid(id)
    ? await withUser(profile.id, (tx) => tx<{ data: Buffer; mime_type: string | null }[]>`
        SELECT data, mime_type FROM wa_message_files WHERE message_id = ${id}::uuid AND status = 'saved'
      `)
    : []
  if (!file) return NextResponse.json({ error: 'File not found' }, { status: 404 })
  return new NextResponse(new Uint8Array(file.data), {
    headers: {
      // Clients choose what they send, so anything a browser could run is only ever a download.
      'Content-Type': VIEWABLE.test(file.mime_type ?? '') ? file.mime_type! : 'application/octet-stream',
      'Content-Disposition': 'attachment',
      'Content-Security-Policy': "default-src 'none'; sandbox",
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'private, no-store',
    },
  })
}
