import { BRAND } from '@aetherpay/core/brand';
import type { Metadata, Viewport } from 'next';
import { Geist, Geist_Mono, Newsreader } from 'next/font/google';
import { OfflinePage } from '@/components/install-app';
import './globals.css';

// Downloaded when the site is built and served from our own address.
const sans = Geist({ subsets: ['latin'], variable: '--font-geist' });
const mono = Geist_Mono({ subsets: ['latin'], variable: '--font-geist-mono', preload: false });
const display = Newsreader({
  subsets: ['latin'],
  variable: '--font-newsreader',
  axes: ['opsz'],
  style: 'normal',
});

const DESCRIPTION =
  'AI skills tested before you pay. Connect Claude with one link and use every skill, or sell your own and keep 85% of each sale.';

export const metadata: Metadata = {
  metadataBase: new URL('https://privex.world'),
  title: { default: `${BRAND}: AI skills, tested before you pay`, template: `%s · ${BRAND}` },
  description: DESCRIPTION,
  openGraph: {
    type: 'website',
    siteName: BRAND,
    title: 'AI skills, tested before you pay',
    description: DESCRIPTION,
    images: [{ url: '/art/share.jpg', width: 1200, height: 630 }],
  },
  twitter: { card: 'summary_large_image', images: ['/art/share.jpg'] },
  // Opened from an iPhone's home screen: no Safari bars, and this name under the icon.
  appleWebApp: { capable: true, title: 'Privex', statusBarStyle: 'black' },
  // Numbers here are amounts and addresses, never phone numbers.
  formatDetection: { telephone: false },
};

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  // Draw behind the iPhone's notch and home bar; the app frame adds the space back.
  viewportFit: 'cover',
  themeColor: '#05090b',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${sans.variable} ${mono.variable} ${display.variable}`}>
      <body className="min-h-screen antialiased">
        {children}
        <OfflinePage />
      </body>
    </html>
  );
}
