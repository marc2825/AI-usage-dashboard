# アーキテクチャ (Architecture)

## 1. 全体構成

```
 ┌───────────────────────── PC (Windows / WSL / macOS / Linux) ─────────────────────────┐
 │                                                                                      │
 │  Codex CLI ──(app-server JSON-RPC)──┐                                                │
 │  Claude Code ──(status-line JSON)───┤      aiusage collector (Node.js, TypeScript)    │
 │  agy CLI ──(status-line JSON)───────┼──▶  adapters → local store (state/outbox)       │
 │  grok CLI ──(ACP _x.ai/billing)─────┤      daemon: schedule · backoff · sleep/crash   │
 │  CodexBar CLI / manual / OpenRouter ┘      detection · local API 127.0.0.1:47820      │
 │                                                  │                   │               │
 │                     Windows widget (Tauri) ◀─────┘ local mode        │ HTTPS sync    │
 └──────────────────────────────────────────────────────────────────────┼───────────────┘
                                                                        ▼
                              ┌─────────── Cloud (Vercel + Neon, または self-host) ───────────┐
                              │ Next.js: /api/v1/* (sync, widget, latest, history, devices…)  │
                              │          Dashboard (PWA)                                       │
                              │ Postgres (Neon) / PGlite (embedded)                            │
                              └───────────────┬───────────────────────┬───────────────────────┘
                                              │ read-only token       │ session cookie
                              iPhone Scriptable widget          Browser (PC / iPhone)
                              Windows widget (cloud mode)
```

- **認証情報はPCから出ない**: 各AIサービスへの認証は公式クライアント（Codex CLI, Claude Code, agy, grok）が行い、Collector はその出力だけを受け取る。クラウドには正規化された Usage と最小限のメタデータだけを送る。
- **クラウド障害・PC停止に強い**: PC 側はオフラインでもローカルに保存し続け（outbox）、復帰時に再送。iPhone は最後に同期された値を、観測時刻と鮮度表示付きで表示する。
- **ローカルオンリー運用**: クラウドを使わず、Collector のローカル API を Windows widget が直接読むことも可能。

## 2. リポジトリ構成

| パス | 内容 | 主な技術 |
|---|---|---|
| `packages/core` | 共通データモデル（zod スキーマ）、クォータ計算、鮮度判定、表示用 view-model、フォーマット、秘密情報マスキング | TypeScript, zod |
| `packages/collector` | `aiusage` CLI / daemon / アダプタ / ローカル API | Node.js 22, commander, esbuild（単一ファイルにバンドル） |
| `apps/web` | クラウドバックエンド（API）+ Web ダッシュボード（PWA） | Next.js 16 (App Router), React 19, Drizzle ORM, postgres.js / PGlite |
| `apps/widget-windows` | Windows デスクトップ widget + タスクトレイ | Tauri v2 (Rust) + Vite + TypeScript |
| `apps/scriptable` | iPhone ホーム画面 / ロック画面 widget | Scriptable (JavaScript) |
| `docs/` | 調査・設計・運用ドキュメント | |

## 3. 技術選定と理由

| 決定 | 理由 | 検討した代替 |
|---|---|---|
| Collector を **TypeScript/Node.js** で実装 | Codex CLI・Claude Code・Gemini CLI は npm で配布されており対象ユーザーの PC に Node が既にある可能性が高い。core のスキーマをサーバー・ダッシュボード・widget と共有でき、型の不一致を防げる。esbuild で依存ゼロの単一ファイルに出来る | Rust（配布は楽だが共有型が二重管理になる）、Python（Windows 配布と型共有が弱い） |
| バックエンド = **Next.js Route Handlers（単一 catch-all）+ フレームワーク非依存ハンドラ** | `Request → Response` の純関数として実装したため、テストから直接呼べ、Vercel / Node / 将来の Workers へ移植しやすい | Hono 単体、Express |
| DB = **Postgres（Neon）+ Drizzle**、ローカル/セルフホストは **PGlite** | 第一候補（Neon）に合わせつつ、同じスキーマ・同じ SQL を組み込み PGlite でも動かせる（テスト・セルフホスト・デモで DB サーバー不要） | Supabase（7 日無アクセスで一時停止）、Cloudflare D1（SQLite 方言でスキーマ二重化） |
| ホスティング第一候補 = **Vercel Hobby + Neon Free** | 個人利用で無料枠に収まる見込み（§8 参照）。ただし Neon の CU-hours 上限に注意 | Cloudflare Workers + D1（無料枠は広いが方言・ランタイム差分）、自宅サーバー + Tailscale |
| Windows widget = **Tauri v2** | 軽量（WebView2）・トレイ・自動起動・window-state・通知が公式プラグインで揃う。ネットワークとトークンを Rust 側に閉じ込められる | Rainmeter（スキン言語・トークンの安全な保存が困難、HTTPS+Bearer の扱いが弱い）、Electron（重い）、WinUI（Windows 専用で他 OS に流用できない） |
| iPhone = **Scriptable** | Apple Developer Program 不要・Mac 不要でホーム画面 widget を表示可能。Keychain API あり | WidgetKit ネイティブ（有料登録と Mac が必要。API は独立させたので将来移行可能） |
| UI ライブラリを使わない（素の CSS + 自作 SVG チャート） | 依存とバンドルを最小化、PWA/CSP と相性が良い | Tailwind, Recharts |

## 4. データモデル

要件の概念と実装の対応:

| 概念 | 実装 |
|---|---|
| User | `users`（`account_salt` = アカウント fingerprint 用 HMAC 鍵, `settings` = 閾値・鮮度・メール表示・保持期間） |
| Provider | `packages/core/src/providers.ts`（静的レジストリ: 名前・色・公式 Usage ページ・サービス） |
| Account | `accounts`（`(user_id, provider, fingerprint)` で一意。`label`=Collector 報告名、`display_name`=ユーザー上書き、`favorite`/`hidden`/`sort_order`） |
| Subscription | `subscriptions`（プラン名・料金・通貨・月額/年額・更新日・メモ） |
| Device | `devices`（最終確認時刻、間隔、lifecycle、スリープ復帰ギャップ、時計ずれ、失効） |
| QuotaPool | `quota_pools`（`(account_id, key)` で一意。単位・ウィンドウ種別/秒数・対象モデル・共有先・親プール） |
| Model | `quota_pools.models`（プールの対象モデル）/ `accounts.models`。モデル名はハードコードしない |
| UsageSnapshot | `usage_snapshots`（履歴, `(pool_id, snapshot_id)` で重複排除）+ `pool_latest`（最新値） |
| SyncEvent | `sync_events`（`(device_id, batch_id)` で冪等性を保証） |
| NotificationRule | `notification_rules`（閾値・チャネル。widget は payload の `thresholds` を使用） |

### QuotaPool の表現力

| 要件 | 表現 |
|---|---|
| 使用量 / 上限 / 残量 / 使用率 / 残量率 | `used` / `limit` / `remaining` / `usedPercent`（残量率は計算: `remainingPercentOf`） |
| 単位 | `percent`, `requests`, `messages`, `tokens`, `credits`, `usd`, `compute`, `unknown` |
| ウィンドウ | `rolling`（`windowSeconds`）, `daily`, `weekly`, `monthly`, `billing_period`, `none`（残高）, `dynamic`, `unknown` |
| モデル専用枠 / 複数モデル共有枠 | `models: string[]` / `sharedWith: string[]`（例: Claude の枠は `claude.ai, claude-code, claude-desktop` で共有） |
| 枠の入れ子（Fable は週間枠の 50% まで等） | `parentKey`（子は合算しない。UI は親の後に表示し、small widget では子を出さない） |
| 無制限 / 上限不明 / 残量不明 | `status: unlimited` / `limit: null` / `usedPercent: null` + `status: unknown` |
| 取得元・信頼性 | `source {adapter, method, detail, clientVersion}` / `confidence: official · official_unstable · manual · imported · estimated` |

**不変条件**

1. 不明は `null`、既知のゼロは `0`。表示は「Unknown / —」と「0% (Exhausted)」で区別する（テスト: core `quota.test.ts`, web `api.test.ts` "preserves unknown vs zero"）。
2. 異なる単位のプールは合算しない。ダッシュボードに合計値は存在しない。
3. 鮮度判定は各プールの `observedAt`（プロバイダー値の観測時刻）だけで行う。`resetsAt` が観測後に過ぎていれば `reset_passed` として値を**表示しない**（過去の残量を最新のように見せない）。

## 5. 同期設計

### 5.1 Collector 側

- **スケジュール**: アカウント毎の間隔（アダプタ既定: codex 600 秒, claude/antigravity 60 秒（ローカルファイル読み）, grok/openrouter 900 秒, `/usage` プローブは最短 900 秒）。15 秒毎の tick で期限到来分のみ実行。
- **バックオフ**: 成功/データなし → 通常間隔。`auth_required`/`not_installed`/`unsupported` → 30 分以上。その他エラー → 間隔 × 2^失敗回数（上限 6 時間）。±10% ジッター。
- **差分同期**: プールの値が変わった時は即時キュー、変化がなければ `heartbeatSeconds`（既定 900 秒）毎に「まだこの値である」ことを再送。
- **オフライン**: outbox（NDJSON、上限 5000 件、最新値は常に保持）に溜め、復帰後に最大 400 件/リクエストで送信。失敗時は 60 秒から指数バックオフ（上限 1 時間）。
- **異常の区別**:
  - スリープ/休止: tick 間隔のギャップ検出 → `lifecycle: resumed`, `resumedAfterSeconds`
  - 異常終了: 前回 `running: true` のまま再起動 → `restarted_after_crash`
  - 正常停止: SIGINT/SIGTERM で最終同期 `lifecycle: stopping`
  - 認証切れ / CLI 未導入 / API 失敗: アカウント状態 `auth_required` / `not_installed` / `error(code)`
  - PC 停止・ネットワーク断: サーバー側で最終確認時刻から `late`（2×間隔+2 分超）/`offline`（6 時間超）

### 5.2 サーバー側（`apps/web/src/server/services/ingest.ts`）

1. デバイストークン認証（書き込み専用・自デバイスのみ）。
2. `sync_events (device_id, batch_id)` に挿入できなければ重複バッチ → no-op（再送で二重計上しない）。
3. 時計ずれ = サーバー時刻 − `sentAt`。120 秒超なら `observedAt` を補正、未来の観測はサーバー時刻にクランプ。
4. アカウントを `(user_id, provider, fingerprint)` で upsert → **複数 PC からの同一アカウントは 1 行に統合**。
5. プールを `(account_id, key)` で upsert → **同じ枠を複数経路・複数 PC が報告しても 1 行**（二重計上なし）。
6. `pool_latest` は `observed_at` が新しい時だけ更新（`ON CONFLICT … WHERE observed_at < excluded`）→ **古いデータで上書きされない**。
7. 履歴は `(pool_id, snapshot_id)` で重複排除し、値が同じで 15 分以内なら間引く。

### 5.3 アカウントの重複排除（fingerprint）

```
fingerprint = HMAC-SHA256(user.account_salt, "<provider>:<stable id>")[0..32]
```

- `stable id` は各アダプタが公式出力から得る非秘密の識別子（Codex: `accountId`、Claude: `.claude.json` の `oauthAccount.accountUuid`、Antigravity: status-line の `email`）か、ユーザーが設定した `identity`。
- `account_salt` はペアリング時にそのユーザーの全デバイスへ配布される → 同じアカウントは全 PC で同じ fingerprint、別ユーザーとは衝突しない。生のメールアドレスや UUID はサーバーに送らない（メールは既定でマスク済みのみ）。
- 識別子が得られない場合は `identityKind: local`（デバイス毎に別アカウント扱い）とし、誤統合より安全側に倒す。

## 6. API（`/api/v1`）

| メソッド・パス | 認証 | 用途 |
|---|---|---|
| `GET /health` | なし | 死活監視 |
| `GET /auth/state` / `POST /auth/setup` / `POST /auth/signup` / `POST /auth/login` / `POST /auth/logout` / `POST /auth/password` | – / セッション | 認証 |
| `POST /devices/pairing-codes` | セッション | 10 分有効・1 回限りのペアリングコード発行 |
| `POST /devices/pair` | ペアリングコード | デバイス登録 → デバイストークン + account salt |
| `GET /devices` / `PATCH /devices/:id` / `DELETE /devices/:id` | セッション | 一覧・改名・失効 |
| `POST /sync` | **デバイストークンのみ** | Usage 同期 |
| `GET /usage/latest` / `GET /usage/history` | セッション or widget トークン | 最新値（詳細）/ 履歴 |
| `GET /widget` | セッション or widget トークン | ウィジェット用の軽量 payload（ETag 対応、`sort`, `limit`, `pools`, `provider`, `favorites`, `account`） |
| `GET/PATCH /accounts/:id`, `DELETE /accounts/:id`, `PUT /accounts/:id/subscription`, `POST /accounts/reorder` | セッション | アカウント管理 |
| `GET/PATCH /settings`, `GET/POST/DELETE /tokens`, `GET/POST/DELETE /notification-rules` | セッション | 設定・widget トークン・通知ルール |
| `GET/POST /cron/cleanup` | `CRON_SECRET` | 保持期間を過ぎた履歴等の削除 |

ウィジェット payload（`WidgetPayload`, `packages/core/src/view.ts`）は Windows widget・Scriptable・将来のネイティブ iOS アプリ共通の契約。サーバーで優先度順に並べ、残量・レベル・鮮度・リセットまでの秒数を計算済みで返す。クライアントはキャッシュ表示時に `resetsAt` を再評価する。

## 7. UI

- ダッシュボード: サービス別グループ / アカウント別 / コンパクト / 全使用枠テーブル（モデル・使用枠別表示）、並び替え（お気に入り・順序 / 残量 / リセット）、お気に入り・表示順変更・非表示、詳細モード（取得元・信頼性）、リセットまでのカウントダウン、最終同期時刻、デバイス状態、認証切れバッジ、オフライン時キャッシュ表示。
- 色: 50% 以上 緑 `#0aac23` / 20–50% 黄 `#fbb315` / 20% 未満 赤 `#dc3c3d` / 不明 灰（斜線）。**常にアイコン + テキスト + 数値を併記**し色だけに依存しない。閾値はユーザー設定可能。
- 履歴グラフ: 単一軸（残量%）、十字線ツールチップ、表表示切替。推定値は描画しない。

## 8. 無料枠と運用コストの見積り（個人利用）

| 項目 | 見積り | 根拠 / 注意 |
|---|---|---|
| Vercel Hobby 関数呼び出し | 月数万回程度 | 同期 1 回/10–15 分/PC、iPhone widget 1 回/15–60 分、Windows widget 既定 5 分（ETag で 304） |
| Neon Free compute | **約 60–100 CU-hours/月（上限 100/プロジェクト）** | Neon は無通信 5 分でスケールtoゼロ。10–15 分毎の同期だと毎回起床し、0.25 CU × 起動時間が積み上がる |
| Neon storage | 数十 MB | 10 プール × 96 点/日 × 90 日 ≈ 9 万行 |

**Neon の CU-hours を節約する設定**: `heartbeatSeconds` を 1800 に、Windows widget を local モード（クラウドを読まない）にする、iPhone widget の更新は iOS 任せ（15 分以上）。上限を超えそうな場合は Neon の有料プラン、Supabase（ただし無料枠は 7 日無アクセスで停止）、自宅サーバーでのセルフホスト（PGlite / Postgres + Tailscale 等）を検討する（`docs/deployment.md`）。

## 9. 拡張方法（新しいプロバイダー）

1. `packages/collector/src/adapters/<name>.ts` に `Adapter` を実装（`collect(ctx) → Observation`）。プロセス起動は `ctx.proc`、HTTP は `ctx.fetch` を使う（テストで差し替え可能）。
2. 安全ポリシーを守る: 資格情報ファイル・Cookie を読まない、取得できない値は `null`、`confidence` を正しく付ける、同じ枠は既存アダプタと同じ `key` を使う。
3. `adapters/index.ts` と `config.ts` の `ADAPTER_IDS` に登録し、フィクスチャでテストを追加。
4. `docs/provider-feasibility.md` に取得経路と分類を追記。
