import type { MetadataRoute } from 'next';

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: 'AI Usage Dashboard',
    short_name: 'AI Usage',
    description: 'AI サービスの使用量・上限・回復時刻をまとめて確認します。',
    start_url: '/',
    scope: '/',
    display: 'standalone',
    background_color: '#15171a',
    theme_color: '#15171a',
    icons: [
      { src: '/icon-192.png', sizes: '192x192', type: 'image/png' },
      { src: '/icon-512.png', sizes: '512x512', type: 'image/png' },
      { src: '/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
      { src: '/icon.svg', sizes: 'any', type: 'image/svg+xml' },
    ],
  };
}
