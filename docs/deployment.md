# デプロイ (Deployment)

> 本番デプロイ・有料サービスの登録はリポジトリ所有者の操作です。以下は手順のみで、開発中にデプロイは行っていません。

## A. Vercel + Neon（推奨・無料枠）

### 1. Neon

1. Neon でプロジェクトを作成（リージョンは Vercel の関数リージョンに近い場所）。
2. **最小権限のロール**を作る（オーナーロールをアプリに使わない）:
   ```sql
   CREATE ROLE aiusage_app LOGIN PASSWORD '<strong password>';
   GRANT CONNECT ON DATABASE neondb TO aiusage_app;
   GRANT USAGE, CREATE ON SCHEMA public TO aiusage_app;   -- CREATE はマイグレーションに必要
   ```
   運用を分けたい場合はマイグレーション用ロール（CREATE 権限）とアプリ用ロール（SELECT/INSERT/UPDATE/DELETE のみ）を分ける。
3. **Pooled connection string**（ホスト名に `-pooler`）をコピー。`?sslmode=require` を付ける。

### 2. Vercel

1. リポジトリを Import → **Root Directory: `apps/web`**（`vercel.json` によりビルド/インストールコマンドと Cron が設定されます）。
2. Environment Variables（Production）:

| 変数 | 値 |
|---|---|
| `DATABASE_URL` | Neon の pooled URL（Build と Runtime の両方に設定。`vercel-build` がマイグレーションを実行） |
| `APP_URL` | `https://<project>.vercel.app`（独自ドメインならそれ） |
| `SETUP_TOKEN` | 32 文字程度のランダム値（初回オーナー作成に必要） |
| `CRON_SECRET` | ランダム値（Vercel Cron が `Authorization: Bearer` で送信） |
| `RETENTION_DAYS` | 任意（既定 90） |

3. Deploy → `https://<app>/setup` を開き、メール・パスワード・`SETUP_TOKEN` でオーナーを作成。作成後は `SETUP_TOKEN` を削除しても構いません（2 人目以降のセットアップは不可）。
4. Devices でペアリングコードを作り、各 PC で `aiusage cloud link`。

### 3. 無料枠の注意（重要）

- Neon Free の compute は **プロジェクト毎 100 CU-hours/月**。無通信 5 分でスケールtoゼロしますが、同期や widget のポーリングがあるたびに起床します。PC 2 台 + iPhone なら目安 60〜100 CU-hours/月で、上限に近づく可能性があります。
- 節約策: Collector の `heartbeatSeconds` を 1800 に、Windows widget を local モード（または更新間隔 15 分）、ダッシュボードは開いている時だけ 60 秒毎に更新（バックグラウンドタブでは停止）。
- Neon の使用量は Neon コンソールで確認し、超過しそうなら有料プランかセルフホストへ。

## B. セルフホスト（自宅サーバー / VPS）

### Docker（PGlite 組み込み・DB サーバー不要）

```bash
docker build -t aiusage .
docker run -d --name aiusage -p 3000:3000 -v aiusage-data:/data \
  -e SETUP_TOKEN=$(openssl rand -hex 16) -e APP_URL=https://usage.example.com aiusage
```

### Docker Compose（Postgres）

```bash
export POSTGRES_PASSWORD=$(openssl rand -hex 16) SETUP_TOKEN=$(openssl rand -hex 16)
docker compose up -d --build
```

### Node 直接

```bash
pnpm install --frozen-lockfile
pnpm --filter @aiusage/web build
cd apps/web
DATABASE_URL=pglite:/var/lib/aiusage/pglite SETUP_TOKEN=... NODE_ENV=production npx next start --port 3000
```

- **HTTPS 必須**: Collector・widget は `https://` 以外のサーバーを拒否します（localhost を除く）。Caddy / nginx / Cloudflare Tunnel / Tailscale Serve 等で TLS を終端してください。リバースプロキシ配下では `X-Forwarded-For` を正しく設定するか、信頼しない場合 `TRUST_PROXY=false`。
- **外出先からの閲覧**: Tailscale（tailnet 内のみ公開）や Cloudflare Tunnel + Access が安全です。インターネットに直接公開する場合も、ダッシュボードはログイン必須・API はトークン必須です。
- 保持期間の削除: `curl -H "Authorization: Bearer $CRON_SECRET" https://.../api/v1/cron/cleanup` を cron で 1 日 1 回。
- バックアップ: PGlite はボリューム（`/data`）をスナップショット、Postgres は `pg_dump`。

> Docker イメージのビルドは本開発環境では実行していません（未検証）。`next start` + PGlite（ディスク永続化・再起動後のデータ保持）は検証済み。

## C. ローカルオンリー（クラウドなし）

```powershell
aiusage daemon --serve      # 127.0.0.1:47820
aiusage local-token         # widget の Local collector token に設定
```

Windows widget を **Local collector** モードにすると、クラウドなしでこの PC のアカウントを表示できます（他の PC・iPhone からは見えません）。

## D. リリース

- `git tag v0.1.0 && git push --tags` → `.github/workflows/release.yml` が Windows インストーラー（NSIS/MSI）と Collector の tarball をビルドし、ドラフトリリースに添付。
- 署名: Windows のコード署名証明書（または SignPath 等の OSS 向けサービス）を GitHub Secrets に設定（ROADMAP）。
