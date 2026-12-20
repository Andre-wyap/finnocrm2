'use client'

import { Suspense } from 'react'
import { useSearchParams } from 'next/navigation'
import { useAuth } from '@/lib/auth/context'
import { Inbox } from '@/components/wa/Inbox'

function WhatsAppInbox() {
  const { profile } = useAuth()
  const chat = useSearchParams().get('chat') ?? undefined
  const isAdmin = profile?.role === 'admin'
  if (!profile || (!isAdmin && !profile.wa_inbox_enabled)) {
    return (
      <div className="py-24 text-center text-text-secondary">
        The WhatsApp inbox isn’t turned on for your account. Ask an admin to turn it on.
      </div>
    )
  }
  return <Inbox myId={profile.id} isAdmin={isAdmin} hasInbox={Boolean(profile.wa_inbox_enabled)} openChatId={chat} />
}

export default function WhatsAppPage() {
  return <Suspense><WhatsAppInbox /></Suspense>
}
