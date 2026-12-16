// ブラウザでの通しテストとスクリーンショット（node tests/e2e.js）
// Playwright（インストール済みの Chromium）を使う。playwright install は不要。
// スクリーン（1366×768）1台と、生徒の端末（360×740）3台を、GAS のモック（tests/gas-mock.js）でつなぐ。
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const assert = require('assert');
const { chromium } = require('playwright');
const { createGas } = require('./gas-mock');

const ROOT = path.join(__dirname, '..');
const SHOTS = path.join(__dirname, 'screenshots');
const GAS_URL = 'https://script.google.com/macros/s/MOCK/exec';
const PIN = '2468';
fs.mkdirSync(SHOTS, { recursive: true });

function serve() {
  return new Promise(res => {
    const types = { '.html': 'text/html; charset=utf-8', '.svg': 'image/svg+xml', '.jpg': 'image/jpeg', '.png': 'image/png' };
    const srv = http.createServer((req, rsp) => {
      const p = path.join(ROOT, decodeURIComponent(new URL(req.url, 'http://x').pathname));
      if (!p.startsWith(ROOT) || !fs.existsSync(p) || fs.statSync(p).isDirectory()) { rsp.writeHead(404); return rsp.end(); }
      rsp.writeHead(200, { 'Content-Type': types[path.extname(p)] || 'application/octet-stream' }); fs.createReadStream(p).pipe(rsp);
    }).listen(0, () => res(srv));
  });
}
let count = 0;
const step = async (name, fn) => { await fn(); count++; console.log('  ok', name); };

async function newPage(browser, vp, name, gas, opts = {}) {
  const ctx = await browser.newContext(Object.assign({ viewport: vp, deviceScaleFactor: 1, hasTouch: vp.width < 800, isMobile: vp.width < 800, locale: 'ja-JP' }, opts));
  if (gas) {
    await ctx.route(GAS_URL + '**', async route => {
      const req = route.request(); let body;
      if (req.method() === 'POST') body = gas.post(req.postData()); else body = gas.get(Object.fromEntries(new URL(req.url()).searchParams));
      gas.advance(0.05);
      await route.fulfill({ status: 200, contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' }, body: JSON.stringify(body) });
    });
  }
  const page = await ctx.newPage();
  page.errors = [];
  page.on('pageerror', e => page.errors.push(name + ': ' + e.message));
  page.on('console', m => { if (m.type() === 'error' && !/favicon/.test(m.text())) page.errors.push(name + ': ' + m.text()); });
  page.shot = async n => page.screenshot({ path: path.join(SHOTS, `${name}-${n}.png`) });
  return { ctx, page };
}
const until = (page, fn, arg, timeout = 12000) => page.waitForFunction(fn, arg, { timeout });
const text = (page, sel) => page.textContent(sel);
/* 設定の引き出しが開いていたら閉じる（開いたままだと後ろの画面は押せない） */
const closeSet = async page => { if (await page.$('#dset[open]')) await page.click('[data-a=closeset]'); };
/* 幕間（全画面の演出）が消えるのを待つ */
const noSplash = page => until(page, () => !document.querySelector('#fx.on'), null, 8000);

async function syncedFlow(browser, base) {
  console.log('[GAS でつなぐ] スクリーン 1366×768 ＋ 生徒 360×740 ×3');
  const gas = createGas({ pin: PIN });
  const { page: scr } = await newPage(browser, { width: 1366, height: 768 }, 'screen', gas);
  const studs = [];
  for (const [nm, lang] of [['s1', 'ja-JP'], ['s2', 'en-US'], ['s3', 'fr-FR']]) studs.push((await newPage(browser, { width: 360, height: 740 }, nm, gas, { locale: lang })).page);
  const [A, B, C] = studs;

  await step('スクリーン：GAS の URL 付きで開き、暗証番号とルームを入れるとつながる', async () => {
    await scr.goto(base + '?gas=' + encodeURIComponent(GAS_URL) + '#/screen/setup');
    await scr.waitForSelector('#fRoom');
    await scr.fill('#fRoom', '2a'); await scr.press('#fRoom', 'Tab');
    await scr.selectOption('#fN', '3');
    await scr.fill('#fPin', PIN); await scr.press('#fPin', 'Tab');
    await scr.click('[data-a=ping]');
    await until(scr, () => /つながりました/.test(document.querySelector('#pingMsg').textContent));
    await until(scr, () => document.querySelector('#conn').classList.contains('ok'));
    assert.match(await text(scr, '.roomtag'), /2A/);
    await until(scr, () => !document.querySelector('#dset[open]'));   // つながると設定は自動で閉じる
    assert.ok(gas.sheets.get('rooms').data.length >= 2, 'シートに控えがある');
  });
  let joinUrl;
  await step('スクリーン：参加の QR コードと URL（ルームと GAS の URL を含む）', async () => {
    joinUrl = await text(scr, '#joinurl');
    assert.match(joinUrl, /room=2A/); assert.match(joinUrl, /gas=/); assert.match(joinUrl, /#\/play$/);
    assert.ok(await scr.$('.qr svg path'));
    await scr.shot('1-lobby');
  });
  await step('生徒：QR の URL で開き、端末のことばで表示される（en・fr）', async () => {
    for (const p of studs) await p.goto(joinUrl);
    await until(A, () => /班を選ぶ/.test(document.querySelector('#app').textContent));
    await until(B, () => /Choose your team/.test(document.querySelector('#app').textContent));
    await until(C, () => /Choisis ton équipe/.test(document.querySelector('#app').textContent));
    await C.shot('1-join');
  });
  const join = async (p, unit, seat) => { await p.click(`[data-p=unit][data-v="${unit}"]`); await p.click(`[data-p=seat][data-v="${seat}"]`); await p.click('[data-p=dojoin]'); await p.waitForSelector('.me'); };
  await step('生徒：班と席を選んで参加。スクリーンに席が出る', async () => {
    await join(A, 0, 1); await join(B, 1, 2); await join(C, 2, 1);
    await until(scr, () => /参加 3人/.test(document.querySelector('#pcount').textContent));
    await until(scr, () => document.querySelectorAll('.units small')[1].textContent.includes('席2'));
    assert.match(await text(A, '.wait'), /待って/);
  });
  await step('同じ席で参加すると、知らせが出る', async () => {
    const { page: D } = await newPage(browser, { width: 360, height: 740 }, 's4', gas);
    await D.goto(joinUrl); await until(D, () => !!document.querySelector('[data-p=unit]'));
    await D.click('[data-p=unit][data-v="0"]');
    await until(D, () => document.querySelector('[data-p=seat][data-v="1"]').classList.contains('taken'));   // 使用中の席は印がつく
    await join(D, 0, 1);
    assert.match(await text(D, '.ngmsg'), /同じ席/);
    await D.context().close();
  });

  /* ---------- ① ito ---------- */
  await step('①：スクリーンでお題を出すと、生徒の端末に自分の数字（班・席で決まる）が出る', async () => {
    await scr.click('[data-go=ito]');
    await scr.waitForSelector('.topic');
    await until(A, () => !!document.querySelector('#pnum'));
    await A.click('[data-p=shownum]');
    const n = await text(A, '#pnum');
    const expect = await scr.evaluate(() => numOf('class', 1, 0, 1, 0));
    assert.strictEqual(Number(n), expect);
    assert.strictEqual(expect, 52, '印刷した数字カード（1回・1班・席1）と同じ');
    await until(C, () => /Thème/.test(document.querySelector('#app').textContent) && /人生でうれしいこと/.test(document.querySelector('#app').textContent));
    await A.shot('2-ito'); await C.shot('2-ito');
    await scr.shot('2-ito');
  });
  await step('①：ことばを送る。NG語は断る', async () => {
    await A.fill('#pWord', '43くらい'); await A.click('[data-p=word]');
    await until(A, () => /数字は書かずに/.test(document.querySelector('#toast').textContent));
    assert.ok(!(await A.evaluate(() => Player.me.w)), '数字入りのことばは送らない');
    await A.fill('#pWord', 'ばか'); await A.click('[data-p=word]');
    await until(A, () => /使えないことば/.test(document.querySelector('#toast').textContent));
    gas.advance(3);
    await A.fill('#pWord', 'まあまあの晴れ'); await A.click('[data-p=word]');
    await until(A, () => /送りました/.test(document.querySelector('#app').textContent));
    await until(scr, () => /ことばを送った人：1人/.test(document.querySelector('#app').textContent));
  });
  await step('①：1班を開示 → 生徒が「出す」→ 出した順にスクリーンに並び、得点を確定', async () => {
    const { page: A2 } = await newPage(browser, { width: 360, height: 740 }, 's1b', gas);
    await A2.goto(joinUrl); await until(A2, () => !!document.querySelector('[data-p=unit]'));
    await join(A2, 0, 3);
    await scr.click('[data-a=irv][data-v="0"]');
    await until(A, () => !!document.querySelector('[data-p=play]'));
    await until(B, () => /Another team/.test(document.querySelector('#app').textContent));
    /* 席3（数字10）→ 席1（数字52）の順に出す＝正しい順 */
    await until(A2, () => !!document.querySelector('[data-p=play]'));
    await A2.click('[data-p=play]'); await until(A2, () => /出しました/.test(document.querySelector('#app').textContent));
    await A.click('[data-p=play]'); await until(A, () => /出しました/.test(document.querySelector('#app').textContent));
    await until(scr, () => document.querySelectorAll('#seq .card').length === 2);
    const cards = await scr.$$eval('#seq .card b', els => els.map(e => e.textContent));
    assert.deepStrictEqual(cards, ['10', '52']);
    assert.match(await text(scr, '#seq'), /まあまあの晴れ/);
    await scr.shot('3-ito-reveal'); await A.shot('3-ito-played');
    await scr.click('[data-a=iok]');
    await until(scr, () => /① 第1回 1班 ＋15点/.test(document.querySelector('#app').textContent));
    await until(A, () => /15点/.test(document.querySelector('.me .pill').textContent));
    await A2.context().close();
  });
  await step('①：端末のない人の数字を足せる・やり直しできる', async () => {
    await scr.click('[data-a=irv][data-v="1"]');
    await scr.click('#iman summary');
    await scr.click('[data-a=iman][data-v="1,3"]');
    await until(scr, () => document.querySelectorAll('#seq .card').length === 1);
    await scr.click('[data-a=iback]');
    await until(scr, () => document.querySelectorAll('#seq .card').length === 0);
  });
  await step('①：全班いっせいに開示 → 班ごとの列に並ぶ。Space キーで得点を確定し、「次へ」は第2回へ', async () => {
    await scr.click('#iman summary');
    await scr.click('[data-a=irv][data-v="-1"]');
    await until(scr, () => document.querySelectorAll('.lanes .lane').length === 3);
    for (const p of [A, B]) { await until(p, () => !!document.querySelector('[data-p=play]')); await p.click('[data-p=play]'); }
    await until(scr, () => [0, 1].every(i => document.querySelectorAll('.lanes .lane')[i].querySelectorAll('.card').length === 1));
    /* 生徒の端末にも、自分の班の列（数字・ことば・得点）が出る */
    await until(A, () => document.querySelectorAll('.plane .lc').length === 1 && /15/.test(document.querySelector('.plane .plp').textContent));
    assert.match(await text(A, '.plane'), /まあまあの晴れ/);
    await A.waitForTimeout(900);
    await A.shot('3b-ito-lane');
    await until(scr, () => /得点を確定/.test(document.querySelector('#next').textContent));
    await noSplash(scr);
    await scr.shot('3b-ito-lanes');
    await scr.keyboard.press('Space');
    await until(scr, () => /第2回へ/.test(document.querySelector('#next').textContent));
    assert.deepStrictEqual(await scr.evaluate(() => Host.S.log.filter(e => /^ito-1-[01]$/.test(e.k)).map(e => e.p)), [15, 15]);
    await scr.click('[data-a=iok]');   // 得点を更新しても二重にならない
    assert.deepStrictEqual(await scr.evaluate(() => [Host.score(0), Host.score(1)]), [15, 15]);
  });

  /* ---------- ② ディクシット（全員がいっせいに準備 → 1班ずつ当てる） ---------- */
  await step('②：準備 → どの班の端末にも、自分の班の6枚（同じ絵柄）と「選ぶ」が出る', async () => {
    await scr.click('#tabs a[href="#/screen/dixit"]');
    await until(scr, () => document.querySelectorAll('.prep').length === 3);
    for (const [p, u] of [[A, 0], [B, 1], [C, 2]]) {
      await until(p, () => document.querySelectorAll('[data-p=pick]').length === 6);
      const mine = await p.$$eval('.choose .pic img', els => els.map(e => e.getAttribute('src')));
      const hand = await scr.evaluate(u => Host.hand(u).map(id => cardSrc(id)), u);
      assert.deepStrictEqual(mine, hand, `${u + 1}班の6枚`);
      assert.strictEqual(new Set(mine.map(x => x.split('.').pop())).size, 1, '1つの手札は同じ絵柄');
    }
  });
  await step('②：準備 → 絵とヒントを決めた班がスクリーンに出る（絵・ヒントは出ない）', async () => {
    await A.click('[data-p=pick][data-v="2"]');
    gas.advance(3);
    await A.fill('#pHint', 'ひとりで待つ夜'); await A.click('[data-p=hint]');
    await B.click('[data-p=pick][data-v="0"]');
    gas.advance(3);
    await B.fill('#pHint', 'しずかな朝'); await B.click('[data-p=hint]');
    await C.click('[data-p=pick][data-v="1"]');
    await until(scr, () => /（準備 2／3）/.test(document.querySelector('#next').textContent));
    await until(scr, () => document.querySelectorAll('.prep.ok').length === 2);
    assert.ok(!(await text(scr, '#app')).includes('ひとりで待つ夜'), 'ヒントはまだスクリーンに出ない');
    assert.ok(!(await text(B, '#app')).includes('ひとりで待つ夜'), 'ほかの班のヒントは端末にも出ない');
    await until(A, () => /準備OK/.test(document.querySelector('#app').textContent));
    await noSplash(scr);
    await scr.shot('4-dx-prep'); await A.shot('4-dx-prep');
  });
  await step('②：第1ラウンド（語り手 1班）→ ヒントが出て、2班・3班が答える。班の答えは班で1つ', async () => {
    await scr.click('#next');
    await until(B, () => !!document.querySelector('[data-p=guess]') && /ひとりで待つ夜/.test(document.querySelector('#app').textContent));
    await until(A, () => /あなたの班の番|ほかの班が当てようと/.test(document.querySelector('#app').textContent));
    assert.strictEqual(await A.$$eval('[data-p=guess]', e => e.length), 0, '語り手の班は答えない');
    await B.click('[data-p=guess][data-v="2"]');
    await until(C, () => !!document.querySelector('[data-p=guess]'));
    await C.click('[data-p=guess][data-v="4"]');
    await until(scr, () => /2／2/.test(document.querySelector('#app').textContent));
    assert.match(await text(scr, '#next'), /答え合わせ！（2／2）/);
    await until(B, () => /班の答え：3番|Your team’s answer: No\. 3/.test(document.querySelector('#app').textContent));
    await C.shot('5-dx-guess'); await scr.shot('5-dx-guess');
  });
  await step('拡大：絵を押すと拡大し、← → で同じ手札の次の絵へ。Esc で閉じる', async () => {
    await noSplash(scr);
    await scr.click('.hand .pic >> nth=0');
    await until(scr, () => document.querySelector('#zoom').classList.contains('on') && document.querySelectorAll('#zs figure').length === 6);
    assert.match(await text(scr, '#zcap'), /1 \/ 6/);
    await scr.keyboard.press('ArrowRight');
    await until(scr, () => /2 \/ 6/.test(document.querySelector('#zcap').textContent));
    assert.strictEqual(await scr.evaluate(() => Host.S.phase), 'dx-guess', '拡大中の → は「次へ」にならない');
    await scr.waitForTimeout(900);
    await scr.shot('5b-zoom');
    await scr.keyboard.press('Escape');
    await until(scr, () => !document.querySelector('#zoom').classList.contains('on'));
    /* 生徒の端末：⤢ で拡大し、横にスワイプ（スクロール）すると次の絵 */
    await C.click('.zb >> nth=2');
    await until(C, () => document.querySelector('#zoom').classList.contains('on'));
    assert.match(await text(C, '#zcap'), /3 \/ 6/);
    await C.evaluate(() => { const z = document.querySelector('#zs'); z.scrollLeft = z.clientWidth * 4; z.dispatchEvent(new Event('scroll')); });
    await until(C, () => /5 \/ 6/.test(document.querySelector('#zcap').textContent));
    await C.waitForTimeout(900);
    await C.shot('5c-zoom');
    await C.click('.zx');
    await until(C, () => !document.querySelector('#zoom').classList.contains('on'));
  });
  await step('②：答え合わせ → 「ちょうどいい」。語り手と当てた班に＋3。生徒の端末にも結果', async () => {
    await scr.click('[data-a=dph][data-v="dx-reveal"]');
    await until(scr, () => /ちょうどいい/.test((document.querySelector('.verdict') || {}).textContent));
    assert.strictEqual(await scr.$$eval('.pic.right', e => e.length), 1);
    await until(B, () => /Correct!/.test(document.querySelector('#app').textContent));
    await until(C, () => /Raté/.test(document.querySelector('#app').textContent));
    await scr.shot('6-dx-reveal'); await B.shot('6-dx-reveal');
    await scr.click('[data-a=dok]');
    await until(scr, () => /第1ラウンドの得点を確定/.test(document.querySelector('#ctl').textContent));
    const sc = await scr.evaluate(() => [0, 1, 2].map(i => Host.score(i)));
    assert.deepStrictEqual(sc, [18, 18, 0]);
  });
  await step('②：次のラウンド → 語り手は2班。準備しておいたヒントがすぐ出て、班の答えは消える', async () => {
    await scr.click('[data-a=dnext]');
    await until(A, () => !!document.querySelector('[data-p=guess]') && /しずかな朝/.test(document.querySelector('#app').textContent));
    assert.strictEqual(await A.$$eval('.pic.sel', e => e.length), 0);
    await until(B, () => /Your team’s round|あなたの班の番/.test(document.querySelector('#app').textContent));
    await until(scr, () => document.querySelector('#hintv').textContent === 'しずかな朝');
  });
  await step('タイマー：スクリーンで始めると生徒の端末にも残り時間', async () => {
    await scr.selectOption('#tpre', '60');
    await until(A, () => !!document.querySelector('#ptm'));
    assert.match(await text(A, '#ptm'), /^[01]:\d\d$/);
    await scr.click('#tgo');
  });

  /* ---------- ③ 結果 ---------- */
  await step('③：下位から発表、最後にまとめのことば（スクリーンの字幕は English）', async () => {
    await scr.click('#tabs a[href="#/screen/result"]');
    await scr.click('[data-a=rall]');
    await until(scr, () => /いちばん伝わったのは/.test(document.querySelector('#app').textContent));
    assert.match(await text(scr, '.final'), /Words never get across/);
    await until(C, () => /Résultats/.test(document.querySelector('#app').textContent));
    await scr.shot('7-result'); await C.shot('7-result');
  });
  await step('③：ふりかえり（ことばの物差し・ヒント集）に、①のことばと②のヒントが残る', async () => {
    await scr.click('[data-a=rview][data-v=ruler]');
    await until(scr, () => /まあまあの晴れ/.test([...document.querySelectorAll('.rw')].map(e => e.textContent).join()));
    await scr.shot('8-ruler');
    await scr.click('[data-a=rview][data-v=hints]');
    await until(scr, () => document.querySelectorAll('.hc').length === 1 && /ひとりで待つ夜/.test(document.querySelector('.hc').textContent));
    const hv = await scr.evaluate(() => ({ n: document.querySelectorAll('.hc .hvc').length, ans: document.querySelectorAll('.hc .hvc.ans').length, sum: [...document.querySelectorAll('.hc .hvn')].reduce((t, b) => t + +b.textContent, 0), g: Object.keys(Host.S.hist.dx[1].gs).length, arch: HArch.game(Host.S.gid).length }));
    assert.deepStrictEqual({ n: hv.n, ans: hv.ans, arch: hv.arch }, { n: 6, ans: 1, arch: 1 }, 'ヒント集に手札6枚・語り手の絵・記録');
    assert.ok(hv.g > 0 && hv.sum === hv.g, 'どの絵に何票：合計が答えた数と同じ ' + JSON.stringify(hv));
    await scr.shot('9-hints');
  });
  await step('スクリーンのことばを English に切り替え', async () => {
    await scr.click('#tabs a[href="#/screen/setup"]');
    await scr.waitForSelector('#dset summary');
    if (!(await scr.$eval('#dset', d => d.open))) await scr.click('#dset summary');
    await scr.selectOption('#fLang', 'en'); await scr.selectOption('#fSub', 'fr');
    await closeSet(scr);
    await scr.click('#tabs a[href="#/screen/result"]');
    await until(scr, () => /Best communicators/.test(document.querySelector('#app').textContent));
  });
  const errs = [scr, ...studs].flatMap(p => p.errors);
  assert.deepStrictEqual(errs, [], 'ページのエラーなし');
  await scr.context().close(); for (const p of studs) await p.context().close();
}

async function localFlow(browser, base) {
  console.log('[この端末だけ（GAS なし）] スクリーン 1366×768・タブ2つ');
  const ctx = await browser.newContext({ viewport: { width: 1366, height: 768 }, locale: 'ja-JP', acceptDownloads: true });
  const scr = await ctx.newPage(); scr.errors = []; scr.on('pageerror', e => scr.errors.push(e.message));
  await step('GAS なしでも、スクリーンだけで手入力で遊べる', async () => {
    await scr.goto(base + '#/screen/setup');
    await until(scr, () => /この端末だけ/.test(document.querySelector('#conn').textContent));
    await closeSet(scr);
    await scr.click('[data-go=dixit]');
    await until(scr, () => document.querySelectorAll('.prep').length === 6);
    await noSplash(scr);
    assert.match(await text(scr, '#next'), /第1ラウンドへ（準備 0／6）/);
    await scr.click('#next');
    await until(scr, () => Host.S.phase === 'dx-guess');
    assert.ok(await scr.$eval('#next', b => b.disabled), '語り手の絵が決まるまで答え合わせはできない');
    await noSplash(scr);
    await scr.click('#dman summary');
    await scr.click('[data-a=dans][data-v="0"]');
    await scr.click('[data-a=dguess][data-v="1,0"]');
    await scr.click('[data-a=dguess][data-v="2,3"]');
    await scr.click('[data-a=dph][data-v="dx-reveal"]');
    await until(scr, () => /ちょうどいい/.test((document.querySelector('.verdict') || {}).textContent));
  });
  await step('同じブラウザの別タブ（生徒）とは localStorage でつながる', async () => {
    const room = await scr.evaluate(() => Host.S.room);
    const stu = await ctx.newPage(); stu.errors = []; stu.on('pageerror', e => stu.errors.push(e.message));
    await stu.setViewportSize({ width: 360, height: 740 });
    await stu.goto(base + '?room=' + room + '#/play');
    await until(stu, () => !!document.querySelector('[data-p=unit]'));
    await stu.click('[data-p=unit][data-v="3"]'); await stu.click('[data-p=seat][data-v="1"]'); await stu.click('[data-p=dojoin]');
    await until(scr, () => /参加 1人/.test(document.querySelector('#pcount').textContent));
    await until(stu, () => /答え|当たり|はずれ|語り手の絵/.test(document.querySelector('#app').textContent));
    assert.deepStrictEqual(stu.errors, []);
  });
  await step('「次へ」ボタン（Space）で、得点の確定 → 次のラウンドへと進む', async () => {
    await noSplash(scr);
    assert.match(await text(scr, '#next'), /得点を確定/);
    await scr.keyboard.press('Space');
    await until(scr, () => /次のラウンドへ/.test(document.querySelector('#next').textContent));
    assert.deepStrictEqual(await scr.evaluate(() => [Host.score(1), Host.score(2)]), [3, 0]);
    /* リモコンの二度押し対策：0.35秒以内の「次へ」は無視する */
    await scr.evaluate(() => { Host.lastNext = Date.now(); Host.act('next'); });
    assert.strictEqual(await scr.evaluate(() => Host.S.dx.n), 1);
    await scr.waitForTimeout(400);
    await scr.click('#next');
    await until(scr, () => Host.S.dx.n === 2 && Host.S.phase === 'dx-guess' && Host.S.dx.st === 1);
  });
  await step('タイマー：場面が始まると既定の時間（答える30秒・準備3分）で自動で動き、答え合わせで止まる', async () => {
    assert.deepStrictEqual(await scr.evaluate(() => [Host.S.timer.run, Math.round(Host.tLeft())]), [true, 30]);
    await scr.evaluate(() => Host.act('dprep'));
    await until(scr, () => Host.S.timer.run && Math.round(Host.tLeft()) === 180);
    await scr.evaluate(() => { FX.skip(); Host.act('dst', '1'); Host.act('dph', 'dx-reveal'); });
    await until(scr, () => Host.S.phase === 'dx-reveal' && !Host.S.timer.run);
  });
  await step('ゲームの選択：「①だけ」で②のタブが消え、①の最後の回のあとは③へ。回数は設定どおり', async () => {
    await scr.evaluate(() => { Host.act('games', 'ito'); Host.S.itoN = 1; Host.changed(); });
    await until(scr, () => ![...document.querySelectorAll('#tabs a')].some(a => /ちょうどよく/.test(a.textContent)));
    await scr.click('#tabs a[href="#/screen/ito"]');
    await until(scr, () => Host.S.phase === 'ito-think' && Host.S.timer.run && Math.round(Host.tLeft()) === 60);
    await noSplash(scr);
    await scr.evaluate(() => { Host.act('irv', '-1'); Host.S.ito.man[Host.S.ito.round + ':-1'] = [{ v: 12, s: 1, u: 0, t: 1 }, { v: 40, s: 2, u: 0, t: 2 }]; Host.changed(); Host.act('iok'); });
    await until(scr, () => /③ 結果発表へ/.test(document.querySelector('#next').textContent));
  });
  await step('ことばの物差し：画像（PNG）で保存。「新しいゲーム」にしても、クラスの記録として残る', async () => {
    await scr.evaluate(() => { const h = Host.S.hist.ito; h[1] = { tp: 9, items: { 0: [{ v: 12, w: 'ちょっとだけ', u: 0 }, { v: 88, w: 'とても長いことばでも切れずに折り返して表示される', u: 0 }] } }; Host.archive(1); Host.S.rview = 'ruler'; Host.changed(); });
    await scr.click('#tabs a[href="#/screen/result"]');
    await noSplash(scr);
    await scr.evaluate(() => { Host.S.rview = 'ruler'; Host.changed(); });
    await until(scr, () => /ちょっとだけ/.test(document.querySelector('#app').textContent));
    const [dl] = await Promise.all([scr.waitForEvent('download'), scr.click('[data-a=rpng]')]);
    assert.match(dl.suggestedFilename(), /^kotoba-ruler-.+\.png$/);
    const png = require('fs').readFileSync(await dl.path());
    assert.strictEqual(png.slice(1, 4).toString(), 'PNG'); assert.ok(png.length > 20000, 'PNG の大きさ ' + png.length);
    await scr.click('.pngv button');
    await scr.evaluate(() => { const h = Host.S.dx.hands[0]; Host.S.hist.dx[1] = { st: 0, rule: 3, hint: 'のこるヒント', card: h[2], v: 'just', hand: h.slice(), ans: 2, gs: { 1: 2, 2: 4 } }; Host.archiveDx(1); });
    await scr.evaluate(() => { Host.act('reset'); Host.act('reset'); Host.S.rview = 'ruler'; Host.changed(); });
    assert.strictEqual(await scr.evaluate(() => Object.keys(Host.S.hist.ito).length), 0);
    const opts = await scr.$$eval('#rsel option', o => o.map(x => x.value).filter(Boolean));
    assert.ok(opts.length >= 1, '過去の記録が選べる');
    await scr.selectOption('#rsel', opts[opts.length - 1]);
    await until(scr, () => /切れずに折り返して/.test(document.querySelector('#app').textContent));
    await scr.screenshot({ path: path.join(SHOTS, 'local-8b-ruler-archive.png') });
    await scr.evaluate(() => { Host.S.rview = 'hints'; Host.changed(); });
    assert.strictEqual(await scr.evaluate(() => Object.keys(Host.S.hist.dx).length), 0);
    const hg = await scr.$$eval('#hsel option', o => o.map(x => x.value).filter(Boolean));
    assert.ok(hg.length >= 1, 'ヒント集の過去の記録が選べる');
    await scr.selectOption('#hsel', hg[0]);
    await until(scr, () => /のこるヒント/.test(document.querySelector('#app').textContent) && document.querySelectorAll('.hvc').length === 6);
    assert.deepStrictEqual(await scr.$$eval('.hvn', b => b.map(x => +x.textContent)), [0, 0, 1, 0, 1, 0]);
    await scr.screenshot({ path: path.join(SHOTS, 'local-8c-hints-archive.png') });
    await scr.click('[data-a=hdel]'); await scr.click('[data-a=hdel]');
    await until(scr, () => !Host.S.hsel && !document.querySelector('[data-a=hdel]'));
  });
  assert.deepStrictEqual(scr.errors, []);
  await ctx.close();
}

async function embedFlow(browser, base) {
  console.log('[GAS から配信（学校のドメイン内だけに公開）] google.script.run');
  const gas = createGas({ pin: PIN });
  const origin = new URL(base).origin + '/';
  const mk = async (vp, params) => {
    const ctx = await browser.newContext({ viewport: vp, locale: 'ja-JP' });
    const page = await ctx.newPage(); page.errors = []; page.on('pageerror', e => page.errors.push(e.message));
    const reqs = []; page.on('request', r => reqs.push(r.url())); page.reqs = reqs;
    await page.exposeFunction('__gasApi', json => { gas.advance(0.05); return gas.api(json); });
    await page.addInitScript(({ origin, params }) => {
      window.KOTOBA_EMBEDDED = true; window.KOTOBA_BASE = origin; window.KOTOBA_SELF = 'https://script.google.com/a/macros/school.example/s/DEPLOY/exec'; window.KOTOBA_PARAMS = params;
      const mk = (ok, ng) => ({ withSuccessHandler: f => mk(f, ng), withFailureHandler: f => mk(ok, f), api: json => { window.__gasApi(json).then(r => ok && ok(r), e => ng && ng(e)); } });
      window.google = { script: { run: mk(null, null) } };
    }, { origin, params });
    return page;
  };
  const scr = await mk({ width: 1366, height: 768 }, { room: '', view: 'screen', lang: '' });
  await step('配信ページ：スクリーンは google.script.run でつながり、参加 URL は GAS の URL', async () => {
    await scr.goto(base.split('#')[0]);
    await scr.waitForSelector('#fRoom');
    await scr.fill('#fRoom', '3B'); await scr.press('#fRoom', 'Tab');
    await scr.fill('#fPin', PIN); await scr.press('#fPin', 'Tab');
    await until(scr, () => document.querySelector('#conn').classList.contains('ok'));
    assert.match(await text(scr, '#joinurl'), /^https:\/\/script\.google\.com\/a\/macros\/school\.example\/s\/DEPLOY\/exec\?view=play&room=3B$/);
    assert.ok(!scr.reqs.some(u => u.includes('script.google.com')), 'fetch で GAS を呼ばない');
  });
  const stu = await mk({ width: 360, height: 740 }, { room: '3B', view: 'play', lang: 'fr' });
  await step('配信ページ：生徒は view=play・room で開き、フランス語で参加できる。絵は教材の置き場所から', async () => {
    await stu.goto(base.split('#')[0]);
    await until(stu, () => /Choisis ton équipe/.test(document.querySelector('#app').textContent));
    await stu.click('[data-p=unit][data-v="0"]'); await stu.click('[data-p=seat][data-v="2"]'); await stu.click('[data-p=dojoin]');
    await until(scr, () => /参加 1人/.test(document.querySelector('#pcount').textContent));
    await closeSet(scr);
    await scr.click('[data-go=dixit]');
    await until(stu, () => !!document.querySelector('[data-p=pick]'));
    const src = await stu.$eval('.choose img', e => e.src);
    assert.ok(src.startsWith(origin + 'assets/cards/'));
    assert.ok(await stu.$eval('.choose img', e => e.complete && e.naturalWidth > 0));
    await stu.screenshot({ path: path.join(SHOTS, 'embed-student-fr.png') });
  });
  assert.deepStrictEqual([...scr.errors, ...stu.errors], []);
  await scr.context().close(); await stu.context().close();
}

async function groupFlow(browser, base) {
  console.log('[班の中で個人戦] スクリーン（班の端末）1台＋生徒2台');
  const gas = createGas({ pin: PIN });
  const { page: scr } = await newPage(browser, { width: 1024, height: 700 }, 'group', gas);
  await step('個人戦：番号で参加、① は全員が同時に出せて全員に同じ点', async () => {
    await scr.goto(base + '?gas=' + encodeURIComponent(GAS_URL) + '#/screen/setup');
    await scr.fill('#fRoom', '2A-1'); await scr.press('#fRoom', 'Tab');
    await scr.fill('#fPin', PIN); await scr.press('#fPin', 'Tab');
    await scr.click('[data-a=mode][data-v=group]');
    await scr.selectOption('#fN', '3');
    await until(scr, () => document.querySelector('#conn').classList.contains('ok'));
    const url = await text(scr, '#joinurl');
    const ps = [];
    for (let i = 0; i < 2; i++) {
      const { page } = await newPage(browser, { width: 360, height: 740 }, 'g' + i, gas);
      await page.goto(url); await until(page, () => /番号を選ぶ/.test(document.querySelector('#app').textContent));
      assert.strictEqual(await page.$$eval('[data-p=seat]', e => e.length), 0, '席は選ばない');
      await page.click(`[data-p=unit][data-v="${i}"]`); await page.click('[data-p=dojoin]'); await page.waitForSelector('.me');
      ps.push(page);
    }
    await closeSet(scr);
    await scr.click('[data-go=ito]');
    await scr.click('[data-a=irv][data-v="-1"]');
    const vals = [];
    for (const p of ps) { await until(p, () => !!document.querySelector('[data-p=play]')); await p.click('[data-p=shownum]'); vals.push(Number(await text(p, '#pnum'))); }
    /* 小さい順に出す */
    const order = vals[0] < vals[1] ? [0, 1] : [1, 0];
    for (const i of order) { await ps[i].click('[data-p=play]'); await until(ps[i], () => /出しました/.test(document.querySelector('#app').textContent)); }
    await until(scr, () => document.querySelectorAll('#seq .card').length === 2);
    await scr.click('[data-a=iok]');
    await until(scr, () => /全員 ＋15点/.test(document.querySelector('#app').textContent));
    assert.deepStrictEqual(await scr.evaluate(() => [0, 1, 2].map(i => Host.score(i))), [15, 15, 15]);
    await scr.click('#tabs a[href="#/screen/dixit"]');
    await until(ps[0], () => /全員が語り手/.test(document.querySelector('#app').textContent) && document.querySelectorAll('[data-p=pick]').length === 6);
    await ps[0].screenshot({ path: path.join(SHOTS, 'group-teller.png') });
    for (const p of ps) { assert.deepStrictEqual(p.errors, []); await p.context().close(); }
  });
  assert.deepStrictEqual(scr.errors, []);
  await scr.context().close();
}

async function freeFlow(browser, base) {
  console.log('[あそびモード] 生徒のスマホ（390×844）が親機＋友だち2台');
  const gas = createGas({ pin: PIN });
  const { page: host } = await newPage(browser, { width: 390, height: 844 }, 'free', gas);
  await step('あそびモード：授業で参加した端末から、暗証番号なしで親機になり、友だちが番号で参加して①を遊べる', async () => {
    /* 授業で QR から参加したことがある端末（GAS の URL を覚えている） */
    await host.goto(base + '?gas=' + encodeURIComponent(GAS_URL) + '&room=2A#/play');
    await until(host, () => /休み時間/.test(document.querySelector('#app').textContent));
    await host.click('.freego a');
    await until(host, () => Host.S && /^P-[A-Z0-9]{4}$/.test(Host.S.room) && document.querySelector('#conn').classList.contains('ok'));
    assert.strictEqual(await host.evaluate(() => [Host.S.mode, Host.S.n, Host.S.pin].join()), 'group,4,');
    assert.strictEqual(await host.evaluate(() => localStorage.getItem('kotoba.host.v1')), null, '授業の記録とは別に置く');
    await host.shot('1-lobby');
    const url = await text(host, '#joinurl');
    assert.match(url, /room=P-/);
    const ps = [];
    for (let i = 0; i < 2; i++) {
      const { page } = await newPage(browser, { width: 360, height: 740 }, 'f' + i, gas);
      await page.goto(url); await until(page, () => /番号を選ぶ/.test(document.querySelector('#app').textContent));
      await page.click(`[data-p=unit][data-v="${i}"]`); await page.click('[data-p=dojoin]'); await page.waitForSelector('.me');
      ps.push(page);
    }
    await until(host, () => /参加 2人/.test(document.querySelector('#pcount').textContent));
    await host.click('#next');
    await until(host, () => Host.S.phase === 'ito-think'); await noSplash(host);
    await host.shot('2-ito');
    await host.click('#next');
    const vals = [];
    for (const p of ps) { await until(p, () => !!document.querySelector('[data-p=play]')); await p.click('[data-p=shownum]'); vals.push(Number(await text(p, '#pnum'))); }
    const order = vals[0] < vals[1] ? [0, 1] : [1, 0];
    for (const i of order) await ps[i].click('[data-p=play]');
    await until(host, () => document.querySelectorAll('#seq .card').length === 2);
    await noSplash(host);
    await host.shot('3-reveal');
    /* ほかの端末は、同じルームの親機になれない */
    const r = gas.post({ action: 'host', room: await host.evaluate(() => Host.S.room), pin: 'intruderKEY1', op: 'sync' });
    assert.strictEqual(r.error, 'owned');
    for (const p of ps) { assert.deepStrictEqual(p.errors, []); await p.context().close(); }
  });
  await step('あそびモード：ホームの「休み時間にあそぶ」から入れる。授業のスクリーンにもどると授業の設定のまま', async () => {
    await host.goto(base + '#/');
    await host.click('#goFree');
    await until(host, () => Host.free && Host.S && /^P-/.test(Host.S.room));
    await host.goto(base + '#/screen/setup');
    await until(host, () => !Host.free && Host.S && !/^P-/.test(Host.S.room));
  });
  assert.deepStrictEqual(host.errors, []);
  await host.context().close();
}

(async () => {
  const srv = await serve();
  const base = `http://127.0.0.1:${srv.address().port}/index.html`;
  const browser = await chromium.launch();
  try {
    const only = process.env.ONLY || '';
    if (!only || only === 'sync') await syncedFlow(browser, base);
    if (!only || only === 'local') await localFlow(browser, base);
    if (!only || only === 'embed') await embedFlow(browser, base);
    if (!only || only === 'group') await groupFlow(browser, base);
    if (!only || only === 'free') await freeFlow(browser, base);
    console.log(`e2e.js: ${count} 件 ok（スクリーンショット：tests/screenshots/）`);
  } finally { await browser.close(); srv.close(); }
})().catch(e => { console.error(e); process.exit(1); });
