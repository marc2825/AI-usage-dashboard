import type { Deps } from './context';
import { getUserSettings, listDevices, loadAccounts, toDeviceInputs } from './services/views';

/** Same shape as GET /api/v1/usage/latest, for server components. */
export async function latestFor(deps: Deps, userId: string) {
  const [accounts, devices, settings] = await Promise.all([loadAccounts(deps, userId), listDevices(deps, userId), getUserSettings(deps, userId)]);
  return JSON.parse(JSON.stringify({ generatedAt: deps.now().toISOString(), settings, accounts, devices: toDeviceInputs(devices) }));
}
