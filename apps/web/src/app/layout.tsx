import { GeistMono } from 'geist/font/mono';
import { GeistSans } from 'geist/font/sans';
import type { Metadata, Viewport } from 'next';
import type { ReactNode } from 'react';
import { Providers } from './providers';
import './globals.css';

export const metadata: Metadata = {
  title: {
    default: 'Erica CFO Labs — Run AI. Mine Pearl. Keep it yours.',
    template: '%s · Erica CFO Labs',
  },
  description:
    'AI inference, a GPU marketplace, a mining pool and a non-custodial wallet on Pearl (PRL). One OpenAI-compatible API for Claude, GPT, Gemini and open models; a pool that pays in every block; quantum-resistant wallet addresses.',
};

export const viewport: Viewport = {
  themeColor: '#16171c',
  colorScheme: 'dark',
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className={`${GeistSans.variable} ${GeistMono.variable}`}>
      <body className="min-h-dvh">
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}
