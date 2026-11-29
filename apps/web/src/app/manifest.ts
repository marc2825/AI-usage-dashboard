import type { MetadataRoute } from 'next';

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: 'AI Usage Dashboard',
    short_name: 'AI Usage',
    description: 'Usage limits of all your AI services, accounts and devices.',
    start_url: '/',
    scope: '/',
    display: 'standalone',
    background_color: '#111214',
    theme_color: '#111214',
    icons: [
      { src: '/icon-192.png', sizes: '192x192', type: 'image/png' },
      { src: '/icon-512.png', sizes: '512x512', type: 'image/png' },
      { src: '/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
      { src: '/icon.svg', sizes: 'any', type: 'image/svg+xml' },
    ],
  };
}
