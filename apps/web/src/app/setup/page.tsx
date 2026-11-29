import { redirect } from 'next/navigation';
import { AuthForm } from '@/components/AuthForm';
import { getDeps } from '@/server/instance';
import { userCount } from '@/server/services/manage';

export const dynamic = 'force-dynamic';

export default async function SetupPage() {
  const deps = await getDeps();
  if ((await userCount(deps)) > 0) redirect('/login');
  return (
    <main className="auth-wrap">
      <AuthForm mode="setup" setupRequiresToken={!!deps.env.SETUP_TOKEN || deps.env.NODE_ENV === 'production'} />
    </main>
  );
}
