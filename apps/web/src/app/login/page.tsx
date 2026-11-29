import { redirect } from 'next/navigation';
import { AuthForm } from '@/components/AuthForm';
import { getDeps } from '@/server/instance';
import { userCount } from '@/server/services/manage';
import { currentViewer } from '@/server/viewer';

export const dynamic = 'force-dynamic';

export default async function LoginPage() {
  const deps = await getDeps();
  if (await currentViewer()) redirect('/');
  if ((await userCount(deps)) === 0) redirect('/setup');
  return (
    <main className="auth-wrap">
      <AuthForm mode="login" signupAllowed={deps.env.ALLOW_SIGNUP === 'true'} />
    </main>
  );
}
