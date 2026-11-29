# iPhone セットアップ（ホーム画面 / ロック画面 widget + PWA）

Apple Developer Program への登録や Mac は不要です。

## 1. Scriptable widget

1. App Store から **Scriptable**（無料）をインストール。
2. ダッシュボード → **Settings → Widget tokens → Create token**。表示された `aiu_wid_…` をコピー（読み取り専用・1 回だけ表示）。
3. Scriptable で新規スクリプトを作り、名前を `AI Usage` にして [`apps/scriptable/ai-usage-widget.js`](../apps/scriptable/ai-usage-widget.js) の内容を貼り付け。
   - iCloud Drive の `Scriptable` フォルダにファイルを置いても構いません。
4. スクリプトを Scriptable アプリ内で一度実行 → **Set up** → ダッシュボード URL（`https://…`）とトークンを入力。接続確認後、iOS Keychain に保存されます。
5. ホーム画面を長押し → ＋ → Scriptable → サイズ（小・中・大）を選んで追加 → widget を長押し → **ウィジェットを編集** → Script: `AI Usage`、When Interacting: `Run Script` または `Open URL`（タップでダッシュボードを開く）。
6. ロック画面にも追加できます（四角・円・インライン）。

### パラメータ（任意）

widget 編集画面の **Parameter** に指定:

| 例 | 意味 |
|---|---|
| `favorites` | お気に入りアカウントだけ |
| `provider=anthropic` | 1 サービスだけ（openai / anthropic / google / xai …） |
| `sort=remaining` / `sort=reset` | 残量の少ない順 / リセットが近い順 |
| `account=<id>` | 1 アカウントだけ（ダッシュボードのアカウント URL の末尾） |
| `provider=openai;sort=reset` | 組み合わせ |

### 表示内容

- **小**: 最重要の使用枠を最大 4 件（残量 20% 未満を最優先、次にお気に入り）。値（アイコン + %）が先頭に来るので切れません。
- **中**: アカウント 4 件 × 主要 2 枠。
- **大**: アカウント 7 件 × 主要 2 枠 + リセットまでの時間 / 古いデータの警告。
- 右上: 最終同期（`synced 5m ago`）またはオフライン時は `offline · HH:MM`（キャッシュ時刻）。
- 残量: 緑 ≥50% / 黄 20–50% / 赤 <20% / 灰 不明。色に加えて `✓ ! ✕ ?` と数値を表示。
- 観測後にリセット時刻を過ぎた枠は値を出さず「—」になります（古い残量を最新として表示しない）。

### 更新頻度について

iOS が widget の更新タイミングを決めます（目安 15〜60 分、電池状況により変動）。スクリプトは 15 分後の更新を要求しますが、リアルタイム更新は保証されません。最新値はダッシュボード（PWA）で確認してください。

### セキュリティ

- URL とトークンは Scriptable の Keychain API で iOS Keychain に保存され、スクリプトファイルには含まれません。
- `aiu_dev_`（書き込み可能なデバイストークン）や `http://`（localhost 以外）は設定画面で拒否されます。
- トークンを無くした・端末を手放す場合: ダッシュボードの Settings で該当トークンを **Revoke**。

## 2. Web ダッシュボードをホーム画面に追加（PWA）

Safari でダッシュボードを開き、共有 → **ホーム画面に追加**。全画面アプリとして起動し、ライト/ダークは端末設定に追従（右上のボタンで切替可）。オフライン時は最後に表示したデータを「Offline — showing data cached at …」付きで表示します。

## 3. 確認済み / 未確認

- モック Scriptable ランタイムで全サイズのレイアウト収まり・各種エラー処理を自動テスト済み（`apps/scriptable/test`）。
- **実機の Scriptable では未検証**です。表示崩れがあれば `pnpm --filter @aiusage/scriptable preview` の HTML プレビューと比較して報告してください。
