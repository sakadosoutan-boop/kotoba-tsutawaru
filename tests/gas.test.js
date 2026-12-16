// gas/Code.gs の API テスト（node tests/gas.test.js）
'use strict';
const assert = require('assert');
const { createGas } = require('./gas-mock');

let n = 0;
const t = (name, fn) => { fn(); n++; console.log('  ok', name); };
const PIN = '2468';
const pub = (extra = {}) => Object.assign({ mode: 'class', units: [{ name: '1班' }, { name: '2班' }, { name: '3班' }], phase: 'lobby', game: {} }, extra);

const g = createGas({ pin: PIN });
const A = 'studentAAAA1', B = 'studentBBBB2', C = 'studentCCCC3';

t('ping', () => { const r = g.get({ action: 'ping' }); assert.ok(r.ok); assert.ok(r.version); });
t('不明な action・ルーム名の誤りは失敗', () => {
  assert.strictEqual(g.get({ action: 'zzz' }).error, 'unknown');
  assert.strictEqual(g.get({ action: 'state', room: 'あ' }).error, 'room');
  assert.strictEqual(g.post('{bad').error, 'badjson');
});
t('スクリーンがまだないルームは pub が null、参加はできない', () => {
  const r = g.get({ action: 'state', room: '2a', client: A });
  assert.ok(r.ok); assert.strictEqual(r.pub, null);
  assert.strictEqual(g.post({ action: 'join', room: '2a', client: A, unit: 0, seat: 1 }).error, 'noroom');
});
t('暗証番号がちがうと失敗し、10回で一時ロック', () => {
  const g2 = createGas({ pin: PIN });
  for (let i = 0; i < 10; i++) assert.strictEqual(g2.post({ action: 'host', room: 'X', pin: '0000' }).error, 'pin');
  assert.strictEqual(g2.post({ action: 'host', room: 'X', pin: PIN }).error, 'locked');
  g2.advance(601);
  assert.ok(g2.post({ action: 'host', room: 'X', pin: PIN }).ok);
});
t('暗証番号が未設定なら nopin', () => { const g3 = createGas({ pin: null }); assert.strictEqual(g3.post({ action: 'host', room: 'X', pin: '' }).error, 'nopin'); });
t('スクリーンが pub を送ると、ver が増え、シートに控えが残る', () => {
  const r = g.post({ action: 'host', room: '2A', pin: PIN, pub: JSON.stringify(pub()) });
  assert.ok(r.ok); assert.strictEqual(r.ver, 1);
  const s = g.get({ action: 'state', room: '2a', client: A });
  assert.strictEqual(s.pub.units.length, 3); assert.strictEqual(s.ver, 1);
  assert.strictEqual(g.sheets.get('rooms').data.length, 2);
  const s2 = g.get({ action: 'state', room: '2A', client: A, v: '1' });
  assert.ok(s2.same); assert.strictEqual(s2.pub, undefined);
});
t('参加：班と席。同じ席は taken で知らせる。範囲外は失敗', () => {
  const a = g.post({ action: 'join', room: '2A', client: A, unit: 0, seat: 1 });
  assert.ok(a.ok); assert.strictEqual(a.taken, false); assert.deepStrictEqual([a.me.u, a.me.s], [0, 1]);
  const b = g.post({ action: 'join', room: '2A', client: B, unit: 0, seat: 1 });
  assert.ok(b.taken);
  assert.ok(g.post({ action: 'join', room: '2A', client: B, unit: 1, seat: 1 }).ok);
  assert.strictEqual(g.post({ action: 'join', room: '2A', client: C, unit: 3, seat: 1 }).error, 'value');
  assert.strictEqual(g.post({ action: 'join', room: '2A', client: 'x', unit: 0, seat: 1 }).error, 'client');
  assert.ok(g.post({ action: 'join', room: '2A', client: C, unit: 2, seat: 2 }).ok);
});
t('スクリーンは生徒の操作を受け取る。変わっていなければ subs を返さない', () => {
  const r = g.post({ action: 'host', room: '2A', pin: PIN });
  assert.strictEqual(Object.keys(r.subs).length, 3);
  const r2 = g.post({ action: 'host', room: '2A', pin: PIN, since: String(r.sver) });
  assert.strictEqual(r2.subs, undefined);
});
t('場面がちがう操作は phase で断る', () => {
  assert.strictEqual(g.post({ action: 'act', room: '2A', client: A, kind: 'guess', value: 2 }).error, 'phase');
  assert.strictEqual(g.post({ action: 'act', room: '2A', client: A, kind: 'play' }).error, 'phase');
  assert.strictEqual(g.post({ action: 'act', room: '2A', client: 'studentZZZZ9', kind: 'guess', value: 2 }).error, 'join');
});
t('ディクシット：語り手だけが選べ、選んだ絵は生徒の state に出ない', () => {
  g.post({ action: 'host', room: '2A', pin: PIN, pub: JSON.stringify(pub({ phase: 'dx-tell', game: { st: 0, cards: ['a', 'b', 'c', 'd', 'e', 'f'] } })) });
  assert.strictEqual(g.post({ action: 'act', room: '2A', client: B, kind: 'pick', value: 3 }).error, 'notteller');
  const r = g.post({ action: 'act', room: '2A', client: A, kind: 'pick', value: 4 });
  assert.ok(r.ok); assert.strictEqual(r.me.p, 4);
  assert.ok(g.post({ action: 'act', room: '2A', client: A, kind: 'hint', value: 'ひとりで待つ' }).ok);
  const s = g.get({ action: 'state', room: '2A', client: B });
  assert.ok(!JSON.stringify(s).includes('"p":4'));
  assert.strictEqual(g.post({ action: 'act', room: '2A', client: A, kind: 'pick', value: 6 }).error, 'value');
});
t('ディクシット：答えは guess の場面だけ。語り手は答えられない。取り消しもできる', () => {
  g.post({ action: 'host', room: '2A', pin: PIN, pub: JSON.stringify(pub({ phase: 'dx-guess', game: { st: 0 } })) });
  assert.strictEqual(g.post({ action: 'act', room: '2A', client: A, kind: 'guess', value: 1 }).error, 'teller');
  assert.strictEqual(g.post({ action: 'act', room: '2A', client: B, kind: 'guess', value: 2 }).me.g, 2);
  assert.strictEqual(g.post({ action: 'act', room: '2A', client: C, kind: 'guess', value: 4 }).me.g, 4);
  assert.strictEqual(g.post({ action: 'act', room: '2A', client: C, kind: 'guess', value: '' }).me.g, null);
  const h = g.post({ action: 'host', room: '2A', pin: PIN });
  assert.strictEqual(h.teams[0].p, 4); assert.strictEqual(h.teams[1].g, 2); assert.strictEqual(h.teams[0].h, 'ひとりで待つ');
  assert.strictEqual(h.teams[2], undefined, '取り消した答えは残らない');
  assert.strictEqual(h.version, '2.1.0');
});
t('班で1つ：同じ班の別の端末にも、班の答え・語り手の絵・ヒントが見える（ほかの班には見えない）', () => {
  const D = 'studentDDDD4';
  assert.ok(g.post({ action: 'join', room: '2A', client: D, unit: 1, seat: 2 }).ok);
  assert.strictEqual(g.get({ action: 'state', room: '2A', client: D, u: 1 }).me.g, 2, 'B の答えが D にも');
  assert.strictEqual(g.get({ action: 'state', room: '2A', client: D }).me.g, 2, '班の番号を送らなくても読める');
  assert.strictEqual(g.post({ action: 'act', room: '2A', client: D, kind: 'guess', value: 5 }).me.g, 5);
  assert.strictEqual(g.get({ action: 'state', room: '2A', client: B, u: 1 }).me.g, 5, '班の中で最後に送られたものが班の答え');
  assert.strictEqual(g.get({ action: 'state', room: '2A', client: B, u: 0 }).me.p, null, 'ほかの班の番号を送っても、語り手の絵は返さない');
  g.post({ action: 'host', room: '2A', pin: PIN, op: 'reset' });
  ['A', 'B', 'C'].forEach((k, i) => g.post({ action: 'join', room: '2A', client: [A, B, C][i], unit: i, seat: 1 }));
});
t('② の準備（dx-prep）：全部の班が絵とヒントを決められる。答えはまだ受け付けない', () => {
  g.post({ action: 'host', room: '2A', pin: PIN, pub: JSON.stringify(pub({ phase: 'dx-prep', game: { st: 0 } })) });
  assert.ok(g.post({ action: 'act', room: '2A', client: B, kind: 'pick', value: 1 }).ok);
  g.advance(3);
  assert.ok(g.post({ action: 'act', room: '2A', client: C, kind: 'hint', value: 'しずかな朝' }).ok);
  assert.strictEqual(g.post({ action: 'act', room: '2A', client: B, kind: 'guess', value: 1 }).error, 'phase');
  const h = g.post({ action: 'host', room: '2A', pin: PIN });
  assert.strictEqual(h.teams[1].p, 1); assert.strictEqual(h.teams[2].h, 'しずかな朝');
  /* ラウンドに入ると、語り手の班だけが直せる */
  g.post({ action: 'host', room: '2A', pin: PIN, pub: JSON.stringify(pub({ phase: 'dx-guess', game: { st: 1 } })) });
  assert.strictEqual(g.post({ action: 'act', room: '2A', client: C, kind: 'pick', value: 2 }).error, 'notteller');
  assert.ok(g.post({ action: 'act', room: '2A', client: B, kind: 'pick', value: 3 }).ok);
  /* 答えだけ消すと、準備した絵・ヒントは残る */
  const c = g.post({ action: 'host', room: '2A', pin: PIN, op: 'clear', fields: 'g' });
  assert.strictEqual(c.teams[1].p, 3); assert.strictEqual(c.teams[2].h, 'しずかな朝');
  g.post({ action: 'host', room: '2A', pin: PIN, op: 'clear', fields: 'p,h' });
});
t('生徒の操作はロックを取らない（混み合っても送れる）', () => {
  g.post({ action: 'host', room: '2A', pin: PIN, pub: JSON.stringify(pub({ phase: 'dx-guess', game: { st: 0 } })) });
  g.lockBusy.on = true;
  try {
    assert.ok(g.post({ action: 'act', room: '2A', client: B, kind: 'guess', value: 2 }).ok);
    assert.ok(g.get({ action: 'state', room: '2A', client: B }).ok);
    assert.ok(g.post({ action: 'host', room: '2A', pin: PIN }).ok, 'スクリーンの読み書き（sync）もロックなし');
  } finally { g.lockBusy.on = false; }
});
t('ことば：30字・NG語・個人情報・連投を断る', () => {
  g.post({ action: 'host', room: '2A', pin: PIN, pub: JSON.stringify(pub({ phase: 'ito-think', game: {} })) });
  assert.strictEqual(g.post({ action: 'act', room: '2A', client: B, kind: 'word', value: 'あ'.repeat(31) }).error, 'long');
  assert.strictEqual(g.post({ action: 'act', room: '2A', client: B, kind: 'word', value: 'バカ' }).error, 'ng');
  assert.strictEqual(g.post({ action: 'act', room: '2A', client: B, kind: 'word', value: '090-1234-5678' }).error, 'private');
  assert.ok(g.post({ action: 'act', room: '2A', client: B, kind: 'word', value: '焼肉の食べ放題' }).ok);
  assert.strictEqual(g.post({ action: 'act', room: '2A', client: B, kind: 'word', value: 'もう一度' }).error, 'rate');
  g.advance(3);
  assert.ok(g.post({ action: 'act', room: '2A', client: B, kind: 'word', value: '' }).ok);
});
t('ito：開示中の班だけが数字を出せる。出した時刻の順に並ぶ。取り消せる', () => {
  g.post({ action: 'host', room: '2A', pin: PIN, pub: JSON.stringify(pub({ phase: 'ito-reveal', game: { rv: 1 } })) });
  assert.strictEqual(g.post({ action: 'act', room: '2A', client: A, kind: 'play' }).error, 'notyou');
  const r = g.post({ action: 'act', room: '2A', client: B, kind: 'play' });
  assert.ok(r.me.pl > 0);
  g.advance(5);
  assert.strictEqual(g.post({ action: 'act', room: '2A', client: B, kind: 'play' }).me.pl, r.me.pl, '二度押しても最初の時刻のまま');
  assert.strictEqual(g.post({ action: 'act', room: '2A', client: B, kind: 'unplay' }).me.pl, null);
  g.post({ action: 'host', room: '2A', pin: PIN, pub: JSON.stringify(pub({ phase: 'ito-reveal', game: { rv: -1 } })) });
  assert.ok(g.post({ action: 'act', room: '2A', client: A, kind: 'play' }).ok, 'rv=-1 は全員（個人戦）');
});
t('clear は答えだけ消して参加は残す（fields で項目を選べる）／reset は参加も消す', () => {
  g.post({ action: 'act', room: '2A', client: A, kind: 'word', value: 'のこす' });
  let h = g.post({ action: 'host', room: '2A', pin: PIN, op: 'clear', fields: 'pl' });
  assert.strictEqual(h.subs[A].pl, undefined); assert.strictEqual(h.subs[A].w, 'のこす');
  h = g.post({ action: 'host', room: '2A', pin: PIN, op: 'clear' });
  assert.strictEqual(Object.keys(h.subs).length, 3); assert.strictEqual(h.subs[B].g, undefined); assert.strictEqual(h.subs[B].u, 1);
  h = g.post({ action: 'host', room: '2A', pin: PIN, op: 'reset' });
  assert.deepStrictEqual(h.subs, {});
});
t('シートの控えは、変わったときに20秒に1回まで', () => {
  const sh = g.sheets.get('rooms'), before = sh.data[1][3];
  g.advance(21);
  g.post({ action: 'host', room: '2A', pin: PIN, pub: JSON.stringify(pub({ note: 'x1' })) });
  const t1 = sh.data[1][3];
  assert.notStrictEqual(String(t1), String(before));
  g.advance(5);
  g.post({ action: 'host', room: '2A', pin: PIN, pub: JSON.stringify(pub({ note: 'x2' })) });
  assert.strictEqual(String(sh.data[1][3]), String(t1), '20秒たつまでは書かない');
  assert.match(String(sh.data[1][1]), /x1/);
  g.advance(16);
  g.post({ action: 'host', room: '2A', pin: PIN });
  assert.match(String(sh.data[1][1]), /x2/, '20秒たったら、次の読み書きで控えを書く');
});
t('キャッシュが消えても、シートの控えから戻る', () => {
  g.post({ action: 'join', room: '2A', client: A, unit: 2, seat: 3 });
  g.post({ action: 'host', room: '2A', pin: PIN, pub: JSON.stringify(pub({ phase: 'lobby', game: {}, note: 'keep' })) });
  g.advance(21); g.post({ action: 'host', room: '2A', pin: PIN });
  g.cacheStore.clear();
  const s = g.get({ action: 'state', room: '2A', client: A });
  assert.strictEqual(s.pub.note, 'keep'); assert.strictEqual(s.me.u, 2);
});
t('ロックが取れないときは busy', () => {
  g.lockBusy.on = true;
  assert.strictEqual(g.post({ action: 'join', room: '2A', client: A, unit: 0, seat: 1 }).error, 'busy');
  g.lockBusy.on = false;
});
t('pub が大きすぎる・壊れているときは断る', () => {
  assert.strictEqual(g.post({ action: 'host', room: '2A', pin: PIN, pub: 'x'.repeat(70000) }).error, 'large');
  assert.strictEqual(g.post({ action: 'host', room: '2A', pin: PIN, pub: '{oops' }).error, 'badpub');
});
t('別のルームとは混ざらない', () => {
  g.post({ action: 'host', room: '2B', pin: PIN, pub: JSON.stringify(pub({ note: 'B' })) });
  assert.strictEqual(g.get({ action: 'state', room: '2B' }).pub.note, 'B');
  assert.strictEqual(g.get({ action: 'state', room: '2A' }).pub.note, 'keep');
});
t('google.script.run の入口 api() も同じ結果', () => {
  const r = JSON.parse(g.api(JSON.stringify({ action: 'state', room: '2A', client: A })));
  assert.ok(r.ok); assert.strictEqual(r.pub.note, 'keep');
  assert.strictEqual(JSON.parse(g.api('{bad')).error, 'badjson');
});
t('画面の配信：読み込み役のページ／貼り付けた Index を使う', () => {
  const p = g.page({ room: '2a', view: 'play' });
  assert.match(p.html, /KOTOBA_EMBEDDED=true/); assert.match(p.html, /"room":"2a"/); assert.match(p.html, /kotoba-tsutawaru/);
  g.files.Index = '<!doctype html><html><head><title>x</title></head><body>' + 'y'.repeat(2000) + '</body></html>';
  const p2 = g.page({});
  assert.match(p2.html, /<head><script>window.KOTOBA_EMBEDDED=true/);
});
t('あそびモード（P-xxxx）：暗証番号なしで親機になれる。最初の親機だけ・12台まで・シートに書かない', () => {
  const rows = g.sheets.get('rooms').data.length, H = 'hostKEY12345', X = 'otherKEY9999';
  const fp = pub({ mode: 'group', units: [{ name: '1' }, { name: '2' }, { name: '3' }, { name: '4' }] });
  assert.ok(g.post({ action: 'host', room: 'P-K7QM', pin: H, pub: JSON.stringify(fp) }).ok);
  assert.strictEqual(g.post({ action: 'host', room: 'P-K7QM', pin: X, op: 'sync' }).error, 'owned');
  assert.strictEqual(g.post({ action: 'host', room: 'P-K7QM', pin: '' }).error, 'pin');
  assert.strictEqual(g.post({ action: 'host', room: 'Q-K7QM', pin: H }).error, 'pin', 'P- 以外のルームは暗証番号が要る');
  for (let i = 0; i < 12; i++) assert.ok(g.post({ action: 'join', room: 'P-K7QM', client: 'freeClient' + String(i).padStart(4, '0'), unit: i % 4, seat: 1 + i }).ok);
  assert.strictEqual(g.post({ action: 'join', room: 'P-K7QM', client: 'freeClient9999', unit: 0, seat: 12 }).error, 'full');
  assert.ok(g.post({ action: 'host', room: 'P-K7QM', pin: H, op: 'clear' }).ok);
  assert.strictEqual(g.sheets.get('rooms').data.length, rows, 'シートに行が増えない');
  g.props.ALLOW_FREE = '0';
  assert.strictEqual(g.post({ action: 'host', room: 'P-K7QM', pin: H }).error, 'pin', 'ALLOW_FREE=0 なら使えない');
  delete g.props.ALLOW_FREE;
});
console.log(`gas.test.js: ${n} 件 ok`);
