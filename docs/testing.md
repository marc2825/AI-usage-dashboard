# テスト (Testing)

## 実行方法

```bash
pnpm install
pnpm test                                   # 全パッケージの unit/integration
pnpm typecheck
pnpm --filter @aiusage/web build && pnpm --filter @aiusage/web test:e2e   # Playwright（desktop + iPhone 15）
cd apps/widget-windows/src-tauri && cargo test --lib                       # Rust（Linux では WebKitGTK 開発パッケージが必要）
pnpm --filter @aiusage/scriptable preview   # Scriptable widget の HTML プレビュー
```

## 結果（2026-11-29, 本開発環境 Linux x64 / Node 22.23 / Rust 1.97 で実行）

| スイート | 種別 | 件数 | 結果 |
|---|---|---|---|
| `packages/core` | unit | 40 | ✅ pass |
| `packages/collector` | unit + integration（偽 `codex app-server` / 偽 ACP エージェントを子プロセスとして起動、ローカル HTTP API） | 52 | ✅ pass |
| `apps/web` API | integration（PGlite インメモリ, 実 SQL） | 24 | ✅ pass |
| `apps/web` collector↔cloud | integration（実 collector コード → HTTP → 実 API ハンドラ） | 1 | ✅ pass |
| `apps/web` E2E | Playwright, `next start`（本番ビルド）, desktop 1280×900 と iPhone 15 | 10 | ✅ pass |
| `apps/widget-windows` frontend | unit（render / notify） | 8 | ✅ pass |
| `apps/widget-windows` Rust | unit | 4 | ✅ pass（`cargo check` 警告 0） |
| `apps/scriptable` | モック Scriptable ランタイム（レイアウト寸法計測を含む） | 29 | ✅ pass |
| `pnpm audit` | 依存脆弱性 | – | ✅ 0 件（本番・開発とも） |
| `cargo audit` | 依存脆弱性（514 crate） | – | ✅ 脆弱性 0 件 / unmaintained 警告 4 件（chrono, zbus_names, zvariant, zvariant_derive: Tauri の推移的依存、修正版なし） |

## 要件とテストの対応

| 要件 | テスト |
|---|---|
| 同一サービスの複数アカウントが混同されない | collector `codex.test.ts` "collects two accounts with separate CODEX_HOME…", `claude.test.ts` "…configured CLAUDE_CONFIG_DIR…", web "keeps several accounts of the same provider separate" |
| 同じアカウントの複数端末登録が重複計上されない | web "merges the same account from two devices…", collector-integration（2 PC → 1 アカウント） |
| 共有クォータが二重計上されない | web 同上（プールは 1 行）、core "orders parent pools before child pools"、scriptable "never shows child pools…" |
| 残量 0 と不明が区別される | core `quota.test.ts`, `view.test.ts`, web "preserves unknown vs zero end-to-end", scriptable "keeps unknown separate from zero" |
| リセット時刻が正しく表示される | collector `timeparse`（TZ・DST・年跨ぎ）, codex/claude マッピング, E2E "Reset in 2h" |
| 認証期限切れを検知できる | collector codex "reports auth_required…", openrouter, web "shows auth errors per device…" |
| API 取得失敗時に過去のデータが保持される | collector "times out a hanging app-server and keeps previous data", widget/scriptable オフラインキャッシュ |
| 古いデータを明示できる | core freshness, web "flags stale data and hides values after a reset…", widget `livePool`, scriptable "hides values whose window reset…" |
| 不正な同期リクエストが拒否される | web "accepts snapshots, is idempotent per batch and validates input strictly", oversized/content-type |
| 他ユーザーのデータを閲覧できない | web "a user can never see or modify another user’s data" |
| 読み取り専用トークンで書き込みできない | web "only device tokens can write…", E2E "widget token: read-only access", Rust token 検証, scriptable setup |
| 機密情報がログやクラウドに送信されない | collector "sync payload … contains no credentials, paths or raw emails", status-line drop テスト, core redact, web エラーメッセージの redact |
| PC・スマートフォンの双方で正常に表示される | E2E desktop + iPhone 15（横スクロールなしを検査、スクリーンショット） |
| 各 Widget サイズで情報が適切に収まる | scriptable "layout fits every widget size"（6 ファミリ × 1/6/30 アカウント・長いラベル） |
| 同期競合時に最新データが失われない | web "merges…never lets older data overwrite newer data", collector `mergePools` |
| ネットワーク切断時に異常終了しない | collector "keeps the outbox and backs off when the network is down (no crash)", widget/scriptable オフライン |

## 実機・実アカウントでの検証状況（区別して記載）

| 項目 | 状況 |
|---|---|
| Codex app-server プロトコル | **実バイナリ（@openai/codex 0.172.0）で検証**: 未ログイン状態でのハンドシェイク、`account/read` = null、`account/rateLimits/read` の認証エラーを Collector 経由で確認。**ログイン済みアカウントでの実データ取得は未検証**（本環境でログインしていない） |
| Claude Code status line | 公式ドキュメントのスキーマに基づくモックで検証。**実 Claude Code での検証は未実施** |
| `claude /usage` プローブ | CodexBar のテストフィクスチャに基づくモックで検証。**未検証** |
| Antigravity / Grok | 二次資料のフォーマットに基づくモックで検証。**未検証** |
| Web ダッシュボード | 本番ビルド + Playwright（Chromium, desktop / iPhone 15 エミュレーション）で検証。**実 iPhone Safari では未検証** |
| Windows widget | Linux で `cargo check`/`cargo test`、Xvfb 上で実アプリを起動しウィンドウ・初回設定画面を確認。**Windows 実機・インストーラーのビルドは未検証**（CI の windows ジョブで実行予定） |
| Scriptable widget | モックランタイムで検証。**実機 Scriptable では未検証** |
| Vercel / Neon デプロイ | **未実施**（ユーザー操作が必要） |
| セルフホスト | `next start` + PGlite（ディスク）で永続化を検証。Docker は未検証 |

## 実アカウントでの確認手順（ユーザー向け）

```bash
aiusage doctor
aiusage collect --json > usage.json   # 個人情報: メールはマスクされますが、共有前に内容を確認
```

結果の `accounts[].pools` に期待する使用枠（5h / Weekly / Fable 等）が出ているか、ダッシュボードの値と公式 Usage ページの値が一致するかを確認してください。
