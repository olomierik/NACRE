import { GeistMono } from 'geist/font/mono';
import { GeistSans } from 'geist/font/sans';
import type { Metadata, Viewport } from 'next';
import type { ReactNode } from 'react';
import { Providers } from './providers';
import './globals.css';

export const metadata: Metadata = {
  title: {
    default: 'Erica CFO Labs — One API for every AI model',
    template: '%s · Erica CFO Labs',
  },
  description:
    'One OpenAI-compatible API for Claude, GPT, Gemini and open models. Automatic fallback, bring your own key, and low-cost open models served by GPUs that also mine Pearl.',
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
