# ROADMAP

## 直近（実アカウント検証後）

- [ ] 実アカウントでの検証と修正: Codex（ログイン済み）、Claude Code status line、`claude /usage`、agy、grok
- [ ] Windows 実機での widget インストーラー検証（CI の `windows-widget` ジョブ）、SmartScreen 対策のコード署名
- [ ] 実機 Scriptable での表示確認・微調整
- [ ] Collector の npm 公開（`@aiusage/collector`）と GitHub Releases からの配布
- [ ] Vercel + Neon 本番デプロイ手順の実地確認、Neon の CU-hours 実測

## 機能

- [ ] ダッシュボードからの「今すぐ収集」要求（次回 heartbeat で Collector に通知）
- [ ] Web Push による残量低下・更新日前通知（`notification_rules` の `web_push` チャネル）
- [ ] 契約更新日の通知・月額/年額の合計表示（同一通貨のみ合算、為替換算はしない）
- [ ] 履歴分析: 日別・週別の消費傾向、消費速度、リセット前に上限到達する可能性（**推定値として明示**）、未使用のままリセットされた枠
- [ ] 余裕のあるアカウントの提示（同一単位・同一サービス内のみ比較）
- [ ] i18n（日本語 UI）
- [ ] パスキー（WebAuthn）ログイン、セッション一覧と個別失効
- [ ] Windows: タスクバー埋め込み表示、トレイアイコンに最小残量を描画
- [ ] macOS メニューバー（Tauri の流用）、Linux トレイ
- [ ] ネイティブ iOS（SwiftUI + WidgetKit）。`/api/v1/widget` をそのまま利用

## プロバイダー

- [ ] OpenAI API / Anthropic API（公式 Admin API, Admin キーはローカルの環境変数参照）
- [ ] Gemini API（Cloud Quotas / Monitoring）
- [ ] GitHub Copilot（組織: 公式 metrics API）
- [ ] Cursor（Team: Admin API）
- [ ] Gemini CLI（Workspace アカウント向け: 公式な非対話出力が提供されれば）
- [ ] Grok / Antigravity の公式ドキュメント化に追従

## セキュリティ・運用

- [ ] CSP の nonce 化（`'unsafe-inline'` の排除）
- [ ] Windows の `secrets.json` を DPAPI で暗号化
- [ ] GitHub Actions のアクションを SHA ピン留め
- [ ] E2E 暗号化オプション（サーバーに数値も見せない構成）
- [ ] 監査ログ（デバイス追加・失効・トークン発行）
