import type { Metadata } from 'next'
import { headers } from 'next/headers'
import { Inter, Geist_Mono } from 'next/font/google'
import localFont from 'next/font/local'
import { ThemeProvider } from 'next-themes'
import AuthHeader from '@/components/AuthHeader'
import SkipLink from '@/components/SkipLink'
import { PreferencesProvider } from '@/lib/preferences'
import { Toaster } from '@/components/9ui/ui/sonner'
import './globals.css'
import { Analytics } from '@vercel/analytics/next'

// Per-request CSP nonces and authenticated headers require dynamic rendering.
export const dynamic = 'force-dynamic'

export const metadata: Metadata = {
  title: 'CoachXYZ | AI Sports Form Analysis',
  description:
    'Upload training footage and get timestamped, criterion-level feedback, correction cues, and annotated video.',
  openGraph: {
    title: 'CoachXYZ',
    description: 'AI-powered sports video analysis for coaches.',
    type: 'website',
  },
}

const inter = Inter({
  subsets: ['latin'],
  // Real italic face — the marketing blockquote renders italic; loading the
  // style keeps it from being browser-synthesized (better-typography).
  style: ['normal', 'italic'],
  weight: ['400', '500', '600', '700'],
  variable: '--font-inter',
  display: 'swap',
})

const geistMono = Geist_Mono({
  subsets: ['latin'],
  weight: ['400', '500'],
  variable: '--font-geist-mono',
  display: 'swap',
})

// Google Fonts Latin WOFF2, with the ELSH axis preserved. See fonts/OFL-Geist-Pixel.txt.
const geistPixelCircle = localFont({
  src: './fonts/geist-pixel-latin.woff2',
  weight: '400',
  variable: '--font-geist-pixel',
  adjustFontFallback: false,
  display: 'swap',
})

export default async function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode
}>) {
  // proxy.ts stamps every document request with a fresh CSP nonce. next-themes
  // renders its own inline pre-hydration script, so it needs the nonce too.
  const nonce = (await headers()).get('x-nonce') ?? undefined

  return (
    <html
      lang="en"
      data-scroll-behavior="smooth"
      suppressHydrationWarning
      className={`${inter.variable} ${geistMono.variable} ${geistPixelCircle.variable}`}
    >
      <body className="min-h-screen antialiased bg-background text-foreground">
        <Analytics />
        <ThemeProvider attribute="class" defaultTheme="system" enableSystem nonce={nonce}>
          <PreferencesProvider>
            <AuthHeader />
            <SkipLink />
            <div className="root">{children}</div>
            <Toaster position="bottom-right" richColors />
          </PreferencesProvider>
        </ThemeProvider>
      </body>
    </html>
  )
}
