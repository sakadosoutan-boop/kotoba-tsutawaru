# ことばは、どこまで伝わる？（kotoba-tsutawaru）— CLAUDE.md

国語（現代文）の授業で遊ぶ、ことばのゲーム（国語版ito・国語版ディクシット）。教室のスクリーンと生徒の端末を GAS でつなぐ。しくみは姉妹教材 kuuhaku（sakadosoutan-boop/kuuhaku）と同じ。

## 最重要ルール

- 本体は `index.html` 一枚。ビルドなし・外部ライブラリなし（QR コードも自前）。絵は `assets/cards/` に置く。
- 画面は二つに分ける：スクリーン（`#/screen/…`、プロジェクター用・先生が操作）と生徒の端末（`#/play`）。秘密の情報（語り手の絵・数字）はスクリーンにも他の生徒にも出さない。
- ことばは日本語・English・Français。画面の文字は `T`、お題は `ITO`、しばりは `RULES`、名画の名前は `PAINT` に三つとも書く。
- ito の数字は `nums(round, team, seed)` で決まる。seed=0 は印刷した数字カードと同じ数字なので、式を変えない。
- 投稿の規則（30字・NG語・個人情報）は `index.html` の `checkText` と `gas/Code.gs` の `checkText_` で同じに保つ。GAS なしで動く `Local.handle` も `gas/Code.gs` と同じ規則に保つ。
- 個人情報は集めない。端末識別子は乱数の英数字。
- スマホ縦（360px）とプロジェクター（1366×768）の両方で確かめる。

## 検証

| コマンド | 内容 |
| --- | --- |
| `node tests/gas.test.js` | `gas/Code.gs` を Node 上のモックで動かす API テスト |
| `node tests/e2e.js` | Playwright でスクリーン＋生徒3台を GAS モックでつなぐ通しテスト（`ONLY=sync|local|embed|group`） |

Playwright はインストール済みの Chromium を使う（`playwright install` はしない）。変更後は両方を通す。

## 公開

既定のブランチへの push で `.github/workflows/pages.yml` が GitHub Pages に公開する。

## コミット規約

`feat:` / `fix:` / `docs:` / `chore:` ＋日本語要約。README・手引きも日本語。
