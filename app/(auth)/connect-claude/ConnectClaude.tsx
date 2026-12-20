'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { signOut } from 'firebase/auth'
import { auth } from '@/lib/firebase/client'
import { apiFetch } from '@/lib/api/client'
import { useAuth } from '@/lib/auth/context'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'

export function ConnectClaude({ params, problem }: { params: Record<string, string>; problem: string | null }) {
  const router = useRouter()
  const { user, profile, loading } = useAuth()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const signIn = () =>
    router.push(`/login?next=${encodeURIComponent(`/connect-claude?${new URLSearchParams(params)}`)}`)

  async function allow() {
    setBusy(true)
    setError('')
    const res = await apiFetch('/api/connector/authorize', { method: 'POST', body: JSON.stringify(params) })
      .catch(() => null)
    const data = await res?.json().catch(() => null)
    if (res?.ok && data?.redirect) {
      window.location.assign(data.redirect)
      return
    }
    setError(data?.error ?? 'Something went wrong. Please try again.')
    setBusy(false)
  }

  function deny() {
    const target = new URL(params.redirect_uri)
    target.searchParams.set('error', 'access_denied')
    if (params.state) target.searchParams.set('state', params.state)
    window.location.assign(target)
  }

  return (
    <div className="flex min-h-screen items-center justify-center bg-surface-subtle px-4">
      <div className="w-full max-w-sm">
        <p className="mb-8 text-center text-3xl font-extrabold tracking-tight text-finno-500">FINNO.</p>
        <Card>
          <CardContent>
            <h1 className="mb-3 text-xl font-bold text-text-primary">Connect Claude</h1>
            {problem ? (
              <p role="alert" className="text-sm text-text-secondary">
                {problem} Add the connector again in Claude.
              </p>
            ) : loading ? (
              <p className="text-sm text-text-secondary">Loading…</p>
            ) : !user || !profile ? (
              <div className="space-y-5">
                <p className="text-sm text-text-secondary">Sign in to the CRM to connect Claude to your account.</p>
                <Button className="w-full" onClick={signIn}>Sign In</Button>
              </div>
            ) : (
              <div className="space-y-5 text-sm text-text-secondary">
                <div className="space-y-3">
                  <p>
                    Claude will work in the CRM as{' '}
                    <span className="font-semibold text-text-primary">{profile.full_name}</span>. It can:
                  </p>
                  <ul className="list-disc space-y-1 pl-5">
                    <li>read {profile.role === 'admin' ? 'everyone’s' : 'your'} WhatsApp chats and leads</li>
                    <li>match chats to leads</li>
                    <li>add, update and assign leads, as far as your own role allows</li>
                    <li>send WhatsApp replies from your number when you ask it to</li>
                  </ul>
                  <p className="font-medium text-text-primary">It can’t delete anything.</p>
                </div>
                {error && <p role="alert" className="text-red-500">{error}</p>}
                <div className="flex gap-3">
                  <Button className="flex-1" loading={busy} onClick={allow}>Allow</Button>
                  <Button className="flex-1" variant="outline" disabled={busy} onClick={deny}>Cancel</Button>
                </div>
                <p className="text-xs">
                  You’ll go back to {new URL(params.redirect_uri).host}.{' '}
                  <button type="button" className="text-finno-500 hover:underline" onClick={() => signOut(auth)}>
                    Use another account
                  </button>
                </p>
              </div>
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  )
}
