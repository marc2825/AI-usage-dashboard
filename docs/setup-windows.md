# Windows セットアップ（Collector + デスクトップ widget）

所要時間: 15〜20 分。管理者権限は不要です。

## 0. 前提

- Windows 10 (19041) 以降 / Windows 11
- Node.js 22 以上（`node -v`）。Codex CLI・Claude Code を npm で入れていれば既にあります。
- 監視したい AI ツール（必要なものだけ）:
  - Codex: `npm i -g @openai/codex` → `codex login`
  - Claude Code: 公式手順でインストール → `claude` → `/login`
  - Antigravity CLI（`agy`）/ Grok Build CLI（`grok`）: 各公式手順

> 本ツールは各 AI サービスにログインしません。ログインは各公式ツールで行ってください。Collector は資格情報ファイルを読みません。

## 1. Collector のインストール

リポジトリのルートで（PowerShell）:

```powershell
corepack enable
pnpm install
pnpm --filter @aiusage/collector run pack:tarball     # -> dist\aiusage-collector-0.1.0.tgz
npm install -g .\dist\aiusage-collector-0.1.0.tgz
aiusage --version
```

（パッケージは依存ゼロの単一ファイルです。リリース版では GitHub Releases の `aiusage-collector-*.tgz` を `npm install -g` するだけです。）

設定と状態の保存先:

| 種類 | 場所 |
|---|---|
| 設定 `config.json` / 秘密 `secrets.json` | `%APPDATA%\aiusage\` |
| 状態・outbox・ログ | `%LOCALAPPDATA%\aiusage\` |

## 2. アカウントの登録

### 複数アカウントの考え方

同一サービスの複数アカウントは **設定ディレクトリを分けて** ログインします。

```powershell
# Codex: アカウント毎の CODEX_HOME（keyring 共有を避けるため file 保存を推奨）
mkdir $HOME\.codex-a, $HOME\.codex-b
Set-Content $HOME\.codex-a\config.toml 'cli_auth_credentials_store = "file"'
Set-Content $HOME\.codex-b\config.toml 'cli_auth_credentials_store = "file"'
$env:CODEX_HOME="$HOME\.codex-a"; codex login
$env:CODEX_HOME="$HOME\.codex-b"; codex login
Remove-Item Env:CODEX_HOME

# Claude Code: アカウント毎の CLAUDE_CONFIG_DIR（公式に資格情報も分離されます）
$env:CLAUDE_CONFIG_DIR="$HOME\.claude-b"; claude   # /login でアカウント B
Remove-Item Env:CLAUDE_CONFIG_DIR
```

### Collector に登録

```powershell
aiusage init --device-name "Desktop-PC"

aiusage account add codex  --id openai-a --label "OpenAI A" --codex-home "$HOME\.codex-a"
aiusage account add codex  --id openai-b --label "OpenAI B" --codex-home "$HOME\.codex-b"

aiusage account add claude --id anthropic-a --label "Anthropic A"                          # 既定 ~/.claude
aiusage account add claude --id anthropic-b --label "Anthropic B" --claude-config-dir "$HOME\.claude-b"

aiusage account add antigravity --id google-a --label "Google A"
aiusage account add grok --id xai-a --label "xAI A" --identity "you@example.com"          # identity は複数PC統合用
```

Claude / Antigravity は公式 status line から値を受け取ります。ブリッジを登録してください（既存の status line は保持され、そのまま表示されます）:

```powershell
aiusage claude install-statusline                                  # ~/.claude
aiusage claude install-statusline --config-dir "$HOME\.claude-b"
aiusage antigravity install-statusline
```

Claude Code を一度使う（応答を 1 回受け取る）と値が入ります。モデル別の週間枠（Sonnet / Fable 等）や Usage credits も見たい場合は、公式 CLI の `/usage` を定期実行する opt-in プローブを有効にします（実験的・テキスト解析）:

```powershell
aiusage account set anthropic-a -o cliProbe=true
```

### 公式な機械可読データがないサービス（手動入力）

```powershell
aiusage account add manual --id google-one --label "Google AI credits" --provider google --service google-one
aiusage manual set google-one google-one.ai_credits --label "AI credits" --unit credits --window monthly --limit 1000 --remaining 640
aiusage account add manual --id chatgpt-a --label "ChatGPT A" --provider openai --service chatgpt --identity "you@example.com"
aiusage manual set chatgpt-a chatgpt.gpt5_thinking --label "GPT-5 Thinking (week)" --unit messages --window weekly --limit 200 --used 37
```

手動値も入力時刻で鮮度表示されます（古くなれば「stale」）。

### 動作確認

```powershell
aiusage doctor          # CLI の有無、設定ディレクトリ、status line、識別子の重複などを検査（秘密は表示しません）
aiusage collect         # 今すぐ取得して表示
aiusage collect --json  # JSON 出力
```

`doctor` が「same provider account configured twice」を出した場合、別のディレクトリが同じアカウントにログインしています（OS の資格情報ストア共有の可能性）。

## 3. クラウドに接続（任意）

1. ダッシュボード → **Devices** → *Create pairing code*（10 分有効・1 回限り）
2. 表示されたコマンドを実行:
   ```powershell
   aiusage cloud link --server https://<your-dashboard> --code ABCD-1234
   aiusage sync
   ```
3. デバイストークンは `%APPDATA%\aiusage\secrets.json` に保存されます（書き込み専用・このデバイス用。ダッシュボードからいつでも失効可）。

クラウドを使わない場合はこの手順を飛ばし、widget を local モードで使います。

## 4. 常駐と自動起動

```powershell
aiusage autostart install --dry-run   # 何をするか確認
aiusage autostart install             # ログオン時にタスクスケジューラで起動（非表示ウィンドウ）
aiusage autostart uninstall
```

手動で起動する場合: `aiusage daemon --serve`（`--serve` はローカル widget 用 API を 127.0.0.1:47820 で有効化）。
local モードで widget を使う場合は `config.json` の `server.enabled` を `true` にするか、`--serve` を付けて起動してください。

### WSL で Codex / Claude Code を使っている場合

WSL 内のツールは WSL 内で収集してください（別デバイスとして登録されますが、同じアカウントは fingerprint で統合されます）:

```bash
# WSL 内
npm install -g ./aiusage-collector-0.1.0.tgz
aiusage cloud link --server https://<your-dashboard> --code ....
aiusage autostart install   # systemd が無効な場合は表示される手順に従う
```

## 5. デスクトップ widget（Tauri）

### ビルド（初回のみ）

前提: [Rust](https://rustup.rs/)（MSVC ツールチェーン）、Visual Studio Build Tools（"Desktop development with C++"）、WebView2（Windows 11 は標準搭載）。

```powershell
pnpm install
pnpm --filter @aiusage/widget-windows tauri build
```

成果物: `apps\widget-windows\src-tauri\target\release\bundle\nsis\AI Usage Widget_0.1.0_x64-setup.exe`（ユーザー単位インストール）と `msi\*.msi`。CI（`.github/workflows/release.yml`）でも同じものを生成できます。

> コード署名していないインストーラーは SmartScreen の警告が出ます。公開配布時は署名を推奨（ROADMAP）。

### 初期設定

初回起動時に設定画面が開きます。

| 項目 | 値 |
|---|---|
| Data source | **Cloud**（全 PC の統合ビュー）または **Local collector**（この PC のみ・クラウド不要） |
| Dashboard URL | `https://<your-dashboard>` |
| Widget token | ダッシュボード → 設定 → *トークンを作成*（読み取り専用 `aiu_wid_…`） |
| Local collector URL / token | `http://127.0.0.1:47820` / `aiusage local-token` の出力（`aiu_loc_…`） |

トークンは **Windows 資格情報マネージャー** に保存されます（設定ファイルには書かれません）。デバイス（書き込み）トークンは受け付けません。

### 操作

- タイトルバーをドラッグで移動、端をドラッグでサイズ変更（位置・サイズはモニタ毎に保存、モニタを外した場合は画面内へ戻ります）
- ↻ 更新（local collector があれば即時収集を依頼）/ ◷ 一覧 ⇄ 時計 / ▤ コンパクト / 📌 常に最前面 / ↗ Web ダッシュボード / ⚙ 設定 / ✕ トレイへ
- **一覧**: 左に使える量（5時間枠と週間枠の少ない方）、回復待ちは赤の回復時刻。右の 10 段メーターは上段 5時間枠・下段 週間枠
- **時計**: 12 時間の文字盤に、今から各アカウントの 5時間枠リセットまでを弧で表示（回復待ちは太い赤）。右に回復の一覧
- タスクトレイ: 表示切替・更新・常に最前面・ダッシュボード・設定・終了
- 透明度・更新間隔・残量低下通知（既定 20% 未満で 1 回、回復またはリセットで再通知）・Windows 起動時に開始

## 6. トラブルシューティング

| 症状 | 対処 |
|---|---|
| Codex が「Sign-in required」 | `CODEX_HOME=<dir> codex login`。`aiusage doctor` で CODEX_HOME を確認 |
| Claude が「No status-line data yet」 | `aiusage claude install-statusline` 後、Claude Code で 1 回応答を受け取る。Pro/Max/Ultra 以外では rate_limits は出ません |
| 値が古い（stale） | その PC の Collector が動いているか（`aiusage status`）、PC がスリープしていないか。Claude の値は Claude Code 使用時にのみ更新されます |
| widget が「Local collector is not running」 | `aiusage daemon --serve` を起動、またはタスクを `autostart install` |
| 「Token rejected」 | ダッシュボードで新しい widget トークンを作成し設定し直す |
