import { eq } from 'drizzle-orm';
import { headers } from 'next/headers';
import { SettingsView } from '@/components/SettingsView';
import { TopBar } from '@/components/TopBar';
import { users } from '@/server/db/schema';
import { getDeps } from '@/server/instance';
import { listTokens } from '@/server/services/manage';
import { getUserSettings } from '@/server/services/views';
import { requireViewer } from '@/server/viewer';

export const dynamic = 'force-dynamic';

export default async function SettingsPage() {
  const viewer = await requireViewer();
  const deps = await getDeps();
  const [tokens, settings, u] = await Promise.all([
    listTokens(deps, viewer.userId),
    getUserSettings(deps, viewer.userId),
    deps.db.select({ email: users.email }).from(users).where(eq(users.id, viewer.userId)).limit(1),
  ]);
  const h = await headers();
  const origin = deps.env.APP_URL ?? `${h.get('x-forwarded-proto') ?? 'http'}://${h.get('x-forwarded-host') ?? h.get('host')}`;
  return (
    <>
      <TopBar />
      <main className="shell">
        <h1 className="page-title">Settings</h1>
        <SettingsView initialTokens={JSON.parse(JSON.stringify(tokens))} initialSettings={settings} email={u[0]?.email ?? ''} origin={origin} />
      </main>
    </>
  );
}
