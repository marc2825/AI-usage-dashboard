import { Dashboard } from '@/components/Dashboard';
import { getDeps } from '@/server/instance';
import { latestFor } from '@/server/latest';
import { requireViewer } from '@/server/viewer';

export const dynamic = 'force-dynamic';

export default async function Home() {
  const viewer = await requireViewer();
  const initial = await latestFor(await getDeps(), viewer.userId);
  return <Dashboard initial={initial} />;
}
