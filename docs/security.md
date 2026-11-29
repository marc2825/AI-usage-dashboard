# セキュリティとプライバシー (Security & Threat Model)

## 1. 守るべき資産

| 資産 | 置き場所 | 方針 |
|---|---|---|
| AI サービスの資格情報（パスワード, Cookie, OAuth access/refresh token, API キー） | 各公式クライアント（Codex CLI の `auth.json`/keyring, Claude Code の `.credentials.json`/Keychain, agy, grok）とブラウザ | **本プロジェクトは読まない・保存しない・送らない** |
| 会話内容・プロンプト・研究データ・ソースコード | 各クライアントのセッションログ、作業ディレクトリ | 読まない（例外: opt-in の Codex セッションログフォールバックは `token_count` 行だけを解析しメモリ上で破棄） |
| Usage データ（正規化された数値・リセット時刻） | Collector ローカルストア → クラウド DB | 最小限のメタデータと共に同期。ユーザー間で分離 |
| ダッシュボードのログイン情報 | DB（scrypt ハッシュ） | パスワード平文は保存しない |
| デバイストークン（書き込み）/ widget トークン（読み取り）/ ローカル API トークン | DB には SHA-256 ハッシュのみ。PC では `secrets.json`（所有者のみ読み取り）, Windows widget は OS の Credential Manager, iPhone は Keychain | 失効・再発行可能、最小権限 |
| アカウント識別子・メールアドレス | Collector ローカル | クラウドには HMAC fingerprint と（既定で）マスク済みメールのみ |

## 2. 信頼境界とデータフロー

```
[公式AIクライアント] --公式出力のみ--> [Collector(PC)] --HTTPS, device token--> [API] --> [DB]
                                         |                                          ^
                                         +--loopback, local token--> [Windows widget]|
                                                                                     |
                           [iPhone Scriptable] --HTTPS, read-only token--------------+
                           [Browser] --HTTPS, session cookie (HttpOnly, SameSite=Lax)-+
```

## 3. 脅威と対策

| # | 脅威 | 対策 | 検証 |
|---|---|---|---|
| T1 | Collector が資格情報や会話をクラウドに送ってしまう | アダプタは公式出力（app-server, status-line JSON, CLI 出力）だけを使い、資格情報ファイルを開かない。status-line ブリッジは `rate_limits`/`quota`/`version` 等の数値だけを保存（`cwd`・`transcript_path` を捨てる）。送信前に zod `.strict()` スキーマで検証し、未知フィールドを含むと送信しない | collector `claude.test.ts`（drop に cwd/transcript が含まれない）, `store-sync.test.ts`（payload にトークン/パス/生メールが含まれない）, core `misc.test.ts`（strict スキーマ） |
| T2 | サーバーへ未知フィールド・巨大入力・不正値を送る | 全 API で zod 検証（strict, 文字列長/配列長/数値範囲）、本文 512KB 上限、`content-type` 必須 | web `api.test.ts`（400/413/415） |
| T3 | 他ユーザーのデータ閲覧・改ざん（IDOR） | 全クエリを `user_id` でスコープ。他人の ID は 404（存在も漏らさない）。fingerprint はユーザー毎の salt で HMAC するため別ユーザーと衝突しない | web `api.test.ts` "isolation between users" |
| T4 | 読み取り専用トークンでの書き込み・管理操作 | エンドポイント毎に許可する主体種別を明示（sync はデバイスのみ、管理はセッションのみ、閲覧はセッション/widget）。Windows widget と Scriptable はデバイストークンの保存自体を拒否 | web `api.test.ts`, Rust `only_read_only_tokens_are_accepted_for_the_cloud`, scriptable `setup …` |
| T5 | トークン漏えい | DB は SHA-256 のみ保存、表示は作成時 1 回のみ、プレフィックス `aiu_dev_`/`aiu_wid_`/`aiu_loc_`/`aiu_ses_` で secret scanner が検出可能。ダッシュボードから即時失効。デバイス失効でそのトークンも失効 | web `api.test.ts`（revoke 後 401） |
| T6 | ブルートフォース・総当たり | ログイン: IP 30 回/15 分 + メール 10 回/15 分、セットアップ/サインアップ/ペアリング/トークン発行/同期/読み取りにも DB ベースのレート制限（サーバーレス複数インスタンスで共有）。scrypt（N=2^15）、存在しないメールでもダミー検証で応答時間を揃える | web `api.test.ts`（429） |
| T7 | CSRF | Cookie は `HttpOnly; SameSite=Lax; Secure(HTTPS時)`。Cookie 認証の状態変更は `Origin`（無ければ `Sec-Fetch-Site`）が同一オリジンでなければ拒否。トークン認証は Cookie を使わない | web `api.test.ts`（evil origin → 403） |
| T8 | XSS | React の自動エスケープ、`dangerouslySetInnerHTML` はテーマ初期化の固定文字列のみ。Windows widget の HTML は全値を `esc()`。CSP `default-src 'self'`、`frame-ancestors 'none'`、`object-src 'none'` | widget `escapes untrusted labels` |
| T9 | 初回セットアップの乗っ取り（デプロイ直後に第三者がオーナーになる） | 本番では `SETUP_TOKEN` 必須（または明示的な `ALLOW_OPEN_SETUP=true`）、定数時間比較 | web `requires a setup token in production` |
| T10 | 中間者攻撃 | ダッシュボードは HTTPS（Vercel）、HSTS。Collector のペアリングは `https://` 以外を拒否（localhost を除く）。Windows widget / Scriptable も https 以外を拒否 | collector `refuses to link over plain http`, Rust `urls_require_https_except_loopback` |
| T11 | ローカル API への攻撃（他プロセス・悪意あるWebページ・DNS rebinding） | 127.0.0.1 のみで待受、Bearer トークン必須（定数時間比較）、`Host` ヘッダが loopback 以外なら 421、ブラウザの cross-origin（`Origin` ヘッダ）を 403、CORS ヘッダを出さない | collector `local widget API` |
| T12 | ログからの秘密情報漏えい | ログ・エラーメッセージを `redact()` で処理（自前トークン, Bearer, JWT, `sk-`/`xai-`/`AIza`/`gh*_`/`ya29.` 形式, key=value 形式の秘密, メール）。サーバーの 500 は内部詳細を返さない。デバイスから届くエラーメッセージも保存前に redact | core `redact` テスト, web `shows auth errors per device` |
| T13 | 古い・偽の時刻による上書き | `observedAt` で単調に前進する latest、時計ずれ補正、未来時刻クランプ、バッチ冪等性 | web `merges the same account…`, `corrects device clock skew` |
| T14 | Secret の誤コミット | `.gitignore`（`.env*`, `secrets.json` 等）、`.gitleaks.toml`（`aiu_*` トークン規則を追加）、CI で gitleaks 実行。テストデータ・`.env.example` は架空値のみ | CI `security` ジョブ |
| T15 | 依存ライブラリの脆弱性・サプライチェーン | `pnpm audit`, `cargo audit` を CI で実行、Dependabot、lockfile 固定（`--frozen-lockfile`）、バージョン固定 | 2026-11-29 時点: npm 本番依存 0 件 / 開発依存の esbuild 警告は override で解消、cargo audit の結果は `docs/testing.md` |
| T16 | 不要な個人情報の保存 | メールは既定でマスク済みのみ送信（`shareEmail: none/masked/full`）。デバイス名はユーザー入力。IP アドレスはレート制限キー（自動削除）以外に保存しない | collector `shares only a masked email by default` |
| T17 | Claude/OpenAI 等の規約違反・アカウント停止リスク | 公式クライアント未改変の出力のみ利用し、OAuth トークンの第三者利用（Anthropic が明示的に禁止）を実装しない（[provider-feasibility.md](provider-feasibility.md)） | 設計レビュー |
| T18 | Collector 実行時の権限 | 一般ユーザー権限で動作（Task Scheduler は `/RL LIMITED`）、外部コマンドは固定引数で起動、Windows の `.cmd` シムは引数をクォート | `process.ts` |

## 4. データ保持と削除

- 履歴（`usage_snapshots`）: 既定 90 日（ユーザー設定 / `RETENTION_DAYS`）。Vercel Cron（`/api/v1/cron/cleanup`, 1 日 1 回）で削除。最新値（`pool_latest`）は保持。
- 期限切れセッション・使用済み/期限切れペアリングコード・30 日超の sync event・古いレート制限行も削除。
- アカウント削除: ダッシュボードから（関連する履歴・プールも CASCADE 削除）。Collector が再び報告すると再作成される。
- Collector のローカル: `state.json`, `outbox.ndjson`, `history.ndjson`（8MB 上限）, `collector.log`（2MB でローテーション）。

## 5. 既知の制約・残留リスク

- CSP は Next.js のインラインスクリプトのため `script-src 'unsafe-inline'` を許可している（nonce 化は ROADMAP）。外部スクリプトは読み込まない。
- Collector の `secrets.json` は POSIX では 0600。Windows ではユーザープロファイルの ACL に依存（DPAPI 化は ROADMAP）。Windows widget のトークンは Credential Manager に保存。
- サーバーのレート制限キーに `X-Forwarded-For` を信頼する（Vercel 前提）。独自リバースプロキシ配下では `TRUST_PROXY` を適切に設定すること。
- iOS の Scriptable は Keychain を使うが、スクリプト自体は端末上で編集可能（端末の物理的保護に依存）。
- E2E 暗号化は行っていない（サーバー運営者は Usage の数値を見られる）。セルフホストで回避可能。

## 6. 脆弱性の報告

公開リポジトリ化後は GitHub の Private vulnerability reporting を有効にし、`SECURITY.md` の手順で報告を受け付ける。
