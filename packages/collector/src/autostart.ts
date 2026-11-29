/**
 * Register the collector daemon to start at login.
 * - Windows: Task Scheduler (ONLOGON) running a hidden VBScript launcher
 * - Linux/WSL: systemd user unit
 * - macOS: LaunchAgent
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { Paths } from './paths.js';

export interface AutostartPlan {
  platform: string;
  files: Array<{ path: string; content: string }>;
  commands: string[][];
  notes: string[];
}

const TASK = 'AIUsageCollector';
const UNIT = 'aiusage-collector.service';
const PLIST = 'dev.aiusage.collector';

function selfScript(): string {
  const s = process.argv[1] ?? '';
  try {
    return realpathSync(s);
  } catch {
    return s;
  }
}

export function autostartPlan(paths: Paths, action: 'install' | 'uninstall', platform = process.platform): AutostartPlan {
  const node = process.execPath;
  const script = selfScript();
  if (platform === 'win32') {
    const vbs = join(paths.configDir, 'aiusage-daemon.vbs');
    const q = (s: string) => s.replace(/"/g, '""');
    const content = `' AI Usage Dashboard collector launcher (hidden window)\r\nCreateObject("WScript.Shell").Run """${q(node)}"" ""${q(script)}"" daemon", 0, False\r\n`;
    return action === 'install'
      ? {
          platform,
          files: [{ path: vbs, content }],
          commands: [['schtasks', '/Create', '/F', '/SC', 'ONLOGON', '/RL', 'LIMITED', '/TN', TASK, '/TR', `wscript.exe "${vbs}"`]],
          notes: ['Starts at logon for the current user. Remove with: aiusage autostart uninstall'],
        }
      : { platform, files: [], commands: [['schtasks', '/Delete', '/F', '/TN', TASK]], notes: [] };
  }
  if (platform === 'darwin') {
    const plist = join(homedir(), 'Library', 'LaunchAgents', `${PLIST}.plist`);
    const content = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>${PLIST}</string>
  <key>ProgramArguments</key><array><string>${node}</string><string>${script}</string><string>daemon</string></array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>
  <key>StandardErrorPath</key><string>${join(paths.stateDir, 'launchd.err.log')}</string>
</dict></plist>
`;
    const uid = String(process.getuid?.() ?? '');
    return action === 'install'
      ? { platform, files: [{ path: plist, content }], commands: [['launchctl', 'bootstrap', `gui/${uid}`, plist]], notes: [] }
      : { platform, files: [], commands: [['launchctl', 'bootout', `gui/${uid}/${PLIST}`]], notes: [`Then delete ${plist}`] };
  }
  const unitPath = join(process.env.XDG_CONFIG_HOME ?? join(homedir(), '.config'), 'systemd', 'user', UNIT);
  const content = `[Unit]
Description=AI Usage Dashboard collector
After=network-online.target

[Service]
ExecStart="${node}" "${script}" daemon
Restart=on-failure
RestartSec=30

[Install]
WantedBy=default.target
`;
  return action === 'install'
    ? {
        platform,
        files: [{ path: unitPath, content }],
        commands: [
          ['systemctl', '--user', 'daemon-reload'],
          ['systemctl', '--user', 'enable', '--now', UNIT],
        ],
        notes: ['On WSL without systemd, enable systemd in /etc/wsl.conf or start `aiusage daemon` from your shell profile.'],
      }
    : { platform, files: [], commands: [['systemctl', '--user', 'disable', '--now', UNIT]], notes: [`Then delete ${unitPath}`] };
}

export function applyAutostart(plan: AutostartPlan): string[] {
  const log: string[] = [];
  for (const f of plan.files) {
    mkdirSync(join(f.path, '..'), { recursive: true });
    writeFileSync(f.path, f.content, 'utf8');
    log.push(`wrote ${f.path}`);
  }
  for (const c of plan.commands) {
    try {
      execFileSync(c[0]!, c.slice(1), { stdio: 'pipe', windowsHide: true });
      log.push(`ran: ${c.join(' ')}`);
    } catch (err: any) {
      log.push(`failed: ${c.join(' ')} (${String(err?.stderr ?? err?.message ?? err).trim().slice(0, 200)})`);
    }
  }
  return log;
}

export function removeAutostartFiles(paths: Paths): void {
  const vbs = join(paths.configDir, 'aiusage-daemon.vbs');
  if (existsSync(vbs)) rmSync(vbs);
}
