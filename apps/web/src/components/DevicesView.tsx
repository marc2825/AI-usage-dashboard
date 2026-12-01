'use client';

import { useState } from 'react';
import { formatAgoJa } from '@aiusage/core/format';
import { deviceStateOf } from '@aiusage/core/view';
import { api, useMounted, useTick } from '@/lib/client';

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

const STATE_TEXT: Record<string, string> = {
  online: 'オンライン',
  late: '遅延（スリープまたはオフライン？）',
  offline: 'オフライン',
  stopped: '停止（正常終了）',
  never: '未同期',
};

export function DevicesView({ initial, origin }: { initial: DeviceRow[]; origin: string }) {
  const [devices, setDevices] = useState(initial);
  const [code, setCode] = useState<{ code: string; expiresAt: string } | null>(null);
  const [name, setName] = useState('');
  const [msg, setMsg] = useState<string | null>(null);
  const now = useTick(15_000);
  const mounted = useMounted();

  const reload = async () => setDevices((await api<{ devices: DeviceRow[] }>('/devices')).devices);
  const newCode = async () => {
    setMsg(null);
    try {
      setCode(await api('/devices/pairing-codes', { method: 'POST', body: name ? { deviceName: name } : {} }));
    } catch (e) {
      setMsg(e instanceof Error ? e.message : '失敗しました');
    }
  };
  const revoke = async (d: DeviceRow) => {
    if (!confirm(`「${d.name}」の連携を解除しますか？ トークンはすぐに使えなくなります。アカウントのデータは残ります。`)) return;
    await api(`/devices/${d.id}`, { method: 'DELETE' });
    await reload();
  };
  const rename = async (d: DeviceRow) => {
    const n = prompt('PC の名前', d.name);
    if (!n || n === d.name) return;
    await api(`/devices/${d.id}`, { method: 'PATCH', body: { name: n } });
    await reload();
  };

  const cmd = code ? `aiusage cloud link --server ${origin} --code ${code.code}${name ? ` --name "${name.replace(/"/g, '')}"` : ''}` : '';
  return (
    <div>
      <section className="section" aria-labelledby="add-h">
        <h2 id="add-h">PC を追加</h2>
        <ol className="muted" style={{ paddingLeft: 20, marginTop: 0, fontSize: 14 }}>
          <li>
            PC にコレクターを入れ（Node.js 22 以上。docs/setup-windows.md 参照）、<span className="code">aiusage doctor</span> で確認します。
          </li>
          <li>ここで使い捨てのペアリングコードを作ります（10分間有効）。</li>
          <li>
            表示されたコマンドを PC で実行し、コレクターを起動します: <span className="code">aiusage daemon</span>
          </li>
        </ol>
        <div className="row">
          <input className="input" style={{ maxWidth: 260 }} placeholder="PC の名前（任意）" value={name} onChange={(e) => setName(e.target.value)} maxLength={120} aria-label="PC の名前" />
          <button className="btn btn-primary" type="button" onClick={() => void newCode()}>
            ペアリングコードを作成
          </button>
        </div>
        {code && (
          <div style={{ marginTop: 16 }}>
            <div className="big-code n" aria-label="ペアリングコード">
              {code.code}
            </div>
            <p className="muted" style={{ fontSize: 13 }}>
              {mounted ? new Date(code.expiresAt).toLocaleTimeString('ja-JP', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }) : ''} まで有効。PC で実行:
            </p>
            <pre className="code">{cmd}</pre>
            <button className="btn btn-sm" type="button" onClick={() => void navigator.clipboard?.writeText(cmd)}>
              コマンドをコピー
            </button>
          </div>
        )}
        {msg && (
          <p className="muted" role="alert">
            {msg}
          </p>
        )}
      </section>

      <section className="section" aria-labelledby="list-h">
        <h2 id="list-h">連携中の PC</h2>
        {devices.length === 0 ? (
          <p className="muted">まだありません。</p>
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>名前</th>
                  <th>状態</th>
                  <th>最終確認</th>
                  <th>コレクター</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {devices.map((d) => {
                  const state = deviceStateOf({ ...d }, new Date(now));
                  return (
                    <tr key={d.id}>
                      <td>
                        <strong style={{ fontWeight: 500 }}>{d.name}</strong>
                        <div className="faint" style={{ fontSize: 12 }}>{d.platform ?? ''}</div>
                      </td>
                      <td>
                        <span className="row" style={{ gap: 8 }}>
                          <span className={`dot dot-${state}`} aria-hidden="true" />
                          {STATE_TEXT[state]}
                        </span>
                        {d.lastResumeGapSeconds ? <div className="faint" style={{ fontSize: 12 }}>直近の復帰: {Math.round(d.lastResumeGapSeconds / 60)} 分の空白のあと</div> : null}
                        {d.lifecycle === 'restarted_after_crash' ? <div className="faint" style={{ fontSize: 12 }}>予期しない終了から再起動</div> : null}
                        {d.clockSkewSeconds && Math.abs(d.clockSkewSeconds) > 120 ? <div className="faint" style={{ fontSize: 12 }}>時計のずれ {Math.round(d.clockSkewSeconds / 60)} 分（補正済み）</div> : null}
                      </td>
                      <td className="n">{d.lastSeenAt ? formatAgoJa(d.lastSeenAt, new Date(now)) : '—'}</td>
                      <td className="n">{d.collectorVersion ?? '—'}</td>
                      <td style={{ whiteSpace: 'nowrap' }}>
                        <button className="btn btn-ghost btn-sm" type="button" onClick={() => void rename(d)}>
                          名前を変更
                        </button>
                        <button className="btn btn-danger btn-sm" type="button" onClick={() => void revoke(d)}>
                          連携解除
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
