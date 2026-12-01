import { Command, Option } from 'commander';
import {
  formatAgo,
  formatDuration,
  formatPercent,
  maskEmail,
  providerName,
  textBar,
  type WidgetPayload,
} from '@aiusage/core';
import { ADAPTERS, getAdapter } from './adapters/index.js';
import { ManualPool } from './adapters/manual.js';
import type { AdapterContext } from './adapters/types.js';
import { applyAutostart, autostartPlan, removeAutostartFiles } from './autostart.js';
import {
  claudeConfigDirOf,
  decodeWrap,
  defaultAntigravityLine,
  defaultClaudeLine,
  readStdin,
  runWrapped,
  updateAntigravityDrop,
  updateClaudeDrop,
} from './bridge.js';
import { collectAll, defaultProcessApi } from './collect.js';
import {
  ADAPTER_IDS,
  AccountConfig,
  ensureLocalServerToken,
  loadConfig,
  loadSecrets,
  saveConfig,
  saveSecrets,
  type CollectorConfig,
} from './config.js';
import { daemonRunning, runDaemon } from './daemon.js';
import { findDuplicateIdentities } from './identity.js';
import { installStatusLine, uninstallStatusLine } from './install.js';
import { localWidgetPayload } from './localview.js';
import { createLogger } from './log.js';
import { resolvePaths, VERSION, type Paths } from './paths.js';
import { loadStore, readOutbox, updateStore } from './store.js';
import { linkDevice, syncNow } from './sync.js';

const paths: Paths = resolvePaths();

function logger(stderr = false) {
  let level: 'debug' | 'info' | 'warn' | 'error' = 'info';
  try {
    level = loadConfig(paths).logLevel;
  } catch {
    /* default */
  }
  return createLogger({ level, file: paths.logFile, stderr });
}

function out(json: boolean, data: unknown, text: () => string) {
  process.stdout.write(json ? `${JSON.stringify(data, null, 2)}\n` : `${text()}\n`);
}

function parseKV(list: string[] = []): Record<string, unknown> {
  const o: Record<string, unknown> = {};
  for (const kv of list) {
    const i = kv.indexOf('=');
    if (i <= 0) throw new Error(`--option expects key=value, got "${kv}"`);
    const k = kv.slice(0, i);
    const v = kv.slice(i + 1);
    o[k] = v === 'true' ? true : v === 'false' ? false : /^-?\d+(\.\d+)?$/.test(v) ? Number(v) : v;
  }
  return o;
}

function renderPayload(p: WidgetPayload, now = new Date()): string {
  const lines: string[] = [`AI Usage — ${p.summary.accounts} account(s) · generated ${now.toLocaleTimeString()}`];
  let lastProvider = '';
  for (const a of p.accounts) {
    if (a.provider !== lastProvider) {
      lines.push('', a.providerName.toUpperCase());
      lastProvider = a.provider;
    }
    const head = `${a.label}${a.plan ? ` — ${a.plan}` : ''}`;
    lines.push(`  ${head}${a.status !== 'ok' ? `  [${a.statusText}${a.errorMessage ? `: ${a.errorMessage}` : ''}]` : ''}`);
    for (const pool of a.pools) {
      const pct = pool.remainingPercent;
      const amount = pool.unit !== 'percent' && pool.remaining !== null ? ` (${pool.remaining}${pool.limit !== null ? `/${pool.limit}` : ''} ${pool.unit})` : '';
      const reset = pool.resetInSeconds !== null ? `  resets in ${formatDuration(pool.resetInSeconds)}` : pool.resetText ? `  ${pool.resetText}` : '';
      const fresh = pool.freshness === 'stale' ? `  (stale: ${formatAgo(pool.observedAt, now)})` : pool.freshness === 'reset_passed' ? '  (window reset — awaiting update)' : '';
      lines.push(`    ${pool.label.padEnd(22).slice(0, 22)} [${textBar(pct)}] ${formatPercent(pct).padStart(4)} left${amount}${reset}${fresh}`);
    }
    if (!a.pools.length) lines.push('    Usage: unavailable');
  }
  return lines.join('\n');
}

const program = new Command();
program.name('aiusage').description('AI Usage Dashboard collector — never reads credentials').version(VERSION);

program
  .command('init')
  .description('create a config file')
  .option('--device-name <name>', 'name shown in the dashboard')
  .action((o) => {
    const c = loadConfig(paths);
    if (o.deviceName) c.deviceName = o.deviceName;
    saveConfig(paths, c);
    console.log(`config: ${paths.configFile}\nstate:  ${paths.stateDir}`);
  });

const account = program.command('account').description('manage accounts');
account
  .command('add <adapter>')
  .description(`add an account (adapters: ${ADAPTER_IDS.join(', ')})`)
  .requiredOption('--id <id>', 'local account id, e.g. openai-a')
  .requiredOption('--label <label>', 'display name, e.g. "OpenAI A"')
  .addOption(new Option('--provider <provider>', 'provider (manual/codexbar)').choices(['openai', 'anthropic', 'google', 'xai', 'openrouter', 'github', 'cursor', 'other']))
  .option('--service <service>', 'service id, e.g. chatgpt, gemini, google-one')
  .option('--interval <seconds>', 'polling interval', (v) => Number(v))
  .option('--identity <id>', 'provider identity used to merge the same account across devices (e.g. email)')
  .option('--plan <plan>', 'plan name, e.g. Plus, Max, AI Pro')
  .addOption(new Option('--share-email <mode>', 'share email with the cloud').choices(['none', 'masked', 'full']).default('masked'))
  .option('--codex-home <dir>', 'codex: CODEX_HOME for this account')
  .option('--claude-config-dir <dir>', 'claude: CLAUDE_CONFIG_DIR for this account')
  .option('--cli-probe', 'claude/antigravity: also run the official /usage command periodically')
  .option('--session-log-fallback', 'codex: fall back to the last session log when app-server fails')
  .option('-o, --option <key=value...>', 'adapter option (repeatable)')
  .action((adapter, o) => {
    if (!(ADAPTER_IDS as readonly string[]).includes(adapter)) throw new Error(`unknown adapter "${adapter}"`);
    const c = loadConfig(paths);
    if (c.accounts.some((a) => a.id === o.id)) throw new Error(`account "${o.id}" already exists`);
    const options = parseKV(o.option);
    if (o.codexHome) options.codexHome = o.codexHome;
    if (o.claudeConfigDir) options.configDir = o.claudeConfigDir;
    if (o.cliProbe) options.cliProbe = true;
    if (o.sessionLogFallback) options.sessionLogFallback = true;
    const ad = getAdapter(adapter);
    if (!ad.provider && !o.provider) throw new Error(`--provider is required for the ${adapter} adapter`);
    const acc = AccountConfig.parse({
      id: o.id,
      adapter,
      label: o.label,
      ...(o.provider ? { provider: o.provider } : {}),
      ...(o.service ? { service: o.service } : {}),
      ...(o.interval ? { intervalSeconds: o.interval } : {}),
      ...(o.identity ? { identity: o.identity } : {}),
      ...(o.plan ? { plan: o.plan } : {}),
      shareEmail: o.shareEmail,
      options,
    });
    c.accounts.push(acc);
    saveConfig(paths, c);
    console.log(`added ${acc.id} (${ad.title})`);
    if (adapter === 'claude') console.log('next: aiusage claude install-statusline' + (o.claudeConfigDir ? ` --config-dir ${o.claudeConfigDir}` : ''));
    if (adapter === 'antigravity') console.log('next: aiusage antigravity install-statusline');
  });
account
  .command('list')
  .option('--json', 'JSON output')
  .action((o) => {
    const c = loadConfig(paths);
    out(o.json, c.accounts, () =>
      c.accounts.length
        ? c.accounts.map((a) => `${a.enabled ? '●' : '○'} ${a.id.padEnd(18)} ${a.adapter.padEnd(12)} ${a.label}`).join('\n')
        : 'no accounts yet — try: aiusage account add codex --id openai-a --label "OpenAI A"',
    );
  });
account
  .command('remove <id>')
  .action((id) => {
    const c = loadConfig(paths);
    const n = c.accounts.length;
    c.accounts = c.accounts.filter((a) => a.id !== id);
    if (c.accounts.length === n) throw new Error(`no account "${id}"`);
    saveConfig(paths, c);
    updateStore(paths, (s) => {
      delete s.accounts[id];
    });
    console.log(`removed ${id}`);
  });
account
  .command('set <id>')
  .option('--label <label>')
  .option('--enabled <bool>')
  .option('--interval <seconds>', 'polling interval', (v) => Number(v))
  .option('--identity <id>')
  .option('--plan <plan>')
  .option('-o, --option <key=value...>', 'adapter option (repeatable)')
  .action((id, o) => {
    const c = loadConfig(paths);
    const a = c.accounts.find((x) => x.id === id);
    if (!a) throw new Error(`no account "${id}"`);
    if (o.label) a.label = o.label;
    if (o.enabled !== undefined) a.enabled = o.enabled === 'true';
    if (o.interval) a.intervalSeconds = o.interval;
    if (o.identity) a.identity = o.identity;
    if (o.plan) a.plan = o.plan;
    Object.assign(a.options, parseKV(o.option));
    saveConfig(paths, c);
    console.log(`updated ${id}`);
  });

program
  .command('collect')
  .description('collect usage now (once)')
  .option('--account <id...>', 'only these accounts')
  .option('--json', 'JSON output (widget view model)')
  .option('--force', 'bypass soft intervals (e.g. /usage probes)')
  .action(async (o) => {
    const config = loadConfig(paths);
    const log = logger(false);
    await collectAll({ paths, config, log }, { force: !!o.force, only: o.account });
    const payload = localWidgetPayload(config, loadStore(paths), { includeHidden: true });
    out(o.json, payload, () => renderPayload(payload));
  });

program
  .command('status')
  .description('show the latest locally cached usage')
  .option('--json', 'JSON output')
  .addOption(new Option('--sort <mode>').choices(['board', 'priority', 'remaining', 'reset']).default('priority'))
  .action((o) => {
    const config = loadConfig(paths);
    const store = loadStore(paths);
    const payload = localWidgetPayload(config, store, { sort: o.sort, includeHidden: true });
    out(o.json, payload, () => {
      const daemon = daemonRunning(paths);
      const sync = store.sync;
      return [
        renderPayload(payload),
        '',
        `daemon: ${daemon ? `running (pid ${daemon})` : 'not running'} · cloud: ${config.cloud ? config.cloud.url : 'not linked'}` +
          (sync?.lastOkAt ? ` · last sync ${formatAgo(sync.lastOkAt, new Date())}` : '') +
          (sync?.error ? ` · sync error: ${sync.error}` : '') +
          ` · pending: ${readOutbox(paths).length}`,
      ].join('\n');
    });
  });

program
  .command('sync')
  .description('push pending snapshots to the cloud now')
  .option('--json')
  .action(async (o) => {
    const r = await syncNow({ paths, config: loadConfig(paths), log: logger(false) }, { force: true });
    out(o.json, r, () => (r.ok ? `synced ${r.sentSnapshots} snapshot(s) in ${r.requests} request(s); ${r.remaining} pending` : `sync not done: ${r.skipped ?? r.error}`));
    if (!r.ok && !r.skipped) process.exitCode = 1;
  });

const cloud = program.command('cloud').description('link this device to an AI Usage Dashboard server');
cloud
  .command('link')
  .requiredOption('--server <url>', 'dashboard URL, e.g. https://usage.example.com')
  .requiredOption('--code <code>', 'one-time pairing code from Dashboard → Devices')
  .option('--name <deviceName>', 'device name')
  .action(async (o) => {
    const c = await linkDevice({ paths, config: loadConfig(paths) }, o.server, o.code, o.name);
    console.log(`linked as "${c.deviceName}" (device ${c.cloud?.deviceId}). Run \`aiusage sync\` or start the daemon.`);
  });
cloud
  .command('status')
  .option('--json')
  .action((o) => {
    const c = loadConfig(paths);
    const s = loadStore(paths).sync ?? {};
    const linked = !!c.cloud && !!loadSecrets(paths).deviceToken;
    out(o.json, { linked, url: c.cloud?.url ?? null, deviceId: c.cloud?.deviceId ?? null, sync: s }, () =>
      linked ? `linked to ${c.cloud!.url} as ${c.deviceName}; last ok ${s.lastOkAt ?? 'never'}${s.error ? `; error: ${s.error}` : ''}` : 'not linked',
    );
  });
cloud.command('unlink').action(() => {
  const c = loadConfig(paths);
  delete c.cloud;
  saveConfig(paths, c);
  const s = loadSecrets(paths, {});
  delete s.deviceToken;
  saveSecrets(paths, s);
  console.log('unlinked (revoke the device in the dashboard as well)');
});

program
  .command('daemon')
  .description('run in the background: collect on schedule, sync, optional local API')
  .option('--serve', 'enable the local widget API (127.0.0.1)')
  .option('--once', 'run one cycle and exit')
  .action(async (o) => {
    await runDaemon({ paths, log: logger(!!process.stderr.isTTY), serve: o.serve, once: o.once });
  });

program
  .command('local-token')
  .description('print the token for the local widget API')
  .action(() => {
    const c = loadConfig(paths);
    console.log(`url:   http://${c.server.host}:${c.server.port}\ntoken: ${ensureLocalServerToken(paths)}`);
  });

for (const kind of ['claude', 'antigravity'] as const) {
  const cmd = program.command(kind).description(`${kind} status-line bridge`);
  cmd
    .command('statusline')
    .description(`status-line command for ${kind === 'claude' ? 'Claude Code' : 'the Antigravity CLI'} (reads JSON on stdin)`)
    .option('--wrap-b64 <cmd>', 'previous status-line command (base64url) to run and display')
    .option('--profile <name>', 'antigravity profile name', 'default')
    .action(async (o) => {
      const stdin = await readStdin();
      let line = '';
      try {
        const payload = stdin.trim() ? JSON.parse(stdin) : {};
        if (kind === 'claude') line = defaultClaudeLine(updateClaudeDrop(paths, claudeConfigDirOf(undefined, process.env), payload, new Date()));
        else line = defaultAntigravityLine(updateAntigravityDrop(paths, o.profile, payload, new Date()));
      } catch {
        /* never break the host CLI */
      }
      if (o.wrapB64) {
        try {
          line = await runWrapped(decodeWrap(o.wrapB64), stdin, process.env);
          process.stdout.write(line);
          return;
        } catch {
          /* fall back to our line */
        }
      }
      process.stdout.write(`${line}\n`);
    });
  cmd
    .command('install-statusline')
    .description('register the bridge in the CLI settings (keeps your existing status line)')
    .option('--config-dir <dir>', kind === 'claude' ? 'CLAUDE_CONFIG_DIR (default ~/.claude)' : 'agy settings dir (default ~/.gemini/antigravity-cli)')
    .option('--command <cmd>', 'how to invoke aiusage (default "aiusage")')
    .option('--profile <name>', 'antigravity profile name')
    .action((o) => {
      const r = installStatusLine(kind, { configDir: o.configDir, selfCommand: o.command, profile: o.profile });
      console.log(`${r.message}: ${r.file}${r.backup ? `\nbackup: ${r.backup}` : ''}`);
    });
  cmd
    .command('uninstall-statusline')
    .option('--config-dir <dir>')
    .action((o) => {
      const r = uninstallStatusLine(kind, { configDir: o.configDir });
      console.log(`${r.message}: ${r.file}${r.backup ? `\nbackup: ${r.backup}` : ''}`);
    });
}

const manual = program.command('manual').description('enter values for services without an official machine-readable source');
manual
  .command('set <accountId> <poolKey>')
  .option('--label <label>')
  .addOption(new Option('--unit <unit>').choices(['percent', 'requests', 'messages', 'tokens', 'credits', 'usd', 'compute', 'unknown']))
  .addOption(new Option('--window <kind>').choices(['rolling', 'daily', 'weekly', 'monthly', 'billing_period', 'none', 'dynamic', 'unknown']))
  .option('--used <n>', '', Number)
  .option('--limit <n>', '', Number)
  .option('--remaining <n>', '', Number)
  .option('--used-percent <n>', '', Number)
  .option('--remaining-percent <n>', '', Number)
  .option('--unlimited')
  .option('--resets-at <iso>', 'ISO date/time, e.g. 2026-12-01T00:00:00+09:00')
  .action((accountId, poolKey, o) => {
    const c = loadConfig(paths);
    const a = c.accounts.find((x) => x.id === accountId);
    if (!a || a.adapter !== 'manual') throw new Error(`"${accountId}" is not a manual account`);
    const pools = ((a.options.pools as unknown[]) ?? []).filter((p: any) => p?.key !== poolKey) as unknown[];
    const prev = ((a.options.pools as any[]) ?? []).find((p: any) => p?.key === poolKey) ?? {};
    const entry = ManualPool.parse({
      ...prev,
      key: poolKey,
      label: o.label ?? prev.label ?? poolKey,
      ...(o.unit ? { unit: o.unit } : {}),
      ...(o.window ? { windowKind: o.window } : {}),
      used: o.used ?? null,
      limit: o.limit ?? prev.limit ?? null,
      remaining: o.remaining ?? null,
      usedPercent: o.usedPercent ?? (o.remainingPercent !== undefined ? 100 - o.remainingPercent : null),
      unlimited: !!o.unlimited,
      resetsAt: o.resetsAt ? new Date(o.resetsAt).toISOString() : prev.resetsAt ?? null,
      updatedAt: new Date().toISOString(),
    });
    pools.push(entry);
    a.options.pools = pools;
    saveConfig(paths, c);
    console.log(`saved ${accountId}/${poolKey}`);
  });
manual.command('clear <accountId> <poolKey>').action((accountId, poolKey) => {
  const c = loadConfig(paths);
  const a = c.accounts.find((x) => x.id === accountId);
  if (!a) throw new Error(`no account "${accountId}"`);
  a.options.pools = ((a.options.pools as any[]) ?? []).filter((p: any) => p?.key !== poolKey);
  saveConfig(paths, c);
  console.log(`cleared ${accountId}/${poolKey}`);
});

program
  .command('doctor')
  .description('check the environment (no secrets are printed)')
  .option('--json')
  .action(async (o) => {
    const config = loadConfig(paths);
    const store = loadStore(paths);
    const results: Array<{ scope: string; ok: boolean; label: string; detail?: string }> = [];
    results.push({ scope: 'general', ok: true, label: 'version', detail: `${VERSION} (node ${process.versions.node}, ${process.platform})` });
    results.push({ scope: 'general', ok: true, label: 'config', detail: paths.configFile });
    results.push({ scope: 'general', ok: !!daemonRunning(paths), label: 'daemon running', detail: daemonRunning(paths) ? `pid ${daemonRunning(paths)}` : 'no (aiusage daemon / aiusage autostart install)' });
    results.push({ scope: 'general', ok: !!config.cloud, label: 'cloud linked', detail: config.cloud?.url ?? 'no (local-only)' });
    for (const a of config.accounts) {
      const ad = getAdapter(a.adapter);
      if (!ad.doctor) continue;
      const ctx: AdapterContext = {
        account: a,
        paths,
        now: () => new Date(),
        log: logger(false),
        env: process.env,
        proc: defaultProcessApi,
        fetch,
        state: {},
        force: false,
      };
      try {
        for (const ch of await ad.doctor(ctx)) results.push({ scope: a.id, ...ch });
      } catch (err) {
        results.push({ scope: a.id, ok: false, label: 'doctor failed', detail: String(err) });
      }
    }
    for (const d of findDuplicateIdentities(config, store.accounts)) {
      results.push({
        scope: 'accounts',
        ok: false,
        label: 'same provider account configured twice',
        detail: `${d.ids.join(', ')} resolve to the same ${providerName(d.provider)} identity — check CODEX_HOME / CLAUDE_CONFIG_DIR separation (OS credential stores may be shared)`,
      });
    }
    for (const [id, st] of Object.entries(store.accounts)) {
      if (st.identity.email) results.push({ scope: id, ok: true, label: 'signed-in identity', detail: maskEmail(st.identity.email) ?? '' });
    }
    out(o.json, results, () => results.map((r) => `${r.ok ? '✔' : '✘'} [${r.scope}] ${r.label}${r.detail ? ` — ${r.detail}` : ''}`).join('\n'));
  });

const auto = program.command('autostart').description('start the collector at login');
for (const action of ['install', 'uninstall'] as const) {
  auto
    .command(action)
    .option('--dry-run', 'print what would be done')
    .action((o) => {
      const plan = autostartPlan(paths, action);
      if (o.dryRun) {
        console.log(JSON.stringify(plan, null, 2));
        return;
      }
      for (const l of applyAutostart(plan)) console.log(l);
      if (action === 'uninstall') removeAutostartFiles(paths);
      for (const n of plan.notes) console.log(n);
    });
}

program
  .command('adapters')
  .description('list available adapters')
  .option('--json')
  .action((o) => {
    const list = Object.values(ADAPTERS).map((a) => ({ id: a.id, title: a.title, provider: a.provider, method: a.method, confidence: a.confidence, defaultIntervalSeconds: a.defaultIntervalSeconds }));
    out(o.json, list, () => list.map((a) => `${a.id.padEnd(12)} ${a.title} [${a.method}, ${a.confidence}]`).join('\n'));
  });

export async function main(argv = process.argv) {
  try {
    await program.parseAsync(argv);
  } catch (err) {
    console.error(`error: ${err instanceof Error ? err.message : String(err)}`);
    process.exitCode = 1;
  }
}

void main();

export type { CollectorConfig };
