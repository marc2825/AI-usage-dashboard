// Test double for `codex app-server`: newline-delimited JSON-RPC over stdio.
// FAKE_MODE: ok | unauth | hang | apikey. Data depends on CODEX_HOME so tests can
// verify that two accounts are never mixed up.
import { createInterface } from 'node:readline';
const mode = process.env.FAKE_MODE ?? 'ok';
const home = process.env.CODEX_HOME ?? '';
const isB = home.endsWith('-b');
const rl = createInterface({ input: process.stdin });
const send = (o) => process.stdout.write(JSON.stringify(o) + '\n');
process.stderr.write('fake codex starting\n');
send({ method: 'configWarning', params: { summary: 'noise before replies' } });
rl.on('line', (line) => {
  let m;
  try { m = JSON.parse(line); } catch { return; }
  if (m.id === undefined) return; // notification
  if (mode === 'hang') return;
  switch (m.method) {
    case 'initialize':
      return send({ id: m.id, result: { userAgent: `aiusage/0.172.0 (Linux; x86_64) (aiusage; 0.1.0)`, codexHome: home } });
    case 'account/read':
      if (mode === 'unauth') return send({ id: m.id, result: { account: null, userId: null, requiresOpenaiAuth: true } });
      if (mode === 'apikey') return send({ id: m.id, result: { account: { type: 'apiKey' }, requiresOpenaiAuth: true } });
      return send({ id: m.id, result: { account: { type: 'chatgpt', email: isB ? 'bob@example.com' : 'alice@example.com', planType: isB ? 'pro' : 'plus' }, userId: isB ? 'user-b' : 'user-a', requiresOpenaiAuth: true } });
    case 'account/rateLimits/read':
      if (mode === 'unauth') return send({ id: m.id, error: { code: -32600, message: 'codex account authentication required to read rate limits' } });
      return send({ id: m.id, result: {
        accountId: isB ? 'acct-b' : 'acct-a',
        rateLimits: {
          limitId: 'codex', limitName: null,
          primary: { usedPercent: isB ? 85 : 18, windowDurationMins: 300, resetsAt: 1795960800 },
          secondary: { usedPercent: isB ? 24 : 58, windowDurationMins: 10080, resetsAt: 1796400000 },
          credits: { hasCredits: true, unlimited: false, balance: '112.5' },
          planType: isB ? 'pro' : 'plus',
        },
        rateLimitsByLimitId: null,
      } });
    default:
      return send({ id: m.id, error: { code: -32601, message: 'method not found' } });
  }
});
