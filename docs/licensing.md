# ライセンス (Licensing)

## 本プロジェクト

- ライセンス: **MIT**（`LICENSE`）。著作権表記は「AI Usage Dashboard contributors」。公開前に著作権者名を確定すること。

## 参考にした OSS とコードの扱い

| プロジェクト | ライセンス | 扱い |
|---|---|---|
| steipete/CodexBar | MIT | ドキュメント・実装の**知見のみ参照**（API フィールド名、取得経路、エッジケース）。コードはコピーしていない。CLI の JSON 出力を外部プロセスとして取り込む adapter を提供（結合なし） |
| janekbaraniewski/openusage | MIT | Antigravity status-line ペイロード形式・status-line ブリッジ方式を参照。コードはコピーしていない |
| acrdlph/cclimits | MIT | モデル別週間枠を汎用に扱う考え方を参照 |
| medenmite/ai-usage-tracker | **GPL-3.0** | 調査のみ。**コードは一切取り込んでいない**（MIT と非互換になるため） |
| openai/codex（app-server スキーマ） | Apache-2.0 | `codex app-server generate-json-schema` で生成した型定義を調査に使用。リポジトリには含めていない |

## 依存ライブラリ（2026-11-29 時点の調査結果）

### npm（Web アプリの本番依存, `pnpm licenses list --prod`）

| ライセンス | 件数 | 例 |
|---|---|---|
| MIT | 15 | next, react, react-dom, zod, postcss |
| Apache-2.0 | 11 | @electric-sql/pglite, drizzle-orm, sharp, playwright(開発) |
| LGPL-3.0-or-later | 2 | @img/sharp-libvips-*（Next.js の任意依存 sharp が同梱するネイティブライブラリ。本アプリは next/image の最適化を使用していない） |
| ISC / BSD-3-Clause / 0BSD | 4 | semver, picocolors, source-map-js, tslib |
| Unlicense | 1 | postgres |
| CC-BY-4.0 | 1 | caniuse-lite（データ） |
| Apache-2.0 OR MIT | 1 | @tauri-apps/api |
| OFL-1.1（フォント） | 2 | @fontsource-variable/archivo（Web・Windows widget に同梱）, @fontsource-variable/m-plus-2（Web に同梱）。フォントファイルを改変せず同梱・配信。OFL は再配布可（フォント単体の販売は不可） |

Collector の配布物（`dist/aiusage.mjs`）は zod（MIT）, commander（MIT）, @aiusage/core（MIT）をバンドルする。ライセンス全文は `packages/collector/THIRD_PARTY_NOTICES.md`（パッケージに同梱）。

### Rust（Windows widget, `cargo metadata`）

約 530 crate。大半が `MIT OR Apache-2.0` / `MIT` / `Apache-2.0`。注意が必要なもの:

| ライセンス | crate | 対応 |
|---|---|---|
| MPL-2.0 | cssparser, selectors, dtoa-short, option-ext など 5 件（Tauri/WebView 関連） | ファイル単位の弱いコピーレフト。改変しなければバイナリ配布可。ソースは crates.io で入手可能である旨を配布物の NOTICE に記載する |
| Unicode-3.0 | ICU 関連 | 許容的 |
| CDLA-Permissive-2.0 | webpki-roots | 許容的（データ） |
| LGPL-2.1-or-later（選択肢の一つ） | r-efi（`MIT OR Apache-2.0 OR LGPL-2.1-or-later`） | MIT を選択 |

GPL などの強いコピーレフトは含まれていない。

## リリース時のチェックリスト

- [ ] `pnpm licenses list --prod` と `cargo metadata`（または `cargo about`）で一覧を再生成し、NOTICE を同梱
- [ ] Tauri インストーラーに第三者ライセンス（`THIRD_PARTY_NOTICES`）を同梱
- [ ] 商標: OpenAI/Anthropic/Google/xAI の名称はサービス名の記述（指示的使用）に留め、ロゴは使用しない（現状、ロゴは不使用）
