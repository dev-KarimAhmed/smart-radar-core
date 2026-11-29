import type { Metadata, Viewport } from 'next';
import type { ReactNode } from 'react';
import { getTranslations } from 'next-intl/server';
import { Geist, Geist_Mono, Almarai } from 'next/font/google';
import './globals.css';
import { Providers } from './providers';

const geistSans = Geist({
  variable: '--font-geist-sans',
  subsets: ['latin'],
});

const geistMono = Geist_Mono({
  variable: '--font-geist-mono',
  subsets: ['latin'],
});

const almarai = Almarai({
  variable: '--font-almarai',
  subsets: ['arabic'],
  weight: ['300', '400', '700', '800'],
});

const styles = {
  root: "",
} as const;


function resolveProductionMetadataOrigin(): string {
  const candidates = [
    process.env.NEXT_PUBLIC_APP_URL,
    process.env.APP_URL,
    process.env.NEXT_PUBLIC_SITE_URL,
    process.env.RAILWAY_PUBLIC_DOMAIN ? `https://${process.env.RAILWAY_PUBLIC_DOMAIN}` : undefined,
  ];
  for (const raw of candidates) {
    const val = (raw || '').trim();
    if (!val) continue;
    try {
      const url = new URL(/^https?:\/\//i.test(val) ? val : `https://${val}`);
      if (!url.hostname.includes('localhost') && url.hostname !== '127.0.0.1') {
        return url.origin;
      }
    } catch {}
  }
  return 'https://bynkcom.com';
}

export async function generateMetadata(): Promise<Metadata> {
  const tAuto = await getTranslations();
  const origin = resolveProductionMetadataOrigin();
  return {
    metadataBase: new URL(origin),
    title: tAuto('appTitle'),
    description: tAuto('appDescription'),
    manifest: '/manifest.json',
    icons: {
      icon: [
        { url: '/icons/logo-square.png?v=3', sizes: '256x256', type: 'image/png' },
        { url: '/icons/logo-header.png?v=3', sizes: 'any', type: 'image/png' },
      ],
      apple: '/icons/logo-square.png?v=3',
      shortcut: '/icons/logo-square.png?v=3',
    },
    openGraph: {
      title: tAuto('appTitle'),
      description: tAuto('appDescription'),
      images: [
        {
          url: '/icons/logo-header.png',
          width: 512,
          height: 512,
          alt: 'Radar',
        },
      ],
    },
    appleWebApp: {
      capable: true,
      statusBarStyle: 'black-translucent',
      title: 'Radar',
    },
  };
}

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  themeColor: '#0A0F1D',
};

export default function RootLayout({
  children,
}: Readonly<{
  children: ReactNode;
}>) {
  const themeInitScript = `(function(){try{var t=localStorage.getItem('radar_theme')==='light'?'light':'dark';var r=document.documentElement;r.setAttribute('data-theme',t);r.classList.remove('dark','light');r.classList.add(t);r.style.colorScheme=t;}catch(e){}})();`;

  return (
    <html
      lang="ar"
      dir="rtl"
      data-theme="dark"
      className={`${geistSans.variable} ${geistMono.variable} ${almarai.variable} dark`}
      suppressHydrationWarning
    >
      <head>
        <script dangerouslySetInnerHTML={{ __html: themeInitScript }} />
      </head>
      <body
        suppressHydrationWarning
        style={{
          margin: 0,
          minHeight: '100vh',
          width: '100%',
          overflowX: 'hidden',
          background: 'var(--app-bg)',
          color: 'var(--app-fg)',
        }}
      >
        <div
          style={{
            minHeight: '100vh',
            width: '100%',
            background: 'var(--app-bg)',
          }}
        >
          <Providers>
            {children}
          </Providers>
        </div>
      </body>
    </html>
  );
}
