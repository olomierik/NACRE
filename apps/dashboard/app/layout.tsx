import type { Metadata } from 'next';
import './globals.css';

export const metadata: Metadata = {
  title: { default: 'AetherPay', template: '%s · AetherPay' },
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
