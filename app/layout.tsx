import type { Metadata, Viewport } from 'next'
import './globals.css'
import { GlobalRouteTransition } from '@/components/GlobalRouteTransition'

export const metadata: Metadata = {
  title: 'HiComu',
  description: 'say Hi to the Space yourself.',
  appleWebApp: {
    capable: true,
    title: 'HiComu',
    statusBarStyle: 'black-translucent',
  },
}

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  viewportFit: 'cover',
  themeColor: [
    { media: '(prefers-color-scheme: light)', color: '#f6f4ef' },
    { media: '(prefers-color-scheme: dark)', color: '#141413' },
  ],
}

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="zh-CN">
      <head>
        {/* Unicode-range chunked open-source handwritten & editorial serif webfonts (graceful local fallbacks) */}
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="anonymous" />
        <link
          rel="stylesheet"
          href="https://cdn.jsdelivr.net/npm/lxgw-wenkai-webfont@1.7.0/style.css"
        />
        <link
          rel="stylesheet"
          href="https://fonts.googleapis.com/css2?family=Ma+Shan+Zheng&family=Noto+Serif+SC:wght@400;500;600;700&family=Zhi+Mang+Xing&display=swap"
        />
        <link
          rel="stylesheet"
          href="https://fonts.googleapis.com/css2?family=Caveat:wght@600&family=Cormorant+Garamond:ital,wght@0,600;1,600&family=Dancing+Script:wght@600&family=Fraunces:opsz,wght@9..144,600&family=JetBrains+Mono:wght@500&family=Pixelify+Sans:wght@600&family=Playfair+Display:ital,wght@0,600;1,600&family=Poiret+One&family=Press+Start+2P&family=Space+Grotesk:wght@600&display=swap&text=Hicomu"
        />
      </head>
      <body>
        <GlobalRouteTransition />
        {children}
      </body>
    </html>
  )
}
