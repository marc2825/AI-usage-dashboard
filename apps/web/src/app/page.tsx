import { Dashboard } from '@/components/Dashboard';
import { TopBar } from '@/components/TopBar';
import { getDeps } from '@/server/instance';
import { latestFor } from '@/server/latest';
import { requireViewer } from '@/server/viewer';

export const dynamic = 'force-dynamic';

export default async function Home() {
  const viewer = await requireViewer();
  const initial = await latestFor(await getDeps(), viewer.userId);
  return (
    <>
      <TopBar />
      <main className="shell">
        <h1 className="page-title">AI Usage Dashboard</h1>
        <Dashboard initial={initial} />
      </main>
    </>
  );
}
