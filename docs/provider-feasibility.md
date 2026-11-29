# プロバイダー別 Usage 取得の実現可能性 (Provider Feasibility)

調査日: 2026-11-29

## 0. 方針

取得方法は次の優先順位で検討した。

1. 公式に提供される公開 API
2. 公式 CLI・App Server・SDK
3. 公式クライアントが提供する機械可読な Usage 出力（status-line フィード等）
4. サービスが許容するローカルデータの読み取り
5. 手動入力・インポート

本プロジェクトの Collector は次の **安全ポリシー** を実装上の制約として持つ（[security.md](security.md)）。

- **資格情報ファイル・OS Credential Store・ブラウザ Cookie を開かない**（`auth.json`, `.credentials.json`, `oauth_creds.json`, Keychain, Cookie DB 等）。
- 各サービスへの認証は公式クライアント（未改変）に任せ、Collector は公式クライアントの出力を受け取るだけにする。
- 非公開 API を直接呼ぶ実装は行わない（公式クライアントが内部で呼ぶ場合はその公式クライアントの責任範囲）。
- 取得できない値は `null`（不明）として扱い、推測値で埋めない。

### 検証の種類（凡例）

| 記号 | 意味 |
|---|---|
| 🔬 実機検証 | 本環境で実バイナリを実行して確認（未ログイン状態での確認を含む） |
| 📄 一次資料 | 公式ドキュメント・公式パッケージ/バイナリの内容で確認 |
| 🔁 二次資料 | OSS のドキュメント・テスト、Web 検索結果。一次資料は本環境のネットワーク制限で閲覧不可 |

### ステータス分類（凡例）

| ステータス | 意味 |
|---|---|
| **A: 安定した自動取得が可能** | 公式・安定と明示された経路 |
| **B: 条件付きで自動取得が可能** | 公式経路だが前提条件（CLI 導入・ログイン・使用中のみ更新・experimental 表記）がある |
| **C: 実験的対応** | 公式クライアント由来だが形式が未文書化・変化しやすい。opt-in で提供 |
| **D: 手動取得のみ** | 機械可読な公式経路がない。手動入力アダプタで対応 |
| **E: 現時点では取得不可** | 取得経路が存在しない／確認できない |
| **F: 規約・仕様の確認が必要** | 技術的には可能だが規約抵触の可能性があり、実装しない（ユーザー判断待ち） |

---

## 1. サマリー

| サービス | 主経路 | ステータス | 本プロジェクトの実装 |
|---|---|---|---|
| **Codex (CLI / App / IDE)** | `codex app-server` → `account/rateLimits/read` | **B** | ✅ `codex` adapter（既定） |
| Codex（オフライン補助） | `$CODEX_HOME/sessions/**/rollout-*.jsonl` の `token_count` イベント | C | ✅ opt-in フォールバック |
| Codex 追加クレジット | app-server `rateLimits.credits` | B | ✅（`codex` adapter に含む） |
| ChatGPT（Web/アプリのモデル別メッセージ上限） | 公式な機械可読経路なし | D | ✅ manual |
| **Claude Code / Claude（共有枠）** | Claude Code 公式 status-line JSON の `rate_limits` | **B** | ✅ `claude` adapter（status-line ブリッジ、既定） |
| Claude モデル別週間枠（Sonnet/Fable 等）・Usage credits | `claude /usage`（未改変の公式 CLI のテキスト出力） | C | ✅ opt-in プローブ |
| Claude OAuth usage エンドポイント | `api.anthropic.com/api/oauth/usage`（Claude Code の OAuth トークンが必要） | **F** | ❌ 実装しない |
| Claude Web（Cookie） | `claude.ai/api/organizations/{org}/usage` | F | ❌ 実装しない |
| **Antigravity（agy CLI / IDE）** | agy 公式カスタム status-line JSON の `quota` | **B** | ✅ `antigravity` adapter（status-line ブリッジ） |
| Antigravity 非対話レポート | `agy -p /usage --output-format json` | C | ✅ opt-in プローブ |
| Gemini CLI | 対話 `/stats` のみ。内部 API `retrieveUserQuota` | E（自動）/ F（内部 API） | ❌（manual で代替） |
| Gemini アプリ（5時間/週間） | `gemini.google.com/usage`（Cookie 認証の内部 GraphQL） | D | ✅ manual |
| Google AI Credits（Google One） | AI credits activity ページ | D | ✅ manual |
| **Grok Build CLI / SuperGrok** | `grok agent stdio`（ACP）→ 拡張メソッド `_x.ai/billing` | **C** | ✅ `grok` adapter |
| Grok Web（grok.com のモデル別上限） | Cookie 認証の内部エンドポイント | D | ✅ manual |
| CodexBar / Win-CodexBar の結果 | `codexbar usage --format json` | C（元経路に依存） | ✅ opt-in `codexbar` adapter |
| OpenRouter（将来対象の先行実装） | 公式 `GET /api/v1/key`（API キー） | A | ✅ `openrouter` adapter（キーは環境変数参照のみ） |
| OpenAI API / Anthropic API | 公式 Admin API（usage/cost report） | A（Admin キー必要） | 🔜 ROADMAP |
| Gemini API | Cloud Monitoring / Service Usage | B | 🔜 ROADMAP |
| GitHub Copilot（個人） | 公開 API なし（内部 API のみ） | F | 🔜 要確認 |
| Cursor（個人） | 公開 API なし（チームは Admin API） | D / A（Team） | 🔜 ROADMAP |

---

## 2. OpenAI

### 2.1 Codex（CLI / Codex App / IDE 拡張）

**経路 1（採用・既定）: Codex App Server** — 🔬 実機検証 / 📄 一次資料

- 起動: `codex -s read-only -a never app-server`（stdio, 改行区切り JSON-RPC。リクエストに `"jsonrpc"` フィールドは不要）。
- ハンドシェイク: `initialize {clientInfo: {name, version}}` → `initialized` 通知 → `account/read {refreshToken: false}` → `account/rateLimits/read {excludeResetCreditDetails: true}`。
- 本環境で `@openai/codex` 0.172.0 の実バイナリを未ログイン状態で実行し、以下を確認した:
  - `initialize` → `{userAgent, codexHome, platformFamily, platformOs}`（`CODEX_HOME` が反映される）
  - `account/read` → `{"account": null, "requiresOpenaiAuth": true, ...}`
  - `account/rateLimits/read` → `{"error": {"code": -32600, "message": "codex account authentication required to read rate limits"}}` → Collector は `auth_required` として扱う
- 応答スキーマは `codex app-server generate-json-schema` で生成した公式 JSON Schema（v2 `GetAccountRateLimitsResponse`）で確認:
  - `rateLimits`（後方互換の単一バケット）/ `rateLimitsByLimitId`（`limit_id` 毎、例 `codex`）
  - `RateLimitSnapshot`: `primary` / `secondary`: `{usedPercent: int, windowDurationMins: int|null, resetsAt: unix秒|null}`、`credits: {hasCredits, unlimited, balance: string|null}`、`planType`、`limitId`、`limitName`、`individualLimit`、`rateLimitReachedType`、`spendControlReached`
  - トップレベル: `accountId`, `ordinaryUsageAllowed`, `rateLimitResetCredits`
  - `account/read`: `account: {type: "chatgpt", email, planType, workspaceName}` / `userId`
- **注意**: `codex app-server --help` に `[experimental]` と表示される。スキーマ変更に備え、Adapter は未知フィールドを無視し、必須は `usedPercent` のみとした。
- 前提: Codex CLI（または Codex デスクトップアプリ同梱の CLI）が導入済み・ログイン済み。
- **共有枠**: Codex の使用制限はアカウント単位で、CLI / IDE / Codex App / Cloud タスクで共有される（app-server が返す値はアカウントの値であり、どの surface から取得しても同じプールを指す）。本プロジェクトでは `limitId` 単位の QuotaPool（例 `codex.primary`, `codex.secondary`）として表現し、`sharedWith: ["codex-cli","codex-app","codex-ide","codex-cloud"]` を付与する。
- **モデル別枠**: `rateLimitsByLimitId` の追加キー（例: Spark 等のモデル専用枠）を個別 QuotaPool `<limitId>.primary/secondary` として取り込む（名称は `limitName` を使用し、モデル名をハードコードしない）。
- **ステータス: B（条件付きで自動取得が可能）**

**経路 2（opt-in フォールバック）: セッションログ** — 🔬 文字列確認 / 🔁 二次資料

- `$CODEX_HOME/sessions/YYYY/MM/DD/rollout-*.jsonl` の `event_msg` / `token_count` に `rate_limits: {primary: {used_percent, window_minutes, resets_at}, secondary, credits, plan_type}` が含まれる（バイナリ内の文字列と OSS 実装で確認）。
- オフライン・app-server 失敗時の補助。**会話内容を含むファイル** を開くため既定では無効。Collector は `token_count` 行だけを JSON パースし、他の行は破棄する（クラウドへは正規化値のみ送信）。
- 値は「最後に Codex を使った時点」の観測値であり、`observedAt` はイベントのタイムスタンプを使う（取得時刻ではない）。
- **ステータス: C**

**不採用: `chatgpt.com/backend-api/wham/usage` の直接呼び出し** — OAuth アクセストークンを `auth.json` から読み出す必要があり、安全ポリシーに反する。app-server が公式に同等の値を提供するため不要。

**CODEX_HOME によるプロファイル分離** — 🔬 / 📄

- `CODEX_HOME` は設定・状態・`auth.json` の格納先を切り替える（`initialize` 応答の `codexHome` で反映を確認）。
- バイナリに `cli_auth_credentials_store`（`file` / `keyring` 等）の設定項目と keyring フォールバックの文字列が存在する。**keyring モード時に CODEX_HOME 毎に別エントリになるかは一次資料で未確認**。複数アカウント運用では各 `CODEX_HOME/config.toml` で `cli_auth_credentials_store = "file"` を推奨し、`aiusage doctor` で `account/read` のメールアドレスが CODEX_HOME 毎に異なることを確認できるようにした。

### 2.2 ChatGPT（Web / デスクトップ / モバイル）

- モデル別・時間枠別のメッセージ上限は公式 API・機械可読出力が存在しない（UI 上の警告表示のみ）。iOS ChatGPT アプリに Codex 使用量 widget が追加されたとのコミュニティ報告あり（🔁、未確認・外部から読み出し不可）。
- **ステータス: D（手動取得のみ）** — manual adapter で「使用枠名・上限・残量・リセット時刻」を手入力可能。

### 2.3 OpenAI API（将来）

- 公式 Admin API（Usage / Costs）で組織単位の使用量・費用を取得可能（Admin キー必要）。**A**。ROADMAP。

---

## 3. Anthropic

### 3.1 規約上の制約（重要） — 📄 一次資料

`code.claude.com/docs/en/legal-and-compliance` の "Authentication and credential use" より（要旨・抜粋）:

- "OAuth authentication is intended exclusively for purchasers of Claude Free, Pro, Max, Ultra, Team, and Enterprise subscription plans and is designed to support ordinary use of Claude Code and other native Anthropic applications."
- "developers may not collect, store, or intermediate Claude.ai credentials or session tokens — sign-in to a Claude account must complete through Anthropic's own flow."
- 一方で "signing in to the unmodified Claude Code binary with their own Claude subscription" は許容されている。

→ Claude Code の OAuth トークンを第三者ツールが読み出して `api/oauth/usage` を呼ぶ方式（CodexBar・cclimits・AI Usage Tracker 等が採用）は、**ユーザー自身の PC 上であっても「資格情報の収集・仲介」に該当する可能性がある** ため、本プロジェクトでは実装しない（**F**）。ユーザーが自己責任で利用したい場合も、本プロジェクトには組み込まず CodexBar import adapter 経由（CodexBar 側の設定）に委ねる。

### 3.2 Claude Code / Claude（共有枠）

**経路 1（採用・既定）: 公式 status-line の `rate_limits`** — 📄 一次資料

- Claude Code は `statusLine.command` に JSON を stdin で渡す。`rate_limits` に `five_hour` / `seven_day` / `spend_limit` があり、各 `used_percentage`（0–100、`spend_limit` は超過時 100 超）と `resets_at`（Unix 秒）。`spend_limit` は `used_usd` / `limit_usd` / `period` を持つ場合がある。
- 提供条件: claude.ai Pro / Max / Ultra（または spend limit を設定した gateway 経由）。セッションの最初の API 応答の後に出現し、各ウィンドウは独立して欠落し得る。`resets_at` を過ぎたウィンドウは削除される。
- 呼び出しタイミング: セッション開始、アシスタントのメッセージ毎、`/compact` 後、`resets_at` 到達時など（300ms デバウンス）。任意の `refreshInterval`（秒）。
- 本プロジェクトは `aiusage claude statusline` をブリッジとして提供。stdin の JSON から **`rate_limits` と `version` だけ** を抽出してローカルに保存し、既存の status-line コマンドがあればそれに同じ stdin を渡して出力をそのまま表示する（ユーザーの表示を壊さない）。`cwd`・`transcript_path`・`workspace` 等は保存しない。
- アカウント識別: status-line JSON にアカウント ID は含まれない。ブリッジは `CLAUDE_CONFIG_DIR`（未設定なら既定）でアカウントを特定し、`<config>/.claude.json`（既定では `~/.claude.json`）の `oauthAccount.accountUuid` / `emailAddress` のみを読む（このファイルに OAuth トークンは含まれない。トークンは `.credentials.json` / Keychain）。
- 制約: **Claude Code を使用している間しか更新されない**。PC がスリープ中・Claude Code 未使用時は最後の観測値のまま → `observedAt` に基づき「古いデータ」と明示表示する。
- **ステータス: B**

**経路 2（opt-in）: `claude /usage` 非対話プローブ** — 🔁 二次資料（CodexBar の実装とテストフィクスチャ）

- 未改変の公式 CLI を `claude --strict-mcp-config --settings '{"disableAllHooks":true}' /usage`（stdin = null、専用の空作業ディレクトリ）で起動し、テキスト出力をパースする。モデルへのプロンプトは送らない。
- 出力例（フィクスチャ）: `Current session` / `NN% used (Resets 5am (Europe/Vienna))` / `Current week (all models)` / `Current week (Sonnet only)` / `Current week (Fable)` / `Usage credits $42 / $100 spent`。
- 得られる追加情報: モデル別週間枠（Sonnet / Opus / Fable 等、ラベルをハードコードせず汎用パース）、Usage credits。
- 制約: 人間向けテキストで形式が変わり得る。リセット時刻は「5am (Europe/Vienna)」等の相対表記で、パースできない場合は `resetsAt=null` + `resetText` を保持する。Claude Code のプロセス起動コストがあるため最短 15 分間隔。
- **ステータス: C**

**不採用（F）**: OAuth usage エンドポイント、claude.ai Cookie。

### 3.3 Fable など個別使用枠 — 📄 一次資料（support.claude.com）

- Max / Ultra / premium Team・Enterprise シート: Fable は「週間使用制限の最大 50% まで」追加費用なしで利用可。**独立した追加プールではなく、週間枠の内側の上限**（"you can never use more than your weekly limit"）。Settings > Usage で両方を追跡可能。
- Pro / standard シート: Fable はプラン枠に含まれず usage credits で従量課金。
- データモデル上は `weekly_all`（全モデル）と `weekly_fable`（Fable 上限）を **別の QuotaPool** とし、`fable` プールに `constrainedBy: weekly_all`（親子関係）を付与して二重計上・合算をしない。status-line は Fable を提供しないため、Fable は `/usage` プローブまたは手動入力でのみ取得。

### 3.4 Claude の Usage 設定ページ

- `claude.ai/settings/usage`（Current session / Weekly / モデル別 / Usage credits）。公式の機械可読出力なし → ダッシュボードから各アカウントの Usage ページへのリンクを提供。手動入力も可能。

### 3.5 CLAUDE_CONFIG_DIR によるプロファイル分離 — 📄 一次資料

- 公式ドキュメント: `CLAUDE_CONFIG_DIR` を設定すると `.credentials.json` はそのディレクトリに置かれ、**macOS Keychain のエントリもディレクトリ毎にキー付けされる**（"a session with a different CLAUDE_CONFIG_DIR reads a different entry"）。Linux/Windows はファイル（`%USERPROFILE%\.claude\.credentials.json` 相当）。
- 例外: API キーなしの Claude Console サインインは設定ディレクトリ外に保存されるため分離されない。
- → サブスクリプション（claude.ai）アカウントは `CLAUDE_CONFIG_DIR` で分離可能。本プロジェクトのブリッジは環境変数 `CLAUDE_CONFIG_DIR` でアカウントを判別する。

### 3.6 Extra Usage（usage credits）

- consumer の usage credits: `/usage` に「Usage credits $X / $Y spent」が表示される（🔁）→ C。status-line の `spend_limit` は gateway の spend limit 用で、consumer の Extra Usage と同一である保証はない（📄 では gateway 用と記載）ため、`spend_limit` は別プールとして扱う。

### 3.7 Anthropic API（将来）

- 公式 Admin API `/v1/organizations/usage_report/messages`, `/cost_report`（Admin キー）。**A**。ROADMAP。

---

## 4. Google

### 4.1 Gemini CLI — 📄 パッケージ確認 / 🔁 二次資料

- `@google/gemini-cli` 0.71.1 のバンドルにクォータ表示コード（`remainingFraction` を持つモデル別バケット、`/stats` UI）があることを確認。**非対話・JSON でクォータを出力する機能は確認できなかった**（`--output-format json` はトークン統計のみ）。
- 内部 API `cloudcode-pa.googleapis.com/v1internal:retrieveUserQuota` は CLI の OAuth トークン（`~/.gemini/oauth_creds.json`）と CLI 同梱の OAuth client secret の抽出が必要 → **F**（実装しない）。
- 🔁 2026-06-18 に Google は個人・AI Pro・Ultra アカウント向けの Gemini CLI OAuth 提供を終了し、Antigravity を移行先としている（CodexBar が Google の deprecation ページを引用。一次資料はネットワーク制限で未閲覧）。Standard / Enterprise（Workspace）は継続。
- **ステータス: E（自動取得）**。Workspace ユーザーは manual で代替。

### 4.2 Antigravity（IDE / agy CLI）

**経路 1（採用）: agy のカスタム status-line JSON** — 🔁 二次資料（OpenUsage は「documented custom status-line JSON feed」と記載）

- 設定: `~/.gemini/antigravity-cli/settings.json` の `statusLine.command`（OpenUsage は `stack_with_default` で既定表示を残す）。
- ペイロード（OpenUsage 実装より）: `quota: {<bucket>: {remaining_fraction, reset_time, reset_in_seconds}}`、`plan_tier`、`email`、`version`、`model`、`context_window`。
- 本プロジェクトのブリッジ `aiusage antigravity statusline` は `quota` / `plan_tier` / `email` / `version` のみ保存。
- 制約: agy 使用中のみ更新。IDE（Antigravity エディタ）単体の利用では更新されない可能性がある（未確認）。
- **ステータス: B**（一次資料未確認のため実装は防御的）

**経路 2（opt-in）: `agy -p /usage --output-format json`** — 🔁 二次資料

- CodexBar によれば agy 1.1.11 で非対話 usage レポートが導入された（Google の changelog を引用）。形式: `{status: "SUCCESS", command: {name: "usage", data: {groups: [{name|display_name, description, buckets: [{id|bucket_id, name|display_name, window, remaining_fraction, reset_time, disabled}]}]}}}`。
- 公式ドキュメント（検索結果の抜粋）は `/usage` を対話 TUI として説明し、`--output-format json` は `/changelog` で例示されている → 形式の安定性は不明。
- プロンプトは送らない。`AGY_CLI_DISABLE_AUTO_UPDATE=true` を付与（CodexBar の知見）。
- **ステータス: C**

**モデル別使用枠（Neon / Carbon / Argon 等）**

- 二次資料（CodexBar のテストフィクスチャ, 2026-10）に "Gemini Models"（週間）と "Gemini 4 Argon"（"For paid Pro plans, Argon quota is separate."）のグループが存在。**Neon・Carbon という名称の使用枠は本調査では確認できなかった**。
- → モデル名をハードコードせず、agy が返すグループ/バケットをそのまま QuotaPool（`antigravity.<bucket_id>`）として取り込む。Neon/Carbon が存在すれば自動的に表示される。

**不採用**: ローカル language server への直接プローブ（CSRF トークン必須化・内部仕様）、Code Assist OAuth（資格情報が必要）。

### 4.3 Gemini アプリ（Google AI Plus / Pro / Ultra）

- 📄（support.google.com, 検索結果）: 使用制限は計算量ベースで 5 時間毎にリフレッシュし、週間上限まで。AI Plus は標準の 2 倍、Pro は 4 倍、Ultra は Pro の 5 倍/20 倍。`gemini.google.com/usage` で確認可能。
- 機械可読な公式経路なし（Cookie 認証の内部 GraphQL のみ）→ **D**。manual adapter のテンプレート（`gemini-app.five_hour` / `gemini-app.weekly`）を提供。

### 4.4 Google One の AI Credits — 📄（検索結果）

- AI credits activity ページで残高と次回リフレッシュ日を確認。AI Pro 1,000/月、Ultra 25,000/月（ヘルプページ記載。フォーラムでは変更の主張もあり要再確認）。トップアップは購入から 12 か月有効。
- API なし → **D**。manual adapter の `credits` 単位プール（`google-one.ai_credits`, `windowKind: monthly`）。

### 4.5 Gemini API（将来）

- Google Cloud の Quotas / Cloud Monitoring API でプロジェクト単位のクォータ・使用量を取得可能（サービスアカウント等が必要）。B。ROADMAP。

---

## 5. xAI

### 5.1 Grok Build CLI / SuperGrok — 🔁 二次資料

- 公式 CLI `grok`（Grok Build、2026-05 リリース。対象: SuperGrok / X Premium+）。`grok agent stdio` は ACP（Agent Client Protocol）JSON-RPC 2.0。
- `initialize {protocolVersion: "1", clientCapabilities: {fs: {readTextFile: false, writeTextFile: false}, terminal: false}}` → 拡張メソッド `_x.ai/billing`（パラメータなし）。
- 応答（CodexBar 実装より）: `config.creditUsagePercent`、`config.currentPeriod {start, end}`、`billingPeriodStart/End`、`onDemandCap/onDemandUsed {val}`、`productUsage [{product, usagePercent}]`、`prepaidBalance {val: USDセント}`、`subscription_tier`。未対応時は `-32601`。
- 🔁 Warp のドキュメント: 有料 Grok サブスクリプションは Grok チャット・Grok Build・API で共有される週間使用プールを 1 つ持つ。
- 拡張メソッドは未文書化 → **C（実験的）**。モデル別の上限は返らない。
- アカウント識別: 資格情報ファイル（`~/.grok/auth.json`）は読まないため、ユーザーが設定した `identity`（例: メールアドレス）で識別する。

### 5.2 Grok（grok.com / アプリ）のモデル別上限

- Cookie 認証の内部エンドポイントのみ → **D**（manual）。

### 5.3 xAI API（将来）

- Management API キーでプリペイド残高・日次支出（CodexBar 実装）。B。ROADMAP。

---

## 6. 将来対象

| サービス | 経路 | ステータス |
|---|---|---|
| OpenRouter | 公式 `GET https://openrouter.ai/api/v1/key`（`limit`, `limit_remaining`, `usage`, `is_free_tier`） | **A**（先行実装。API キーは設定ファイルに保存せず環境変数名を参照） |
| OpenAI / Anthropic API | 公式 Admin API | A |
| Gemini API | Cloud Quotas / Monitoring | B |
| GitHub Copilot | 組織: 公式 metrics API / 個人の premium request 残量: 内部 API のみ | A（組織）/ F（個人） |
| Cursor | 個人: 公開 API なし / Team: Admin API | D / A |

---

## 7. 複数アカウント分離の実現性

| ツール | 分離手段 | 資格情報の保存先 | 分離の確実性 |
|---|---|---|---|
| Codex | `CODEX_HOME` | `CODEX_HOME/auth.json`（file 既定）/ keyring（設定時） | file: ✅ 確認 / keyring: ⚠ 要確認 → file を推奨 |
| Claude Code | `CLAUDE_CONFIG_DIR` | `<dir>/.credentials.json`、macOS は Keychain（ディレクトリ毎のエントリ） | ✅ 公式ドキュメントで確認（Console サインインは例外） |
| Gemini CLI | 不明（`HOME` 切替は可能だが副作用大） | `~/.gemini/oauth_creds.json` | ⚠ 要確認 |
| Antigravity (agy) | 不明 | `~/.gemini/antigravity-cli`、macOS Keychain（🔁） | ⚠ 要確認（OS ユーザー毎 1 アカウントとして扱う） |
| Grok CLI | 不明 | `~/.grok/auth.json`（🔁） | ⚠ 要確認 |
| ブラウザ | ブラウザプロファイル毎に Cookie 分離 | ブラウザ | ✅（ただし本プロジェクトは Cookie を読まない） |

**OS Credential Store 共有のリスク**: 設定ディレクトリを分けても、ツールが OS の Credential Store に固定キーで保存していれば共有される。Claude Code（macOS）は公式に分離を明記。Codex の keyring モードは未確認のため `file` を推奨。`aiusage doctor` は各アカウントの取得結果に含まれる識別子（メール・アカウント ID）が衝突していないかを検査し、**異なる設定ディレクトリが同一アカウントを指している場合に警告** する（同一アカウントの重複は fingerprint によりダッシュボード側でも統合される）。

**ブラウザプロファイル分離時の管理**: 本プロジェクトは Cookie を読まないため、Web 専用の枠（ChatGPT Web, Gemini アプリ, Grok Web, Google One credits）は各ブラウザプロファイルで Usage ページを開き、manual adapter（CLI またはダッシュボード）で入力する。ダッシュボードは各アカウントに「公式 Usage ページを開く」リンクを持つ。

---

## 8. 未解決事項（ユーザー確認が必要）

1. Claude OAuth usage エンドポイントの利用可否（規約上 F。本プロジェクトは未実装のまま）。
2. Grok `_x.ai/billing`・agy `/usage --output-format json` は未文書化。実アカウントでの出力確認が必要。
3. 本環境から閲覧できなかった一次資料（developers.openai.com の App Server ドキュメント、antigravity.google の CLI ドキュメント、Google の Gemini CLI deprecation ページ）の再確認。
4. 実アカウントでの検証（本環境ではログインを行っていない）。`aiusage doctor` / `aiusage collect --json` の出力で確認できる。
