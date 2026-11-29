// Test double for `grok agent stdio` (ACP, JSON-RPC 2.0). FAKE_MODE: ok | nobilling
import { createInterface } from 'node:readline';
const mode = process.env.FAKE_MODE ?? 'ok';
const rl = createInterface({ input: process.stdin });
const send = (o) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...o }) + '\n');
rl.on('line', (line) => {
  const m = JSON.parse(line);
  if (m.method === 'initialize') return send({ id: m.id, result: { protocolVersion: 1, agentCapabilities: {} } });
  if (m.method === '_x.ai/billing') {
    if (mode === 'nobilling') return send({ id: m.id, error: { code: -32601, message: 'Method not found' } });
    return send({ id: m.id, result: { subscription_tier: 'SuperGrok', config: {
      creditUsagePercent: 37.5,
      currentPeriod: { start: '2026-11-24T00:00:00Z', end: '2026-12-01T00:00:00Z' },
      productUsage: [{ product: 'Grok Build', usagePercent: 20 }, { product: 'Chat', usagePercent: 17.5 }],
      prepaidBalance: { val: 1250 },
    } } });
  }
  send({ id: m.id, error: { code: -32601, message: 'Method not found' } });
});
