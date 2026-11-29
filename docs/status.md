# 現状報告 (Status) — 2026-11-29

「検証」の意味: 本報告での *実機検証* は、本開発環境（Linux コンテナ）で **実際のソフトウェア**（実 Codex CLI バイナリ、本番ビルドした Next.js、実ブラウザ、Tauri の実アプリ等）を動かして確認したことを指します。**ユーザーの実アカウント・実 PC（Windows）・実 iPhone での検証は行っていません**（本環境ではログインしていません）。

## 1. 実装済み・実機検証済み（本環境で実ソフトウェアを動かして確認）

- Codex app-server 連携: 実 `@openai/codex` 0.172.0 を Collector から起動し、JSON-RPC ハンドシェイク、未ログイン時の `account/read`（null）→「Sign-in required」、存在しない `CODEX_HOME` の検出を確認。
- Collector CLI: 依存ゼロの tarball をグローバルインストールして実行、status-line ブリッジに stdin で JSON を渡し保存内容から `cwd` 等が除外されることを確認、手動入力、`doctor`、ローカル API。
- Collector → HTTP → クラウド API → ダッシュボード: 2 台分の Collector コードでペアリング・同期し、同一アカウントが 1 件に統合されること（自動テスト）。
- Web ダッシュボード: 本番ビルド + `next start`、Playwright（Chromium）でデスクトップ / iPhone 15 エミュレーションの E2E 10 件、横スクロールなし、ダークモード。
- セルフホスト: `next start` + ディスク永続 PGlite でデータが再起動後も保持されること、セキュリティヘッダ（CSP, HSTS, X-Frame-Options 等）。
- Windows widget（Tauri）: Linux でビルド・`cargo test`、Xvfb 上で実アプリを起動しフレームレスウィンドウと初回設定画面が出ることを確認。ブラウザプレビューで描画確認。
- 依存の脆弱性監査: `pnpm audit` 0 件、`cargo audit` 脆弱性 0 件。

## 2. 実装済み・モック検証のみ

- Codex のレート制限データのマッピング（公式 JSON Schema に沿った偽 app-server）、セッションログフォールバック。
- Claude Code status-line `rate_limits` のマッピング（公式ドキュメントのスキーマ）、`claude /usage` テキスト解析（CodexBar のフィクスチャ形式）。
- Antigravity status-line / `agy -p /usage --output-format json`、Grok `_x.ai/billing`（偽 ACP エージェント）、CodexBar JSON 取り込み、OpenRouter（偽 fetch）。
- クラウド API の全機能（PGlite 上で実 SQL を実行する統合テスト 24 件: ユーザー分離・重複排除・古いデータの上書き防止・時計ずれ・冪等性・失効・レート制限・保持期間）。
- Scriptable widget（モック Scriptable ランタイム。全サイズの収まりを寸法計測）、Windows widget の描画・通知ロジック。

## 3. 実装済み・未検証

- Windows 上の動作全般: Task Scheduler による自動起動、npm `.cmd` シムの起動、Tauri の Windows ビルド・NSIS/MSI インストーラー、Windows 資格情報マネージャーへのトークン保存、DPI スケーリング・マルチモニター・通知・透明ウィンドウ。
- macOS の launchd 自動起動、WSL の systemd 自動起動。
- Vercel + Neon（postgres.js 経路, pooled 接続）、Vercel Cron、`vercel-build` でのマイグレーション。
- Docker イメージ / docker-compose。
- 実 iPhone: Scriptable 上の表示・Keychain・タップ動作、Safari の PWA インストールと Service Worker。
- 実アカウントでの各アダプタ（Codex ログイン済み、Claude Code、agy、grok、CodexBar）。

## 4. 条件付き対応

| 対象 | 条件 |
|---|---|
| Codex | Codex CLI 導入・ログイン済み。app-server は `[experimental]` 表記。keyring 保存時の CODEX_HOME 分離は未確認のため `cli_auth_credentials_store = "file"` 推奨 |
| Claude / Claude Code | Pro/Max/Ultra のみ `rate_limits` が出る。**Claude Code を使っている間だけ更新**。Fable 等モデル別枠・Usage credits は opt-in の `/usage` プローブ（テキスト解析・実験的）でのみ取得 |
| Antigravity | agy 使用中のみ更新（status line）。`/usage` JSON は未文書化（実験的）。複数アカウント分離方法は不明 |
| Grok | 公式 CLI の未文書化拡張メソッド（実験的）。モデル別上限は取得不可 |
| 複数 PC の統合 | プロバイダー側の識別子が取れること（取れない場合は `--identity` を設定） |
| Windows widget のクラウド表示 | 読み取り専用 widget トークンと HTTPS のダッシュボード |

## 5. 未対応（理由と代替）

| 項目 | 理由 | 代替 |
|---|---|---|
| Gemini CLI の自動取得 | 公式の非対話クォータ出力なし。内部 API は CLI の OAuth トークンと埋め込み client secret が必要。個人/AI Pro/Ultra 向け OAuth は 2026-06 に終了（二次資料） | Antigravity アダプタ、手動入力 |
| Gemini アプリ / Google AI credits / ChatGPT Web / Grok Web の上限 | 公式の機械可読経路なし（Cookie 認証の内部 API のみ） | 手動入力（`aiusage manual set`）、ダッシュボードから公式 Usage ページへのリンク |
| Claude の OAuth usage API・Cookie 方式 | Anthropic 公式ドキュメントが第三者による Claude.ai 資格情報の収集・仲介を禁止 | status line + 公式 CLI `/usage` |
| OpenAI / Anthropic / Gemini API、Copilot、Cursor | 初期スコープ外 | ROADMAP |
| 高度な分析（消費速度、上限到達予測、未使用枠、費用対効果）・Web Push・更新日通知 | 初期段階では取得の正確性と widget を優先（要件に従う） | データモデルは対応済み（サブスクリプション・履歴・通知ルール） |
| スマホからの「今すぐ収集」 | Collector へのプッシュ経路がない | PC の widget の ↻ / `aiusage collect` |
| 日本語 UI | 初期は英語 UI | ROADMAP |

## 6. ユーザーによる作業が必要な項目

1. **GitHub リポジトリの作成と push**（本環境にはリモートがなく、コンテナは一定時間後に破棄されます。添付の git bundle から復元可能）。公開前に、コミットの作者メールアドレス（現在はアカウントのメール）と LICENSE の著作権者名を確認してください。
2. 自分の PC で `aiusage doctor` / `aiusage collect --json` を実行し、実アカウントで期待する使用枠が取れるか確認（`docs/testing.md`）。
3. Vercel・Neon のアカウント作成とデプロイ、環境変数（`DATABASE_URL`, `APP_URL`, `SETUP_TOKEN`, `CRON_SECRET`）の設定（`docs/deployment.md`）。
4. Windows widget のビルド（ローカルまたは CI）とコード署名の要否判断。
5. iPhone に Scriptable を入れ、widget トークンを作成して設定（`docs/setup-iphone.md`）。
6. 規約判断: Claude の OAuth usage API を使わない方針の確認（本実装では未対応のまま）。Antigravity / Grok の実験的経路を有効にするかの判断。
7. 本環境から閲覧できなかった一次資料の確認: developers.openai.com（App Server）、antigravity.google（CLI `/usage`）、Google の Gemini CLI deprecation ページ。

## 7. 既知の不具合・制約

- Neon Free の 100 CU-hours/月は、同期とポーリングの頻度次第で上限に近づく可能性（`docs/deployment.md` の節約策）。
- iOS の widget 更新は iOS 任せ（15〜60 分目安）でリアルタイムではない。
- Claude の値は Claude Code を使っていない間は更新されない（stale 表示になる）。
- `claude /usage` のリセット表記が日付のみ（例: "Nov 27"）の場合、時刻を推測せず `resetsAt` は空、テキストのみ表示。
- CSP が `script-src 'unsafe-inline'` を許可（Next.js のインラインスクリプト）。
- Windows の `secrets.json`（デバイストークン）は DPAPI 暗号化していない（ユーザープロファイルの ACL に依存）。
- CLI と daemon が同時に `state.json` を更新した場合、読み書きの間の短い競合で 1 回分の更新が失われる可能性（次回収集で回復）。
- widget トークンでの読み取りにもレート制限の DB 書き込みが発生する（DB 負荷・Neon 起床の要因）。
- iPhone の E2E は Chromium による iPhone 15 エミュレーション（実 WebKit ではない）。
- Windows widget の一部アイコンは絵文字（📌）でフォント依存。

## 8. 今後の改善候補

[ROADMAP.md](../ROADMAP.md) を参照。優先度順: 実アカウント検証 → Windows 実機・署名 → npm/Release 配布 → 本番デプロイ実測 → 通知（Web Push / 更新日）→ 分析機能 → 追加プロバイダー → 日本語 UI。
