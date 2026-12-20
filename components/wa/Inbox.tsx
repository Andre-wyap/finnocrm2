'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { ArrowLeft, Search, Trash2 } from 'lucide-react'
import { apiFetch } from '@/lib/api/client'
import { ChatLeadPanel } from '@/components/wa/ChatLeadPanel'
import { ChatThread, mediaLabel } from '@/components/wa/ChatThread'
import { DeleteChatsDialog } from '@/components/wa/DeleteChatsDialog'
import { StatusBadge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import type { WaChat } from '@/types'

const REFRESH_MS = 10_000
const FILTERS = { all: 'All', needs_reply: 'Needs Reply', unmatched: 'Not Linked' } as const
type Filter = keyof typeof FILTERS

export const chatTitle = (chat: WaChat) =>
  chat.lead_name ?? chat.contact_name ?? (chat.phone ? `+${chat.phone}` : 'Hidden number')

function lastTime(chat: WaChat): string {
  const last = [chat.last_in_at, chat.last_out_at].filter(Boolean).sort().at(-1)
  if (!last) return ''
  const zone = { timeZone: 'Asia/Kuala_Lumpur' }
  const date = new Date(last)
  const sameDay = date.toLocaleDateString('en-MY', zone) === new Date().toLocaleDateString('en-MY', zone)
  return sameDay
    ? date.toLocaleTimeString('en-MY', { ...zone, hour: 'numeric', minute: '2-digit' })
    : date.toLocaleDateString('en-MY', { ...zone, day: 'numeric', month: 'short' })
}

interface InboxProps {
  myId: string
  isAdmin: boolean
  /** The viewer has an inbox of their own. An admin without one can only read. */
  hasInbox: boolean
  openChatId?: string
}

export function Inbox({ myId, isAdmin, hasInbox, openChatId }: InboxProps) {
  const [chats, setChats] = useState<WaChat[] | null>(null)
  const [hasMore, setHasMore] = useState(false)
  const [pages, setPages] = useState(1)
  const [filter, setFilter] = useState<Filter>('all')
  const [everyone, setEveryone] = useState(isAdmin && !hasInbox)
  const [search, setSearch] = useState('')
  const [query, setQuery] = useState('')
  const [selectedId, setSelectedId] = useState<string | null>(openChatId ?? null)
  const [selected, setSelected] = useState<WaChat | null>(null)
  const [deleting, setDeleting] = useState(false)
  const [failed, setFailed] = useState(false)
  const latest = useRef(0)

  useEffect(() => {
    const timer = setTimeout(() => { setQuery(search.trim()); setPages(1) }, 300)
    return () => clearTimeout(timer)
  }, [search])

  const load = useCallback(async () => {
    const turn = ++latest.current
    const params = new URLSearchParams({ filter, q: query, scope: everyone ? 'all' : 'mine' })
    try {
      const results = await Promise.all(Array.from({ length: pages }, async (_, page) => {
        const res = await apiFetch(`/api/wa/chats?${params}&offset=${page * 50}`)
        if (!res.ok) throw new Error()
        return await res.json() as { chats: WaChat[]; has_more: boolean }
      }))
      if (turn !== latest.current) return
      // A chat can move between pages while they load.
      setChats([...new Map(results.flatMap((r) => r.chats).map((chat) => [chat.id, chat])).values()])
      setHasMore(results.at(-1)!.has_more)
      setFailed(false)
    } catch {
      if (turn === latest.current) setFailed(true)
    }
  }, [filter, query, everyone, pages])

  useEffect(() => {
     
    load()
    const timer = setInterval(() => { if (!document.hidden) load() }, REFRESH_MS)
    return () => clearInterval(timer)
  }, [load])

  function open(id: string | null) {
    setSelectedId(id)
    setSelected(null)
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-bold text-text-primary">WhatsApp</h1>
        {isAdmin && hasInbox && (
          <div className="flex rounded-button border border-border bg-surface-base p-0.5" role="group" aria-label="Whose chats">
            {[false, true].map((all) => (
              <button
                key={String(all)}
                aria-pressed={everyone === all}
                onClick={() => { setEveryone(all); setPages(1); setChats(null); open(null) }}
                className={cn(
                  'rounded-[6px] px-3 py-1.5 text-sm font-semibold transition-colors',
                  everyone === all ? 'bg-finno-500 text-white' : 'text-text-secondary hover:text-text-primary'
                )}
              >
                {all ? 'Everyone’s Chats' : 'My Chats'}
              </button>
            ))}
          </div>
        )}
      </div>

      <div className="flex h-[calc(100dvh-13rem)] min-h-[28rem] sm:h-[calc(100dvh-10.5rem)] overflow-hidden rounded-card border border-border bg-surface-base">
        {/* Chat list */}
        <section
          aria-label="Chats"
          className={cn('w-full shrink-0 flex-col border-border md:flex md:w-80 md:border-r', selectedId ? 'hidden' : 'flex')}
        >
          <div className="space-y-3 border-b border-border p-3">
            <div className="relative">
              <Search size={15} aria-hidden className="absolute left-3 top-1/2 -translate-y-1/2 text-text-secondary" />
              <input
                type="search"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                aria-label="Search chats"
                placeholder="Search name or number"
                className="h-10 w-full rounded-button border border-border bg-surface-base pl-9 pr-3 text-sm text-text-primary placeholder:text-text-secondary focus:border-finno-500 focus:outline-none focus:ring-3 focus:ring-finno-500/15"
              />
            </div>
            <div className="flex gap-1" role="group" aria-label="Filter chats">
              {(Object.keys(FILTERS) as Filter[]).map((key) => (
                <button
                  key={key}
                  aria-pressed={filter === key}
                  onClick={() => { setFilter(key); setPages(1) }}
                  className={cn(
                    'rounded-pill px-2.5 py-1 text-xs font-semibold transition-colors',
                    filter === key ? 'bg-finno-500 text-white' : 'bg-gray-100 text-text-secondary hover:bg-gray-200'
                  )}
                >
                  {FILTERS[key]}
                </button>
              ))}
            </div>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto">
            {failed && <p role="status" className="px-4 py-3 text-sm text-amber-700">Couldn’t refresh. Trying again…</p>}
            {chats === null && !failed && <p className="px-4 py-8 text-center text-sm text-text-secondary">Loading…</p>}
            {chats?.length === 0 && (
              <p className="px-4 py-8 text-center text-sm text-text-secondary">
                {query || filter !== 'all' ? 'No chats match.' : 'No chats yet. New WhatsApp messages will show here.'}
              </p>
            )}
            <ul>
              {chats?.map((chat) => (
                <li key={chat.id}>
                  <button
                    onClick={() => open(chat.id)}
                    aria-current={chat.id === selectedId}
                    className={cn(
                      'w-full border-b border-border px-4 py-3 text-left transition-colors',
                      chat.id === selectedId ? 'bg-finno-500/8' : 'hover:bg-surface-subtle'
                    )}
                  >
                    <span className="flex items-baseline justify-between gap-2">
                      <span className="truncate text-sm font-semibold text-text-primary">{chatTitle(chat)}</span>
                      <span className="shrink-0 text-xs text-text-secondary">{lastTime(chat)}</span>
                    </span>
                    <span className="mt-0.5 block truncate text-sm text-text-secondary">
                      {chat.last_direction === 'out' && `${everyone ? chat.owner_name : 'You'}: `}
                      {chat.last_body ?? (chat.last_media_type ? mediaLabel(chat.last_media_type) : '')}
                    </span>
                    <span className="mt-1.5 flex flex-wrap items-center gap-1.5">
                      {chat.needs_reply && (
                        <span className="rounded-pill bg-amber-100 px-2 py-0.5 text-xs font-semibold text-amber-800">Needs reply</span>
                      )}
                      {chat.lead_status && <StatusBadge status={chat.lead_status} />}
                      {everyone && <span className="text-xs text-text-secondary">{chat.owner_name}</span>}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
            {hasMore && (
              <div className="p-3 text-center">
                <Button size="sm" variant="ghost" onClick={() => setPages((n) => n + 1)}>Show More</Button>
              </div>
            )}
          </div>
        </section>

        {/* Conversation */}
        {selectedId ? (
          <section aria-label="Conversation" className="flex min-w-0 flex-1 flex-col">
            <header className="flex items-center gap-2 border-b border-border px-3 py-2.5">
              <button
                onClick={() => open(null)}
                aria-label="Back to chats"
                className="rounded-button p-1.5 text-text-secondary hover:bg-black/5 md:hidden"
              >
                <ArrowLeft size={18} />
              </button>
              <div className="min-w-0 flex-1">
                <h2 className="truncate text-sm font-bold text-text-primary">{selected ? chatTitle(selected) : ' '}</h2>
                <p className="truncate text-xs text-text-secondary">
                  {selected && (selected.phone ? `+${selected.phone}` : 'WhatsApp hides this number')}
                  {selected && selected.owner_profile_id !== myId && ` · ${selected.owner_name}’s number`}
                </p>
              </div>
              {isAdmin && selected && (
                <button
                  onClick={() => setDeleting(true)}
                  aria-label="Delete chat"
                  title="Delete chat"
                  className="rounded-button p-2 text-text-secondary transition-colors hover:bg-red-50 hover:text-red-600"
                >
                  <Trash2 size={16} />
                </button>
              )}
            </header>
            {selected && (
              <details className="border-b border-border px-4 py-2.5 xl:hidden">
                <summary className="cursor-pointer text-sm font-semibold text-finno-500">Lead Details</summary>
                <div className="max-h-[45vh] overflow-y-auto pt-3">
                  <ChatLeadPanel chat={selected} canLink={isAdmin || selected.owner_profile_id === myId} onChange={load} />
                </div>
              </details>
            )}
            <ChatThread key={selectedId} chatId={selectedId} myId={myId} onChat={setSelected} onSent={load} className="flex-1" />
          </section>
        ) : (
          <div className="hidden flex-1 items-center justify-center text-sm text-text-secondary md:flex">
            Choose a chat to read it.
          </div>
        )}

        {/* Lead */}
        {selected && (
          <aside aria-label="Lead" className="hidden w-72 shrink-0 overflow-y-auto border-l border-border p-4 xl:block">
            <ChatLeadPanel chat={selected} canLink={isAdmin || selected.owner_profile_id === myId} onChange={load} />
          </aside>
        )}
      </div>

      {selected && (
        <DeleteChatsDialog
          open={deleting}
          chatIds={[selected.id]}
          onClose={() => setDeleting(false)}
          onDeleted={() => { setDeleting(false); open(null); load() }}
        />
      )}
    </div>
  )
}
