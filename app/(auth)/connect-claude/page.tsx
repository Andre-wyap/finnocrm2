import { headers } from 'next/headers'
import { appOrigin, authorizeProblem } from '@/lib/connector/oauth'
import { ConnectClaude } from './ConnectClaude'

export default async function ConnectClaudePage({ searchParams }: {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  const params = Object.fromEntries(
    Object.entries(await searchParams).filter((entry): entry is [string, string] => typeof entry[1] === 'string')
  )
  const origin = appOrigin(`https://${(await headers()).get('host')}`)
  return <ConnectClaude params={params} problem={authorizeProblem(params, origin)} />
}
