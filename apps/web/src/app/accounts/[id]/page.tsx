import Link from 'next/link';
import { notFound } from 'next/navigation';
import { AccountDetailView, type Detail } from '@/components/AccountDetail';
import { TopBar } from '@/components/TopBar';
import { getDeps } from '@/server/instance';
import { getUserSettings, loadAccounts } from '@/server/services/views';
import { requireViewer } from '@/server/viewer';

export const dynamic = 'force-dynamic';

export default async function AccountPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const viewer = await requireViewer();
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const deps = await getDeps();
  const [account] = await loadAccounts(deps, viewer.userId, { accountId: id });
  if (!account) notFound();
  const settings = await getUserSettings(deps, viewer.userId);
  return (
    <>
      <TopBar />
      <main className="shell">
        <p style={{ margin: '16px 0 0', fontSize: 14 }}>
          <Link href="/">← Dashboard</Link>
        </p>
        <h1 className="page-title">{account.label}</h1>
        <AccountDetailView account={JSON.parse(JSON.stringify(account)) as Detail} thresholds={settings.thresholds} staleAfterMinutes={settings.staleAfterMinutes} />
      </main>
    </>
  );
}
