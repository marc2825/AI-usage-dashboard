import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { sessionFromCookieValue } from './auth';
import type { Principal } from './context';
import { getDeps } from './instance';
import { userCount } from './services/manage';

/** Resolve the signed-in user in a server component, or redirect to login/setup. */
export async function requireViewer(): Promise<Principal> {
  const deps = await getDeps();
  const c = (await cookies()).get('aiu_session')?.value;
  const p = await sessionFromCookieValue(deps, c);
  if (p) return p;
  redirect((await userCount(deps)) === 0 ? '/setup' : '/login');
}

export async function currentViewer(): Promise<Principal | null> {
  const deps = await getDeps();
  return sessionFromCookieValue(deps, (await cookies()).get('aiu_session')?.value);
}
