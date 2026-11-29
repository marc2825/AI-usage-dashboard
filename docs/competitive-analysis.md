# 競合・参考OSS調査 (Competitive Analysis)

調査日: 2026-11-29 / 調査者: 開発エージェント

## 調査方法と限界

- GitHub リポジトリは `git clone --depth 1` で実際に取得し、README・ドキュメント・ソースコード・LICENSE・最終コミット日を確認した（下表の「最終コミット」は取得時点の HEAD の日付）。
- 一部の公式サイト（`developers.openai.com`、`antigravity.google`、`discuss.ai.google.dev`、`aimeter.cc` 等）は本開発環境のネットワークポリシーで名前解決できず、直接閲覧できなかった。該当箇所は二次情報（Web検索結果・OSSのドキュメントに引用された記述）であることを明記した。
- 機能の有無は「ドキュメントまたはコードで確認できたもの」を記載し、推測では埋めていない。「不明」は確認できなかったことを意味する。

## サマリー

| プロジェクト | 種別 / 言語 | ライセンス | 最終コミット | Windows | iPhone | クラウド同期 | 複数アカウント | CLI/JSON |
|---|---|---|---|---|---|---|---|---|
| [steipete/CodexBar](https://github.com/steipete/CodexBar) | macOS メニューバー + Linux CLI/Qt / Swift | MIT | 2026-11-21 | 公式なし（下記の派生あり） | WidgetKit は macOS のみ（iOS は派生フォーク） | なし（`codexbar serve` でローカルHTTP） | あり（Codex managed accounts, `codexProfileHomePaths`, token accounts） | あり（`codexbar usage --format json`, `serve`） |
| [janekbaraniewski/openusage](https://github.com/janekbaraniewski/openusage) (OpenUsage.sh) | ターミナルTUI + daemon / Go | MIT | 2026-11-23 | インストールスクリプトあり（主対象は macOS/Linux） | なし | なし（ローカル SQLite、Prometheus hub） | 設定で複数 account 定義可 | あり（`daily --json` 等） |
| [medenmite/ai-usage-tracker](https://github.com/medenmite/ai-usage-tracker) | Windows トレイ + タスクバー widget / Python | **GPL-3.0** | 2026-08-07 | あり（主対象） | なし | なし（ローカル専用） | プロバイダー毎に明示接続 | ローカル API（127.0.0.1） |
| [acrdlph/cclimits](https://github.com/acrdlph/cclimits) | CLI / Python (stdlib) | MIT | 2026-08-01 | Python があれば可 | なし | なし | あり（`CLAUDE_CONFIG_DIR` 単位で一括表示） | あり（`--json`, `--html`） |
| AIMeter (aimeter.cc) | 商用アプリ（App Store "AI Usage Meter" と推定） | プロプライエタリ | 不明 | 不明 | あり（App Store） | 不明 | 不明 | 不明 |
| [Finesssee/Win-CodexBar](https://github.com/Finesssee/Win-CodexBar)（= nesszer/Win-CodexBar） | Windows トレイ / Rust + Tauri + TS | MIT | 2026-11-27 | あり（winget, Setup.exe, portable, **Windows CLI**） | なし | なし | CodexBar 準拠 | あり（CLI zip） |
| [hinneslung/CodexBar-for-Windows](https://github.com/hinneslung/CodexBar-for-Windows) | Windows トレイ / Swift CLI を WSL2 経由 | MIT | 2026-11-25 | あり（WSL2 必須） | なし | なし | CodexBar 準拠 | CodexBar CLI |
| [o1xhack/CodexBar](https://github.com/o1xhack/CodexBar) (CodexBar iOS) | CodexBar フォーク + iOS アプリ / Swift | MIT（App は App Store 配布） | 2026-11-25 | なし | あり（App Store, iCloud 同期） | **iCloud（Mac→iPhone）** | CodexBar 準拠 | CodexBar 準拠 |
| [zioder/TaskbarQuota](https://github.com/zioder/TaskbarQuota) | Windows タスクバー / C# | MIT | 2026-11-26 | あり（Microsoft Store） | なし | なし（明示的にクラウドなし） | 不明 | 不明 |
| [robinebers/openusage](https://github.com/robinebers/openusage) (OpenUsage, macOS) | macOS メニューバー / Swift | MIT | 2026-11-20 | なし | なし | なし | 不明 | 不明 |
| [T0mSIlver/starbridge](https://github.com/T0mSIlver/starbridge) | エージェント通知 + プラン残量 / TS, Android, Web | MIT | 2026-11-24 | CLI あり | Web（Android アプリあり） | **あり（E2E 暗号化、セルフホスト可）** | 不明 | CLI |
| [lenadweb/ai-limits](https://github.com/lenadweb/ai-limits) | CLI + TS SDK | MIT | 2026-11-11 | Node があれば可 | なし | なし | 不明 | あり |
| [ryoppippi/ccusage](https://github.com/ryoppippi/ccusage) | ローカル JSONL トークン集計 / TS→Rust | MIT | 2026-11-29 | 可 | なし | なし | ディレクトリ単位 | あり |
| [Maciek-roboblog/Claude-Code-Usage-Monitor](https://github.com/Maciek-roboblog/Claude-Code-Usage-Monitor) | ターミナル / Python | MIT | 2026-06-27 | 可 | なし | なし | なし | 一部 |
| [jens-duttke/usage-monitor-for-claude](https://github.com/jens-duttke/usage-monitor-for-claude) | Windows トレイ (Claude 専用) / Python | MIT | 2026-11-04 | あり | なし | なし | 不明 | 不明 |
| [64mb/codex-limits-widget](https://github.com/64mb/codex-limits-widget) | macOS WidgetKit (Codex 専用) | MIT | 2026-07-08 | なし | なし | なし | なし | — |
| [nek0der/CodexBarWin](https://github.com/nek0der/CodexBarWin) | Windows / C# WinUI + WSL2 | LICENSE ファイル未検出 | 2026-01-25 | あり | なし | なし | 不明 | — |

**結論（先出し）**: 「複数PCからの収集 → クラウド統合 → Windows デスクトップ widget + iPhone ホーム画面 widget（有料 Apple Developer 登録不要）+ 同一プロバイダー内の複数アカウント重複排除」を一体で提供する既存 OSS は見つからなかった。最も近いのは CodexBar iOS（iCloud 同期だが Mac 必須・App Store 配布）と Starbridge（クラウド同期あり、ただし主目的はエージェント通知、iPhone ネイティブ widget なし）である。したがって **独自実装（ただしデータ取得は既存 OSS の知見と出力形式を最大限再利用）** とした。

---

## 1. CodexBar (steipete/CodexBar)

- **対応サービス**: 115 プロバイダー（Codex, OpenAI API, Claude, Gemini, Antigravity, Copilot, Cursor, Grok, xAI API, OpenRouter, Google Developer Program など）。
- **Usage取得方法**（プロバイダー毎に複数経路・自動フォールバック）:
  - Codex: ① PAT ② `$CODEX_HOME/auth.json` の OAuth トークンで `GET https://chatgpt.com/backend-api/wham/usage`（非公開エンドポイント）③ `codex -s read-only -a never app-server` の JSON-RPC (`initialize` → `account/read` → `account/rateLimits/read`)。任意で OpenAI Web ダッシュボード（Cookie）。
  - Claude: ① OAuth トークン（Keychain `Claude Code-credentials` または `~/.claude/.credentials.json`）で `GET https://api.anthropic.com/api/oauth/usage`（`anthropic-beta: oauth-2025-04-20`）② ブラウザ Cookie で `claude.ai/api/organizations/{org}/usage` ③ Claude CLI を PTY で起動し `/usage` 画面をパース（非PTYの `claude /usage` フォールバックもあり）。
  - Gemini: Gemini CLI の OAuth 資格情報 + CLI 同梱の OAuth client secret を抽出して `cloudcode-pa.googleapis.com/v1internal:retrieveUserQuota`（非公開）。Gemini アプリの 5時間/週間枠は Cookie で GraphQL。
  - Antigravity: ローカル language server プローブ、`agy -p /usage --output-format json`（agy 1.1.11 以降、とドキュメントに記載）、OAuth フォールバック。
  - Grok: 公式 Grok Build CLI の `grok agent stdio`（ACP）で拡張メソッド `_x.ai/billing`、`~/.grok/auth.json` トークンで CLI プロキシ REST、grok.com Cookie。
- **認証方式**: 既存 CLI の OAuth トークン再利用、ブラウザ Cookie 読み取り（opt-in）、API キー、デバイスフロー。
- **複数アカウント**: Codex managed accounts（専用 `CODEX_HOME` を作成・管理）、`codexProfileHomePaths`、token accounts、claude-swap 連携。
- **複数端末**: なし（端末ローカル）。`codexbar serve` でローカル HTTP API を提供し、周辺ツール（Stream Deck, ESP32 表示器, Android/Web の Starbridge 等）が利用。
- **Windows / iPhone**: 本体は macOS 14+ と Linux。Windows は派生（Win-CodexBar, CodexBar for Windows）。iPhone は o1xhack フォーク（App Store）。
- **クラウド同期**: なし（フォークで iCloud）。
- **CLI/JSON**: 充実（`usage --format json`, `cost`, `guard`, `serve`, `hooks`）。JSON 例: `{provider, source, usage: {primary: {usedPercent, windowMinutes, resetsAt}, secondary, tertiary, updatedAt, identity}, credits}`。
- **更新頻度**: Adaptive / 1, 2, 5, 15, 30 分。
- **メンテナンス**: 極めて活発（0.85.x 開発中）。
- **ライセンス**: MIT（本プロジェクトの MIT とも互換）。
- **セキュリティ上の懸念**:
  - 他アプリ（Claude Code / Codex / Gemini CLI）の OAuth トークン・ブラウザ Cookie を読み取る設計。CodexBar 自身は丁寧に制御しているが、Anthropic の公式ドキュメントは第三者による Claude.ai 資格情報の収集・保管・仲介を禁止している（[provider-feasibility.md](provider-feasibility.md) 参照）。
  - Gemini では CLI 同梱の OAuth client secret を抽出してトークンをリフレッシュする。
- **再利用可能なコンポーネント**:
  - 各プロバイダーの取得経路・フィールド名・エッジケースのドキュメント（本プロジェクトの Adapter 設計の一次参考資料）。
  - `codexbar usage --format json` の出力を取り込む **CodexBar import adapter**（本プロジェクトで実装、opt-in）。macOS/Linux の CodexBar CLI、Windows の Win-CodexBar CLI の両方を入力源として利用でき、115 プロバイダーへの対応を自前実装なしで得られる。
- **差別化可能性**: クラウド統合・複数PC集約・iPhone ホーム画面 widget（Mac 不要）・Windows デスクトップ widget・同一アカウントの重複排除・公式経路優先の取得ポリシー。

## 2. OpenUsage.sh (janekbaraniewski/openusage)

- **対応サービス**: 37（Claude Code, Codex CLI, Cursor, Copilot, Gemini CLI, Antigravity CLI, OpenRouter, OpenAI/Anthropic API(ヘッダプローブ), xAI 等）。
- **取得方法**: 主にローカルファイル解析（セッション JSONL・SQLite）、API キー、**status-line ブリッジ**（Claude Code / Antigravity CLI の公式 status-line JSON を受け取り保存）。Antigravity は「資格情報を読まず、公式の status-line フィードのみ」を明記。
- **認証方式**: ローカル自動検出、API キー環境変数。
- **複数アカウント**: 設定ファイルで account を複数定義可能。
- **複数端末 / クラウド**: なし（ローカル SQLite、daemon、Prometheus エクスポート）。
- **Windows / iPhone**: Windows はインストールスクリプト対象（主対象は macOS/Linux）、iPhone なし。
- **CLI/JSON**: `daily|weekly|monthly|session|blocks --json`、tmux / Claude Code statusline。
- **メンテナンス**: 活発（Dependabot 更新が継続）。
- **ライセンス**: MIT。
- **セキュリティ上の懸念**: 比較的少ない（資格情報非依存の経路を重視）。コスト推計はハードコードされた単価による推定値。
- **再利用**: Antigravity status-line ペイロード形式（`quota.{bucket}.remaining_fraction / reset_time / reset_in_seconds`, `plan_tier`, `email`）の知見。status-line ブリッジ方式そのもの（本プロジェクトも採用）。
- **差別化**: クラウド統合・モバイル/デスクトップ widget・複数PC。

## 3. AI Usage Tracker (medenmite/ai-usage-tracker)

- **対応サービス**: Claude, Codex, OpenCode, Antigravity, Kimi, Grok。
- **取得方法**: アプリ自身が PKCE OAuth を実行し、Anthropic の OAuth usage エンドポイント・ChatGPT usage エンドポイント・Code Assist quota エンドポイントを呼ぶ。ローカル JSONL から API 換算コストを推定（推定値と明示）。
- **認証方式**: 独自の OAuth ログインフロー（Claude, Codex, Google, xAI デバイス認可）。資格情報は Windows DPAPI で暗号化保存。
- **複数アカウント**: プロバイダー毎に明示接続。
- **複数端末 / クラウド**: なし（テレメトリなし、ローカル専用）。
- **Windows**: あり（単一 exe、タスクバー埋め込み widget、トレイ）。**iPhone**: なし。
- **CLI/JSON**: 127.0.0.1 のダッシュボード API（プロセスローカルトークン、CORS なし）。
- **メンテナンス**: 2026-08 以降更新なし（取得時点）。
- **ライセンス**: **GPL-3.0**。MIT の本プロジェクトにコードを取り込むと GPL 化が必要になるため、**コードは再利用しない**（設計の参考に留める）。
- **セキュリティ上の懸念**: 第三者アプリが Claude.ai ログインを自前で提供する構成は、Anthropic 公式ドキュメントの「第三者開発者は自分のアプリで Claude.ai ログインを提供してはならない」に抵触する可能性が高い。Antigravity の OAuth client secret を環境変数で要求。
- **差別化**: クラウド統合、iPhone、公式経路優先。

## 4. cclimits (acrdlph/cclimits)

- **対応サービス**: Claude（Claude Code の複数アカウント）のみ。
- **取得方法**: `CLAUDE_CONFIG_DIR` 毎の `.credentials.json` から OAuth トークンを読み `GET https://api.anthropic.com/api/oauth/usage`。期限切れトークンを **その場でリフレッシュして資格情報ファイルを書き換える**（`--no-token-refresh` で無効化可）。
- **複数アカウント**: あり（`~/.claude-*` を自動列挙、`cc` コマンドで切替、`--best` で余裕のあるアカウント選択）。
- **複数端末 / クラウド / Windows / iPhone**: なし / なし / Python があれば可 / なし。
- **CLI/JSON**: `--json`, `--html`, `--watch`（最短間隔制限あり、60秒キャッシュ）。
- **メンテナンス**: 2026-08 以降更新なし。**ライセンス**: MIT。
- **セキュリティ上の懸念**: Claude Code の資格情報を読み書きする。リフレッシュトークンのローテーションで Claude Code 側のログインを壊すリスク、Anthropic の資格情報利用ポリシーとの抵触リスク。
- **再利用**: `limits[]`（`weekly_scoped` 等）に基づくモデル別週間枠の汎用表現（モデル名をハードコードしない設計）は本プロジェクトのデータモデルに取り入れた。
- **差別化**: 本プロジェクトは資格情報に触れない（公式 status-line と公式 CLI 出力のみ）。

## 5. AIMeter (aimeter.cc)

- 公式サイトは本環境から名前解決できず、直接確認できなかった。Web 検索では App Store の "AI Usage Meter"（自称 AIMeter）が該当すると推定される: Claude のセッション/週間枠をリアルタイム表示、無料枠でセッション使用量とリセットまでのカウントダウン、Anthropic とは無関係と明記。
- 対応範囲・取得方法・認証方式・ライセンスは **未確認**（プロプライエタリ）。
- 同カテゴリの商用/拡張機能: UsageMeter (Claude/ChatGPT/Grok)、QuotaMeter (Chrome 拡張)、CUStats Go (iOS, 有料)、Limi (iOS)、VibeCheck (iOS + Mac)。いずれもクローズドソースのため再利用不可。

## 6. その他の関連OSS

| プロジェクト | 要点 | 本プロジェクトへの示唆 |
|---|---|---|
| Win-CodexBar | CodexBar の Windows 移植（Rust/Tauri）。winget 配布、**Windows 用 CLI zip** あり | Windows 上で CodexBar JSON を得る手段。CodexBar import adapter の入力源として利用可能。Tauri 採用の妥当性の裏付け |
| CodexBar for Windows | WSL2 内で CodexBar CLI を動かす Windows トレイ | WSL2 連携パターン |
| CodexBar iOS (o1xhack) | Mac → iCloud → iPhone。App Store 配布 | iPhone 表示の需要。Mac 必須・Apple 配布が前提という制約を本プロジェクトは回避 |
| TaskbarQuota | Windows タスクバー表示、フォーカス中アプリからプロバイダー推定、クラウドなし | タスクバー埋め込みは将来候補 |
| Starbridge | 複数マシンのエージェントセッションを E2E 暗号化でスマホ/ブラウザに集約、プラン残量表示、セルフホスト可 | クラウド集約 + セルフホストの先行例。E2E 暗号化は将来候補（本プロジェクトは正規化 Usage のみ送信し、資格情報や会話を送らない） |
| ai-limits | 既存 CLI の資格情報を再利用する TS SDK/CLI。Antigravity は `agy --print /usage` | Antigravity の非対話 usage 出力の存在を補強 |
| ccusage / Claude-Code-Usage-Monitor | ローカル JSONL のトークン集計・コスト推定 | クォータ（%）ではなくトークン/推定コスト。初期実装の対象外（推定値と実測値の混同を避ける） |
| codex-limits-widget | `codex app-server` から WidgetKit | app-server 経路の実用性の裏付け |

## 7. 再利用方針の結論

1. **既存OSSをそのまま採用しない理由**: 要件の中核（複数PC集約・クラウド・iPhone ホーム画面 widget・Windows デスクトップ widget・アカウント重複排除）を満たすものがない。最有力の CodexBar は Swift/macOS 中心で、クラウド同期を追加するにはアーキテクチャの大幅な変更が必要。
2. **再利用するもの**:
   - CodexBar / OpenUsage のドキュメントに記録された取得経路・フィールド名・エッジケース（設計知見として。コードのコピーはしない）。
   - **CodexBar CLI の JSON 出力を取り込む adapter**（MIT、外部プロセスとして呼び出すだけなのでライセンス上の結合はない）。ユーザーが CodexBar / Win-CodexBar を既に使っている場合、その結果を本ダッシュボードに統合できる。ただし CodexBar 側の設定次第で非公開 API・Cookie が使われるため、取得元 (`source=codexbar:<元の経路>`) と信頼性を明示する。
   - Codex app-server の公式 JSON Schema（`codex app-server generate-json-schema` で生成、Apache-2.0）。
3. **再利用しないもの**: GPL-3.0 の AI Usage Tracker のコード。資格情報を読み書きする実装（cclimits 等）の方式。
