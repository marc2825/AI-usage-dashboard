# AI Usage Dashboard

複数の AI サービス・複数アカウント・複数 PC の **使用制限（クォータ）・残量・リセット時刻** を 1 か所で確認するためのツール群です。

- **Web ダッシュボード**（PC / iPhone, PWA, ダーク/ライト）
- **Windows デスクトップ widget + タスクトレイ**（Tauri）
- **iPhone ホーム画面 / ロック画面 widget**（Scriptable — Apple Developer 登録・Mac 不要）
- **Collector**（各 PC で動く `aiusage` CLI/daemon。Windows / WSL / macOS / Linux）

| Web（一覧） | Web（時計） | Web（iPhone） |
|---|---|---|
| ![dashboard](docs/images/dashboard-desktop.png) | ![clock](docs/images/dashboard-clock-desktop.png) | ![iphone](docs/images/dashboard-iphone-dark.png) |

| Windows widget（一覧 / 時計） | iPhone widget（Scriptable, プレビュー） |
|---|---|
| ![widget](docs/images/windows-widget-dark.png) ![widget dial](docs/images/windows-widget-dial.png) | ![scriptable](docs/images/iphone-widgets-preview.png) |

*画像はすべて架空のデモデータです。*

## 画面の読み方

- **使える / 回復待ち / 取得できない** の 3 グループに分けて表示します。上部の数字はグループの件数で、押すとそのグループだけに絞り込めます。
- **使える量** = 5時間枠と週間枠のうち **少ない方**（実際に使える量）。設定のしきい値（既定 20%）未満のアカウントは「回復待ち」になり、先頭の数字が **回復する時刻** に変わります。
- モデル別の枠（例: Claude の Fable 週間枠）が親の枠に制限されているときは、実際に使える値（例: 週間枠 19% → Fable も 19%）と「週間枠が上限」を表示します。
- **時計**（一覧 / 時計の切り替え、キー `T`）: 12時間の文字盤に、今（針）から各アカウントの 5時間枠リセットまでを弧で描きます。回復待ちのアカウントは太い赤の弧。下に週間枠のリセットを 8 日間の帯で表示します。Windows widget と iPhone widget（パラメータ `dial`、ロック画面の円形）にも同じ時計があります。
- キーボード: `/` 検索、`R` 更新、`↑↓` 移動、`Enter` 詳細、`T` 時計、`Esc` 閉じる。
- 既定はダークテーマ。ライト / 端末に合わせる は 設定（または上部の「ダーク」）で切り替えます。

## 特長

- **資格情報に触れない**: 各サービスへのログインは公式ツール（Codex CLI, Claude Code, agy, grok）に任せ、Collector は公式の出力（Codex app-server、Claude Code / Antigravity の status-line JSON 等）だけを読みます。パスワード・Cookie・OAuth トークン・API キー・会話内容をクラウドへ送りません。
- **複数アカウント・複数 PC**: `CODEX_HOME` / `CLAUDE_CONFIG_DIR` でアカウントを分離。同じアカウントを複数 PC が報告しても、ユーザー毎の HMAC fingerprint で 1 つに統合し、同じ使用枠は二重計上しません。
- **正直な表示**: 不明は「—」、ゼロは「0%」。観測時刻を必ず表示し、古いデータは stale、観測後にリセットされた枠は値を隠します。推定値を実測値として出しません。
- **オフライン耐性**: PC はオフライン中もローカルに蓄積して復帰後に再送。iPhone / widget は最後の値をキャッシュ時刻付きで表示。
- **無料枠で運用可能**: Vercel Hobby + Neon Free、またはセルフホスト（DB サーバー不要の PGlite 組み込みモードあり）、クラウドなしのローカルオンリーも可。

## 対応状況（詳細は [docs/provider-feasibility.md](docs/provider-feasibility.md)）

| サービス | 取得方法 | 状態 |
|---|---|---|
| OpenAI Codex（CLI / App / IDE 共有枠, 追加クレジット, モデル別枠） | 公式 `codex app-server` (`account/rateLimits/read`) | 実装済み（プロトコルは実バイナリで検証、実データは未検証） |
| Anthropic Claude / Claude Code（5時間, 週間, spend limit） | Claude Code 公式 status-line `rate_limits` | 実装済み（未検証） |
| Claude モデル別週間枠（Sonnet / Fable）・Usage credits | 公式 `claude /usage` の出力解析（opt-in・実験的） | 実装済み（未検証） |
| Google Antigravity（モデル別枠） | agy 公式 status-line / `agy -p /usage --output-format json`（opt-in） | 実装済み・実験的（未検証） |
| xAI Grok Build / SuperGrok | `grok agent stdio`（ACP）`_x.ai/billing` | 実装済み・実験的（未検証） |
| ChatGPT Web / Gemini アプリ / Google AI credits / Grok Web | 公式の機械可読経路なし | 手動入力 |
| OpenRouter | 公式 API | 実装済み |
| CodexBar / Win-CodexBar の結果 | `codexbar usage --format json` 取り込み（opt-in） | 実装済み |
| Claude OAuth usage API・ブラウザ Cookie 方式 | 規約上の懸念（Anthropic は第三者による資格情報の利用を禁止） | **実装しない** |

## クイックスタート

```bash
# 前提: Node.js 22+, pnpm（corepack enable）
pnpm install
pnpm test

# ダッシュボードをローカルで起動（組み込み DB）
pnpm --filter @aiusage/web build
cd apps/web && DATABASE_URL=pglite:./data/pglite npx next start   # http://localhost:3000/setup

# Collector
pnpm --filter @aiusage/collector run pack:tarball && npm install -g ./dist/aiusage-collector-0.1.0.tgz
aiusage account add codex --id openai-a --label "OpenAI A"
aiusage account add claude --id anthropic-a --label "Anthropic A" && aiusage claude install-statusline
aiusage doctor && aiusage collect
aiusage cloud link --server https://<dashboard> --code <pairing code>
aiusage daemon --serve        # または: aiusage autostart install
```

## ドキュメント

| ドキュメント | 内容 |
|---|---|
| [docs/competitive-analysis.md](docs/competitive-analysis.md) | 既存 OSS・サービスの調査と再利用方針 |
| [docs/provider-feasibility.md](docs/provider-feasibility.md) | プロバイダー別の取得方法・規約・分類 |
| [docs/architecture.md](docs/architecture.md) | 全体構成・技術選定・データモデル・同期設計・API |
| [docs/security.md](docs/security.md) | 脅威モデルと対策 |
| [docs/setup-windows.md](docs/setup-windows.md) | Collector と Windows widget の導入 |
| [docs/setup-iphone.md](docs/setup-iphone.md) | Scriptable widget と PWA の導入 |
| [docs/deployment.md](docs/deployment.md) | Vercel + Neon / セルフホスト / ローカルオンリー |
| [docs/testing.md](docs/testing.md) | テストの実行方法・結果・検証状況 |
| [docs/licensing.md](docs/licensing.md) | ライセンスと依存関係 |
| [docs/status.md](docs/status.md) | 現状報告（検証状況・既知の制約・ユーザー作業） |
| [ROADMAP.md](ROADMAP.md) / [CHANGELOG.md](CHANGELOG.md) | 今後の予定 / 変更履歴 |

## リポジトリ構成

```
packages/core        共通データモデル・計算・表示ロジック（TypeScript）
packages/collector   aiusage CLI / daemon / プロバイダーアダプタ
apps/web             Next.js: API + ダッシュボード（PWA）
apps/widget-windows  Tauri v2: Windows デスクトップ widget + トレイ
apps/scriptable      iPhone 用 Scriptable スクリプト
docs/                調査・設計・運用ドキュメント
```

## 免責

本プロジェクトは OpenAI・Anthropic・Google・xAI とは無関係です。各サービスの名称は説明目的でのみ使用しています。使用制限の回避・自動アカウントローテーション・リクエストの自動振り分けは目的外です。

## License

MIT
