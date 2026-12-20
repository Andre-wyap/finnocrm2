'use client'

import { useState } from 'react'
import { apiFetch } from '@/lib/api/client'
import { Button } from '@/components/ui/button'
import { Dialog } from '@/components/ui/dialog'

interface DeleteChatsDialogProps {
  open: boolean
  chatIds: string[]
  onClose: () => void
  onDeleted: () => void
}

export function DeleteChatsDialog({ open, chatIds, onClose, onDeleted }: DeleteChatsDialogProps) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const many = chatIds.length > 1

  async function remove() {
    setBusy(true)
    setError('')
    const res = await apiFetch('/api/admin/wa/chats', {
      method: 'DELETE',
      body: JSON.stringify({ chat_ids: chatIds }),
    }).catch(() => null)
    setBusy(false)
    if (res?.ok) onDeleted()
    else setError('Not deleted. Please try again.')
  }

  return (
    <Dialog open={open} onClose={onClose} title={many ? `Delete ${chatIds.length} Chats?` : 'Delete This Chat?'}>
      <div className="space-y-4">
        <p className="text-sm text-text-secondary">
          This removes {many ? 'these chats and all their' : 'the chat and all its'} messages from the CRM.
          It can’t be undone. The lead and the messages on the phone stay as they are.
        </p>
        {error && <p role="alert" className="text-sm text-red-500">{error}</p>}
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose} disabled={busy}>Cancel</Button>
          <Button onClick={remove} loading={busy} className="bg-red-600 hover:bg-red-700">Delete</Button>
        </div>
      </div>
    </Dialog>
  )
}
