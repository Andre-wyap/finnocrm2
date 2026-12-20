'use client'

import { useCallback, useEffect, useState } from 'react'
import { Trash2 } from 'lucide-react'
import { apiFetch } from '@/lib/api/client'
import { ChatThread } from '@/components/wa/ChatThread'
import { DeleteChatsDialog } from '@/components/wa/DeleteChatsDialog'
import { chatTitle } from '@/components/wa/Inbox'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Dialog } from '@/components/ui/dialog'
import type { WaChat } from '@/types'

const dateOf = (iso: string) =>
  new Date(iso).toLocaleDateString('en-MY', { timeZone: 'Asia/Kuala_Lumpur', day: 'numeric', month: 'short', year: 'numeric' })

/** Chats of users who were deactivated or deleted. Admin only. */
export function ChatArchive() {
  const [chats, setChats] = useState<WaChat[] | null>(null)
  const [hasMore, setHasMore] = useState(false)
  const [picked, setPicked] = useState<Set<string>>(new Set())
  const [viewing, setViewing] = useState<WaChat | null>(null)
  const [confirming, setConfirming] = useState(false)
  const [error, setError] = useState('')

  const load = useCallback(async (offset = 0) => {
    const res = await apiFetch(`/api/wa/chats?archived=true&offset=${offset}`).catch(() => null)
    if (!res?.ok) {
      setError('Couldn’t load the archive. Please reload the page.')
      return
    }
    const data = await res.json() as { chats: WaChat[]; has_more: boolean }
    setError('')
    setChats((old) => (offset ? [...(old ?? []), ...data.chats] : data.chats))
    setHasMore(data.has_more)
  }, [])
  useEffect(() => {
     
    load()
  }, [load])

  if (error) return <Card className="py-12 text-center text-sm text-red-500">{error}</Card>
  if (!chats) return <Card className="py-12 text-center text-sm text-text-secondary">Loading…</Card>
  if (chats.length === 0) {
    return (
      <Card className="py-12 text-center">
        <p className="font-medium text-text-primary">The archive is empty</p>
        <p className="mt-1 text-sm text-text-secondary">When you deactivate or delete a user, their chats move here.</p>
      </Card>
    )
  }

  const allPicked = chats.every((chat) => picked.has(chat.id))
  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-3">
        <p className="text-sm text-text-secondary">{picked.size > 0 ? `${picked.size} selected` : 'Chats of removed users'}</p>
        <Button size="sm" variant="outline" disabled={picked.size === 0} onClick={() => setConfirming(true)}>
          <Trash2 size={14} /> Delete Selected
        </Button>
      </div>
      <Card className="overflow-x-auto p-0">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-border bg-surface-subtle text-left text-xs font-semibold uppercase tracking-wide text-text-secondary">
              <th className="w-10 px-5 py-3">
                <input
                  type="checkbox"
                  aria-label="Select all"
                  checked={allPicked}
                  onChange={() => setPicked(allPicked ? new Set() : new Set(chats.map((chat) => chat.id)))}
                />
              </th>
              <th className="px-5 py-3">Client</th>
              <th className="px-5 py-3">Number</th>
              <th className="px-5 py-3">User</th>
              <th className="px-5 py-3">Archived</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {chats.map((chat) => (
              <tr key={chat.id} className="hover:bg-surface-subtle">
                <td className="px-5 py-3">
                  <input
                    type="checkbox"
                    aria-label={`Select ${chatTitle(chat)}`}
                    checked={picked.has(chat.id)}
                    onChange={() => setPicked((old) => {
                      const next = new Set(old)
                      if (!next.delete(chat.id)) next.add(chat.id)
                      return next
                    })}
                  />
                </td>
                <td className="px-5 py-3">
                  <button onClick={() => setViewing(chat)} className="font-medium text-finno-500 hover:underline">
                    {chatTitle(chat)}
                  </button>
                </td>
                <td className="px-5 py-3 font-mono text-text-secondary">{chat.phone ? `+${chat.phone}` : '—'}</td>
                <td className="px-5 py-3 text-text-secondary">{chat.owner_name}</td>
                <td className="px-5 py-3 text-text-secondary">{chat.archived_at && dateOf(chat.archived_at)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>
      {hasMore && (
        <div className="text-center">
          <Button size="sm" variant="ghost" onClick={() => load(chats.length)}>Show More</Button>
        </div>
      )}

      <Dialog open={viewing !== null} onClose={() => setViewing(null)} title={viewing ? chatTitle(viewing) : ''}>
        {viewing && <ChatThread key={viewing.id} chatId={viewing.id} className="-mx-6 -my-5 h-[60vh]" />}
      </Dialog>
      <DeleteChatsDialog
        open={confirming}
        chatIds={[...picked]}
        onClose={() => setConfirming(false)}
        onDeleted={() => { setConfirming(false); setPicked(new Set()); load() }}
      />
    </div>
  )
}
