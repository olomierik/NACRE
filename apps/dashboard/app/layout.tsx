import { BRAND } from '@aetherpay/core/brand';
import type { Metadata, Viewport } from 'next';
import { OfflinePage } from '@/components/install-app';
import './globals.css';

export const metadata: Metadata = {
  title: { default: BRAND, template: `%s · ${BRAND}` },
  description:
    'Bonded API Guarantees: x402 APIs backed by a USDC bond on Base that pays buyers back when a promise breaks, plus sealed spending limits for AI agents.',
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
  themeColor: '#060913',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body className="min-h-screen antialiased">
        {children}
        <OfflinePage />
      </body>
    </html>
  );
}
