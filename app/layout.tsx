import type { Metadata } from 'next'
import localFont from 'next/font/local'
import Providers from '@/components/auth-provider'
import './globals.css'

// Fonts are kept in app/fonts rather than fetched from Google at build time:
// Google changed its file links and that broke the production (webpack) build.
const jakarta = localFont({
  src: './fonts/plus-jakarta-sans-latin-wght-normal.woff2',
  variable: '--font-jakarta',
  weight: '200 800',
  display: 'swap',
})

const jetbrains = localFont({
  src: './fonts/jetbrains-mono-latin-wght-normal.woff2',
  variable: '--font-jetbrains',
  weight: '100 800',
  display: 'swap',
})

export const metadata: Metadata = {
  title: 'FINNO. CRM',
  description: 'Simple, sustainable, and stress-free insurance management.',
}

// Render every route per-request so its HTML is served with `no-store` instead
// of the one-year `s-maxage` that Next.js stamps on statically prerendered
// pages. On a self-hosted CDN (Hostinger LiteSpeed) that long-lived HTML
// outlives each rebuild and keeps pointing at hashed CSS/JS filenames the new
// build has deleted — which loads the app with no styling. This CRM is fully
// auth-gated, so there is nothing to gain from caching these shells.
export const dynamic = 'force-dynamic'

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode
}>) {
  return (
    <html lang="en" className={`${jakarta.variable} ${jetbrains.variable} h-full antialiased`}>
      <body className="min-h-full flex flex-col">
          <Providers>{children}</Providers>
        </body>
    </html>
  )
}
