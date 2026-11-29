'use client';

import { useState } from 'react';
import { formatAgo } from '@aiusage/core/format';
import { deviceStateOf } from '@aiusage/core/view';
import { api, useTick } from '@/lib/client';

export interface DeviceRow {
  id: string;
  name: string;
  platform: string | null;
  collectorVersion: string | null;
  createdAt: string;
  lastSeenAt: string | null;
  lastSyncAt: string | null;
  intervalSeconds: number | null;
  lifecycle: string | null;
  lastResumeGapSeconds: number | null;
  clockSkewSeconds: number | null;
  revokedAt: string | null;
}

const STATE_TEXT: Record<string, string> = { online: 'Online', late: 'Delayed (sleeping or offline?)', offline: 'Offline', stopped: 'Stopped (clean shutdown)', never: 'Never synced' };

export function DevicesView({ initial, origin }: { initial: DeviceRow[]; origin: string }) {
  const [devices, setDevices] = useState(initial);
  const [code, setCode] = useState<{ code: string; expiresAt: string } | null>(null);
  const [name, setName] = useState('');
  const [msg, setMsg] = useState<string | null>(null);
  const now = useTick(15_000);

  const reload = async () => setDevices((await api<{ devices: DeviceRow[] }>('/devices')).devices);
  const newCode = async () => {
    setMsg(null);
    try {
      setCode(await api('/devices/pairing-codes', { method: 'POST', body: name ? { deviceName: name } : {} }));
    } catch (e) {
      setMsg(e instanceof Error ? e.message : 'failed');
    }
  };
  const revoke = async (d: DeviceRow) => {
    if (!confirm(`Revoke "${d.name}"? Its token stops working immediately. Its account data stays.`)) return;
    await api(`/devices/${d.id}`, { method: 'DELETE' });
    await reload();
  };
  const rename = async (d: DeviceRow) => {
    const n = prompt('Device name', d.name);
    if (!n || n === d.name) return;
    await api(`/devices/${d.id}`, { method: 'PATCH', body: { name: n } });
    await reload();
  };

  const cmd = code ? `aiusage cloud link --server ${origin} --code ${code.code}${name ? ` --name "${name.replace(/"/g, '')}"` : ''}` : '';
  return (
    <div>
      <section className="card panel" aria-label="Add a device">
        <h2>Add a PC</h2>
        <ol className="muted" style={{ paddingLeft: 18, marginTop: 0, fontSize: 14 }}>
          <li>
            Install the collector on the PC (Node.js 22+; see docs/setup-windows.md), then check it with <span className="code">aiusage doctor</span>.
          </li>
          <li>Create a one-time pairing code here (valid for 10 minutes).</li>
          <li>Run the shown command on that PC, then start the collector: <span className="code">aiusage daemon</span></li>
        </ol>
        <div className="row">
          <input className="input" style={{ maxWidth: 260 }} placeholder="Device name (optional)" value={name} onChange={(e) => setName(e.target.value)} maxLength={120} aria-label="Device name" />
          <button className="btn btn-primary" type="button" onClick={() => void newCode()}>
            Create pairing code
          </button>
        </div>
        {code && (
          <div style={{ marginTop: 12 }}>
            <div style={{ fontSize: 28, fontWeight: 700, letterSpacing: 2 }} className="num" aria-label="Pairing code">
              {code.code}
            </div>
            <p className="muted" style={{ fontSize: 13 }}>Expires {new Date(code.expiresAt).toLocaleTimeString()}. Run on the PC:</p>
            <pre className="code">{cmd}</pre>
            <button className="btn" type="button" onClick={() => void navigator.clipboard?.writeText(cmd)}>
              Copy command
            </button>
          </div>
        )}
        {msg && <p className="muted" role="alert">{msg}</p>}
      </section>

      <section className="card panel" aria-label="Devices">
        <h2>Linked devices</h2>
        {devices.length === 0 ? (
          <p className="muted">No devices yet.</p>
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>Name</th>
                  <th>State</th>
                  <th>Last seen</th>
                  <th>Collector</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {devices.map((d) => {
                  const state = deviceStateOf({ ...d }, new Date(now));
                  return (
                    <tr key={d.id}>
                      <td>
                        <strong>{d.name}</strong>
                        <div className="faint" style={{ fontSize: 12 }}>{d.platform ?? ''}</div>
                      </td>
                      <td>
                        <span className="row" style={{ gap: 6 }}>
                          <span className={`dot dot-${state}`} aria-hidden="true" />
                          {STATE_TEXT[state]}
                        </span>
                        {d.lastResumeGapSeconds ? <div className="faint" style={{ fontSize: 12 }}>last resume after {Math.round(d.lastResumeGapSeconds / 60)} min gap</div> : null}
                        {d.lifecycle === 'restarted_after_crash' ? <div className="faint" style={{ fontSize: 12 }}>restarted after an unexpected exit</div> : null}
                        {d.clockSkewSeconds && Math.abs(d.clockSkewSeconds) > 120 ? <div className="faint" style={{ fontSize: 12 }}>clock off by {Math.round(d.clockSkewSeconds / 60)} min (corrected)</div> : null}
                      </td>
                      <td className="num">{d.lastSeenAt ? formatAgo(d.lastSeenAt, new Date(now)) : '—'}</td>
                      <td className="num">{d.collectorVersion ?? '—'}</td>
                      <td style={{ whiteSpace: 'nowrap' }}>
                        <button className="btn btn-ghost" type="button" onClick={() => void rename(d)}>
                          Rename
                        </button>
                        <button className="btn btn-danger" type="button" onClick={() => void revoke(d)}>
                          Revoke
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
