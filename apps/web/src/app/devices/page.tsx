import { headers } from 'next/headers';
import { DevicesView, type DeviceRow } from '@/components/DevicesView';
import { TopBar } from '@/components/TopBar';
import { getDeps } from '@/server/instance';
import { listDevices } from '@/server/services/views';
import { requireViewer } from '@/server/viewer';

export const dynamic = 'force-dynamic';

export default async function DevicesPage() {
  const viewer = await requireViewer();
  const deps = await getDeps();
  const rows = await listDevices(deps, viewer.userId);
  const h = await headers();
  const origin = deps.env.APP_URL ?? `${h.get('x-forwarded-proto') ?? 'http'}://${h.get('x-forwarded-host') ?? h.get('host')}`;
  return (
    <>
      <TopBar />
      <main className="shell">
        <h1 className="page-title">Devices</h1>
        <p className="page-sub">PCs running the collector. Each device has its own write-only token that can be revoked here.</p>
        <DevicesView initial={JSON.parse(JSON.stringify(rows)) as DeviceRow[]} origin={origin} />
      </main>
    </>
  );
}
