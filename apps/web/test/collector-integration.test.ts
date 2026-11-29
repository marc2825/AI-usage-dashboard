/**
 * End-to-end over HTTP: real collector code (pairing, collection, sync) against the
 * real API handler served by a local HTTP server. Two "PCs" report the same Claude
 * account and one Codex account each.
 */
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { updateClaudeDrop } from '../../../packages/collector/src/bridge';
import { collectAll } from '../../../packages/collector/src/collect';
import { AccountConfig, defaultConfig, loadConfig, saveConfig } from '../../../packages/collector/src/config';
import { nullLogger } from '../../../packages/collector/src/log';
import { resolvePaths } from '../../../packages/collector/src/paths';
import { linkDevice, syncNow } from '../../../packages/collector/src/sync';
import { call, createTestApp, setupUser, type App } from './helpers';

let app: App;
let server: Server;
let base: string;

beforeAll(async () => {
  app = await createTestApp();
  server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const body = chunks.length ? Buffer.concat(chunks) : undefined;
    const r = await app.api.handle(
      new Request(`http://${req.headers.host}${req.url}`, { method: req.method, headers: req.headers as Record<string, string>, body: body && req.method !== 'GET' ? body : undefined }),
    );
    res.writeHead(r.status, Object.fromEntries(r.headers));
    res.end(Buffer.from(await r.arrayBuffer()));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => {
  server.close();
  await app.close();
});

function makePc(name: string, claudeDir: string, codexFixtureHome: string | null) {
  const paths = resolvePaths({ AIUSAGE_HOME: mkdtempSync(join(tmpdir(), `aiu-${name}-`)) });
  const accounts = [AccountConfig.parse({ id: 'anthropic-a', adapter: 'claude', label: 'Anthropic A', options: { configDir: claudeDir } })];
  if (codexFixtureHome) {
    accounts.push(AccountConfig.parse({ id: 'openai', adapter: 'manual', label: `OpenAI on ${name}`, provider: 'openai', service: 'codex', identity: codexFixtureHome, options: { pools: [{ key: 'codex.primary', label: '5h', windowKind: 'rolling', usedPercent: 30, updatedAt: new Date('2026-11-29T11:50:00Z').toISOString() }] } }));
  }
  saveConfig(paths, { ...defaultConfig(), deviceName: name, accounts });
  return paths;
}

describe('collector ↔ cloud', () => {
  it('pairs two PCs, syncs, and the dashboard shows one merged Claude account', async () => {
    const cookie = await setupUser(app);
    // The same Claude account (same accountUuid) is used on both PCs.
    const claudeDir = mkdtempSync(join(tmpdir(), 'claude-'));
    mkdirSync(claudeDir, { recursive: true });
    writeFileSync(join(claudeDir, '.claude.json'), JSON.stringify({ oauthAccount: { accountUuid: 'shared-uuid', emailAddress: 'me@example.com' } }));

    const pc1 = makePc('PC-1', claudeDir, 'openai-account-1');
    const pc2 = makePc('PC-2', claudeDir, 'openai-account-2');

    // statusline data on each PC (PC-2 is newer)
    updateClaudeDrop(pc1, claudeDir, { session_id: 's1', cost: { total_api_duration_ms: 1 }, rate_limits: { five_hour: { used_percentage: 20, resets_at: Date.parse('2026-11-29T15:00:00Z') / 1000 } } }, new Date('2026-11-29T11:55:00Z'));
    updateClaudeDrop(pc2, claudeDir, { session_id: 's2', cost: { total_api_duration_ms: 1 }, rate_limits: { five_hour: { used_percentage: 35, resets_at: Date.parse('2026-11-29T15:00:00Z') / 1000 } } }, new Date('2026-11-29T11:58:00Z'));

    for (const paths of [pc1, pc2]) {
      const code = (await call(app, '/devices/pairing-codes', { method: 'POST', cookie, body: {} })).body.code;
      const cfg = await linkDevice({ paths, config: loadConfig(paths) }, base, code);
      expect(cfg.cloud?.deviceId).toBeTruthy();
      await collectAll({ paths, config: cfg, log: nullLogger, now: () => new Date('2026-11-29T11:59:00Z') });
      const r = await syncNow({ paths, config: cfg, log: nullLogger, now: () => new Date('2026-11-29T12:00:00Z') });
      expect(r.ok).toBe(true);
      expect(r.remaining).toBe(0);
    }

    const w = await call(app, '/widget', { cookie });
    const claude = w.body.accounts.filter((a: any) => a.provider === 'anthropic');
    expect(claude).toHaveLength(1); // merged across PCs via the HMAC fingerprint
    expect(claude[0].pools.find((p: any) => p.key === 'session').usedPercent).toBe(35); // newest wins
    expect(claude[0].deviceNames.sort()).toEqual(['PC-1', 'PC-2']);
    const openai = w.body.accounts.filter((a: any) => a.provider === 'openai');
    expect(openai).toHaveLength(2); // different identities stay separate
    expect(w.body.devices.map((d: any) => d.name).sort()).toEqual(['PC-1', 'PC-2']);
    // The server never received the raw email or account uuid
    const latest = await call(app, '/usage/latest', { cookie });
    const s = JSON.stringify(latest.body);
    expect(s).not.toContain('me@example.com');
    expect(s).not.toContain('shared-uuid');
    expect(claude[0].emailMasked).toBe('m*@e*****e.com');
  });
});
