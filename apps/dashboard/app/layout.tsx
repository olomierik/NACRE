import { BRAND } from '@aetherpay/core/brand';
import type { Metadata } from 'next';
import './globals.css';

export const metadata: Metadata = {
  title: { default: BRAND, template: `%s · ${BRAND}` },
  description:
    'Sealed spending and trading limits for AI agents: rules your agent cannot loosen until the seal ends.',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body className="min-h-screen antialiased">{children}</body>
    </html>
  );
}
