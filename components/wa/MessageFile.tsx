'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { FileText, Image as ImageIcon, Mic } from 'lucide-react'
import { apiFetch } from '@/lib/api/client'
import { VIEWABLE } from '@/lib/wa/viewable'
import type { WaChatMessage } from '@/types'

const NOTES: Record<string, string> = {
  pending: 'saving…',
  too_large: 'too large to save, open WhatsApp to view',
  failed: 'no longer available from WhatsApp',
}

/** A photo, voice note or file in a chat. Photos show by themselves; the rest open on tap. */
export function MessageFile({ message, label }: { message: WaChatMessage; label: string }) {
  const { id, file_status: status, file_mime: mime, file_name: name } = message
  const [url, setUrl] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const made = useRef<string | null>(null)
  useEffect(() => () => { if (made.current) URL.revokeObjectURL(made.current) }, [])

  const load = useCallback(async (): Promise<string | null> => {
    if (made.current) return made.current
    setBusy(true)
    const res = await apiFetch(`/api/wa/messages/${id}/file`).catch(() => null)
    const blob = res?.ok ? await res.blob().catch(() => null) : null
    setBusy(false)
    setFailed(!blob)
    if (!blob) return null
    made.current = URL.createObjectURL(blob)
    setUrl(made.current)
    return made.current
  }, [id])

  const saved = status === 'saved'
  const isImage = saved && mime?.startsWith('image/') === true && VIEWABLE.test(mime)
  useEffect(() => {
     
    if (isImage) load()
  }, [isImage, load])

  if (!saved) {
    return (
      <p className="text-xs font-semibold text-text-secondary">
        {label} · {status ? NOTES[status] : 'open WhatsApp to view'}
      </p>
    )
  }

  const isAudio = mime?.startsWith('audio/') === true
  if (isImage && url) {
    return (
      <a href={url} target="_blank" rel="noopener" aria-label={`Open ${label.toLowerCase()}`}>
        {/* A private file held in the browser, so next/image can't help. */}
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={url} alt={label} className="max-h-72 max-w-full rounded-button" />
      </a>
    )
  }
  if (isAudio && url) return <audio src={url} controls autoPlay className="w-64 max-w-full" />

  async function open() {
    if (isImage || isAudio) return void load()
    const viewable = VIEWABLE.test(mime ?? '')
    // Opened before the download, or the browser treats it as a pop-up.
    const tab = viewable ? window.open('', '_blank') : null
    const file = await load()
    if (!file) return tab?.close()
    if (tab) tab.location.href = file
    else {
      const link = document.createElement('a')
      link.href = file
      link.download = name ?? 'file'
      link.click()
    }
  }

  const Icon = isImage ? ImageIcon : isAudio ? Mic : FileText
  return (
    <button
      type="button"
      disabled={busy}
      onClick={open}
      className="flex items-center gap-1.5 py-1 text-left text-sm font-semibold text-finno-500 hover:underline"
    >
      <Icon size={15} className="shrink-0" aria-hidden />
      {busy ? 'Loading…' : failed ? 'Couldn’t open it. Try again' : isAudio ? 'Play Voice Note' : isImage ? 'Show Photo' : 'Open File'}
    </button>
  )
}
