import { BRAND } from '@aetherpay/core/brand';
import type { MetadataRoute } from 'next';

/** Lets phones and computers install the site as an app (https://web.dev/articles/add-manifest). */
export default function manifest(): MetadataRoute.Manifest {
  return {
    id: '/',
    name: BRAND,
    short_name: 'Privex',
    description: 'AI skills, tested before you pay. Use them from Claude, or sell your own.',
    start_url: '/',
    scope: '/',
    display: 'standalone',
    background_color: '#05090b',
    theme_color: '#070c0e',
    icons: [
      { src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png' },
      { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png' },
      { src: '/icons/maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
    ],
  };
}
