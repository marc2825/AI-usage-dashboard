import type { Metadata, Viewport } from 'next';
import '@fontsource-variable/archivo/wdth.css';
import '@fontsource-variable/m-plus-2/wght.css';
import './globals.css';
import { ServiceWorker } from '@/components/ServiceWorker';

export const metadata: Metadata = {
  title: 'AI Usage',
  description: 'AI サービスの使用量・上限・回復時刻を、アカウントと PC をまたいで一か所で確認します。',
  applicationName: 'AI Usage',
  appleWebApp: { capable: true, title: 'AI Usage', statusBarStyle: 'black-translucent' },
  icons: { icon: '/icon.svg', apple: '/apple-touch-icon.png' },
  robots: { index: false, follow: false },
};

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  viewportFit: 'cover',
  themeColor: '#15171a',
};

// Applies the saved theme before first paint (no flash). Dark is the default.
const themeScript = `try{var t=localStorage.getItem('aiu-theme');if(t==='light'||t==='system')document.documentElement.setAttribute('data-theme',t)}catch(e){}`;

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="ja" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: themeScript }} />
      </head>
      <body>
        {children}
        <ServiceWorker />
      </body>
    </html>
  );
}
