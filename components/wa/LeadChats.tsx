'use client'

import Link from 'next/link'
import { useEffect, useState } from 'react'
import { MessageCircle } from 'lucide-react'
import { apiFetch } from '@/lib/api/client'
import { ChatThread } from '@/components/wa/ChatThread'
import type { WaChat } from '@/types'

/** The lead's WhatsApp chat on the lead card. Shows nothing if the viewer has no chat with them. */
export function LeadChats({ leadId }: { leadId: string }) {
  const [chats, setChats] = useState<WaChat[]>([])

  useEffect(() => {
    let current = true
    apiFetch(`/api/wa/chats?lead_id=${leadId}`)
      .then(async (res) => { if (res.ok && current) setChats((await res.json()).chats) })
      .catch(() => {})
    return () => { current = false }
  }, [leadId])

  return chats.map((chat) => (
    <section key={chat.id} className="overflow-hidden rounded-card border border-border bg-surface-base">
      <div className="flex items-center justify-between gap-3 px-4 py-3">
        <h3 className="flex items-center gap-2 text-sm font-semibold text-text-primary">
          <MessageCircle size={16} className="text-teal-600" aria-hidden />
          WhatsApp with {chat.owner_name}
        </h3>
        <Link href={`/whatsapp?chat=${chat.id}`} className="text-sm font-semibold text-finno-500 hover:underline">
          Open Chat
        </Link>
      </div>
      <ChatThread chatId={chat.id} className="h-80 border-t border-border" />
    </section>
  ))
}
