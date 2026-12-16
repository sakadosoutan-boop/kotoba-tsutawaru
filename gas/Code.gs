/**
 * ことばは、どこまで伝わる？ ― 全員の端末をつなぐ Google Apps Script（ウェブアプリ）
 *
 * 使い方（くわしくは README の「教員のセットアップ手順」）
 *  1. 新しいスプレッドシートを作り、［拡張機能］→［Apps Script］を開く
 *  2. このファイルの中身を Code.gs に貼り付けて保存
 *  3. 関数 setup を一度実行（権限を許可）→ シート rooms が作られる
 *  4. ［プロジェクトの設定］→［スクリプト プロパティ］に TEACHER_PIN（先生の暗証番号）を追加
 *  5. ［デプロイ］→［新しいデプロイ］→ 種類「ウェブアプリ」
 *     実行ユーザー：自分 ／ アクセスできるユーザー：全員（または組織内の全員）
 *  6. 表示された URL（…/exec）を、スクリーン画面の「つなぐ」に貼る
 *
 * しくみ
 *  - スクリーン（先生の PC・プロジェクター）が、ゲームの進み具合を「みんなに見せる状態（pub）」として送る。
 *  - 生徒の端末は pub を数秒おきに読み、自分の操作（参加・答え・語り手の選択・ことば）を送る。
 *  - スクリーンは生徒の操作（subs）を数秒おきに受け取り、得点を計算して pub を更新する。
 *  - 語り手が選んだ絵（pick）は、スクリーン（暗証番号つき）にしか返さない。
 *  - 速さのため、読み書きは CacheService（6時間）で行う。シートの控えは20秒に1回まとめて書く。
 *  - 生徒の操作（答え・ことば）はロックを取らない：端末ごと・班ごと・項目ごとに別のキーに書くので、
 *    40人が同時に送っても順番待ちにならない。ロックを取るのは「参加」と「消す」だけ。
 *  - 班の答え・語り手の絵・ヒントは「班で1つ」（班の中で最後に送られたもの）。班のメンバー全員の端末に同じものが見える。
 *
 * 個人情報は集めない：生徒の名前・メールは保存しない。client は端末ごとのランダムな英数字。
 *
 * 公開範囲が「学校のドメイン内の全員」しか選べない場合：このウェブアプリの URL そのものを配る。
 *   画面もここから配信し（doGet）、通信は google.script.run → api() で行う。
 *   画面の本体は、開いた人のブラウザが APP_URL（スクリプト プロパティで変更可）から読み込む。
 *   学校のネットワークで APP_URL が開けないときは、index.html を HTML ファイル「Index」として貼り付ける。
 */
var APP_URL = 'https://sakadosoutan-boop.github.io/kotoba-tsutawaru/';
var VERSION = '2.1.0';
var CFG = {
  CACHE_SEC: 21600,        // CacheService の上限（6時間）
  MAX_PUB: 60000,          // pub の最大バイト数
  MAX_CLIENTS: 120,        // 1ルームに参加できる端末の数
  FREE_CLIENTS: 12,        // あそびモード（P- で始まるルーム）に参加できる端末の数
  MAX_LEN: 30,             // ことば・ヒントの最大文字数
  TEXT_INTERVAL_SEC: 2,    // ことば・ヒントの連投間隔
  PIN_FAIL_LIMIT: 10,
  PIN_LOCK_SEC: 600,
  MIRROR_SEC: 20,          // シートに控えを書く間隔
};
var SUB_FIELDS = ['w', 'pl'];        // 端末ごと：ito のことば・出した時刻
var TEAM_FIELDS = ['g', 'p', 'h'];   // 班ごと：ディクシットの答え・語り手の絵・ヒント
var HEADERS = { rooms: ['room', 'pub', 'subs', 'updated'] };
var NG = ['しね', '死ね', 'ころす', '殺す', 'ころせ', '殺せ', 'きもい', 'きしょい', 'うざい', 'うぜ', 'ばか(?!り|す)', '馬鹿', 'あほ(?!う)', '阿呆', 'ぶす(?!い)', 'くず(?!れ|す|も)', 'きえろ', '消えろ', '死んで', 'ちんこ', 'まんこ', 'うんこ', 'ちんちん', 'おっぱい', 'せっくす', 'sex', 'fuck', 'shit', 'merde', 'putain', 'connard', 'でぶ', 'はげ(?!し|む|ま)'];

/* ---------------- 入口 ---------------- */
function doGet(e) {
  var p = (e && e.parameter) || {};
  if (p.action) return out_(handle_(p));
  return page_(p);
}
/* google.script.run から呼ぶ入口。引数も返り値も JSON の文字列 */
function api(json) {
  var p;
  try { p = JSON.parse(String(json || '{}')); } catch (err) { return JSON.stringify({ ok: false, error: 'badjson' }); }
  return JSON.stringify(handle_(p));
}
function doPost(e) {
  var p = {};
  try { p = JSON.parse((e && e.postData && e.postData.contents) || '{}'); } catch (err) { return out_({ ok: false, error: 'badjson' }); }
  return out_(handle_(p));
}
function setup() { sheet_('rooms'); }

/* ---------------- 画面を配信する（学校のドメイン内だけに公開する場合） ---------------- */
function appBase_() {
  var b = PropertiesService.getScriptProperties().getProperty('APP_URL') || APP_URL;
  return /\/$/.test(b) ? b : b + '/';
}
function ownIndex_() {
  try { var own = HtmlService.createHtmlOutputFromFile('Index').getContent(); if (own && own.length > 1000) return own; } catch (err) { /* なければ null */ }
  return null;
}
function jsStr_(v) { return JSON.stringify(v).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029'); }
function page_(p) {
  var self = ''; try { self = ScriptApp.getService().getUrl(); } catch (err) { /* 取れなくても動く */ }
  var base = appBase_();
  var params = { room: String(p.room || ''), view: String(p.view || ''), lang: String(p.lang || '') };
  var boot = '<script>window.KOTOBA_EMBEDDED=true;window.KOTOBA_BASE=' + jsStr_(base) + ';window.KOTOBA_SELF=' + jsStr_(self) + ';window.KOTOBA_PARAMS=' + jsStr_(params) + ';window.KOTOBA_VERSION=' + jsStr_(VERSION) + ';</script>';
  var own = ownIndex_(), html;
  if (own) {
    html = /<head[^>]*>/i.test(own) ? own.replace(/<head[^>]*>/i, function (m) { return m + boot; }) : boot + own;
  } else {
    html = '<!doctype html><html lang="ja"><head><meta charset="utf-8">' + boot +
      '<style>body{margin:0;background:#fbf6ee;color:#1b1d2a;font:16px/1.8 sans-serif}#ld{padding:28vh 24px 0;text-align:center}#ld small{display:block;color:#777;font-size:13px;margin-top:12px}</style></head>' +
      '<body><div id="ld">読み込み中… / Loading… / Chargement…</div><script>(function(){' +
      'var B=window.KOTOBA_BASE,ld=document.getElementById("ld");' +
      'function bad(m){ld.innerHTML="画面を読み込めませんでした。<small>"+m+"<br>置き場所（"+B.replace(/</g,"&lt;")+"）が、この端末・この学校のネットワークで開けるか確かめてください。<br>開けないときは、先生が index.html を Apps Script に HTML ファイル「Index」として貼り付けると動きます。</small>";}' +
      'fetch(B+"index.html",{cache:"no-cache"}).then(function(r){if(!r.ok)throw new Error("HTTP "+r.status);return r.text();}).then(function(h){' +
      'if(h.indexOf("<html")<0)throw new Error("別のページが返りました");' +
      'var s=document.head.querySelector("script").outerHTML;' +
      'h=/<head[^>]*>/i.test(h)?h.replace(/<head[^>]*>/i,function(m){return m+s;}):s+h;' +
      'document.open();document.write(h);document.close();' +
      '}).catch(function(e){bad(String(e&&e.message||e).replace(/</g,"&lt;"));});' +
      '})();</script></body></html>';
  }
  return HtmlService.createHtmlOutput(html).setTitle('ことばは、どこまで伝わる？')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1, viewport-fit=cover')
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL);
}
function out_(o) { return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON); }

function handle_(p) {
  try {
    switch (String(p.action || '')) {
      case 'ping': return { ok: true, version: VERSION, time: Date.now() };
      case 'state': return state_(p);
      case 'join': return join_(p);
      case 'act': return act_(p);
      case 'host': return host_(p);
      default: return { ok: false, error: 'unknown' };
    }
  } catch (err) {
    if (err && err.userError) return { ok: false, error: err.userError };
    console.error(err);
    return { ok: false, error: 'server' };
  }
}
function fail_(code) { var e = new Error(code); e.userError = code; throw e; }

/* ---------------- 入力の確認 ---------------- */
function room_(p) {
  var c = String(p.room || '').trim().toUpperCase();
  if (!/^[A-Z0-9_-]{1,16}$/.test(c)) fail_('room');
  return c;
}
/* あそびモード：生徒が休み時間に、自分の端末を親機にして遊ぶルーム（P-xxxx）。暗証番号は要らない。
   最初に親機になった端末（pin に乱数の端末の識別子を送る）だけが、そのルームの親機になれる。
   スクリプト プロパティ ALLOW_FREE を 0 にすると使えない。シートには書かない */
function isFree_(room) {
  return /^P-[A-Z0-9]{4,8}$/.test(room) && String(PropertiesService.getScriptProperties().getProperty('ALLOW_FREE') || '1') !== '0';
}
function client_(p) {
  var c = String(p.client || '');
  if (!/^[A-Za-z0-9]{8,40}$/.test(c)) fail_('client');
  return c;
}
function int_(v, lo, hi) {
  var n = Number(v);
  if (!isFinite(n) || Math.floor(n) !== n || n < lo || n > hi) fail_('value');
  return n;
}
function normText_(s) {
  return String(s).toLowerCase().replace(/[\s　・、。．，,.!！?？ー〜~_\-]/g, '')
    .replace(/[ァ-ヶ]/g, function (ch) { return String.fromCharCode(ch.charCodeAt(0) - 0x60); })
    .replace(/[Ａ-Ｚａ-ｚ０-９]/g, function (ch) { return String.fromCharCode(ch.charCodeAt(0) - 0xFEE0); });
}
/* index.html の checkText と同じ規則に保つ */
function checkText_(text) {
  var t = String(text == null ? '' : text).replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!t) fail_('empty');
  if (Array.from(t).length > CFG.MAX_LEN) fail_('long');
  var n = normText_(t);
  for (var i = 0; i < NG.length; i++) if (new RegExp(NG[i]).test(n)) fail_('ng');
  if (/[0-9０-９]{2,4}[-ー－]?[0-9０-９]{3,4}[-ー－]?[0-9０-９]{3,4}/.test(t) || /@/.test(t) || /https?:|www\./i.test(t)) fail_('private');
  return t;
}

/* ---------------- 保存（CacheService ＋ シートの控え） ----------------
 * pub:ROOM            みんなに見せる状態（スクリーンが送る）
 * meta:ROOM           { gen, clr: {項目: 消した時刻}, ix: [参加した端末] }（参加・消す：ロックの中で書く）
 * s:ROOM:端末          { u, s, t, gen, w, tw, pl, tpl }（その端末だけが書く）
 * t:ROOM:班:項目       { v, t }（班の答え g・語り手の絵 p・ヒント h。最後に書いたものが班の値）
 * 項目の値は「消した時刻より後に書いたもの」だけが有効。消すときに全員のキーを書きかえずに済む。
 */
function sheet_(name) {
  var ss = SpreadsheetApp.getActiveSpreadsheet(), sh = ss.getSheetByName(name);
  if (!sh) { sh = ss.insertSheet(name); sh.appendRow(HEADERS[name]); sh.setFrozenRows(1); }
  return sh;
}
function withLock_(fn) {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(15000)) fail_('busy');
  try { return fn(); } finally { lock.releaseLock(); }
}
function cache_() { return CacheService.getScriptCache(); }
function parse_(s, d) { try { return s ? JSON.parse(s) : d; } catch (err) { return d; } }
function kPub_(room) { return 'pub:' + room; }
function kMeta_(room) { return 'meta:' + room; }
function kSub_(room, cl) { return 's:' + room + ':' + cl; }
function kTeam_(room, u, f) { return 't:' + room + ':' + u + ':' + f; }
function newMeta_() { return { gen: 1, clr: {}, ix: [] }; }
function putJ_(k, v) { cache_().put(k, JSON.stringify(v), CFG.CACHE_SEC); }
/* 有効な値か：消した時刻より後に書いたもの */
function live_(t, meta, f) { return t != null && Number(t) > Number((meta.clr || {})[f] || 0); }
/* 書く時刻：消した時刻より必ず後にする */
function stamp_(meta, f) { return Math.max(Date.now(), Number((meta.clr || {})[f] || 0) + 1); }
function nUnits_(pub) { return Math.min(40, ((pub && pub.units) || []).length); }

/* pub と meta を読む。キャッシュが消えていたらシートの控えから戻す */
function base_(room, more) {
  var keys = [kPub_(room), kMeta_(room)].concat(more || []);
  var c = cache_().getAll(keys);
  if (c[kPub_(room)] == null && c[kMeta_(room)] == null && restore_(room)) c = cache_().getAll(keys);
  return { pub: parse_(c[kPub_(room)], null), meta: parse_(c[kMeta_(room)], null) || newMeta_(), c: c };
}
function restore_(room) {
  var sh = sheet_('rooms'), n = sh.getLastRow();
  if (n < 2) return false;
  var rows = sh.getRange(2, 1, n - 1, 3).getValues();
  for (var i = 0; i < rows.length; i++) if (String(rows[i][0]) === room) {
    var pub = parse_(String(rows[i][1]), null), st = parse_(String(rows[i][2]), {}) || {}, o = {};
    if (pub) o[kPub_(room)] = JSON.stringify(pub);
    o[kMeta_(room)] = JSON.stringify(st.meta || newMeta_());
    Object.keys(st.s || {}).forEach(function (cl) { o[kSub_(room, cl)] = JSON.stringify(st.s[cl]); });
    Object.keys(st.t || {}).forEach(function (k) { o['t:' + room + ':' + k] = JSON.stringify(st.t[k]); });
    cache_().putAll(o, CFG.CACHE_SEC);
    return true;
  }
  return false;
}
/* 参加している端末と、班の値をまとめて読む（スクリーン用） */
function readAll_(room, b) {
  var meta = b.meta, ix = meta.ix || [], nu = nUnits_(b.pub), keys = [];
  ix.forEach(function (cl) { keys.push(kSub_(room, cl)); });
  for (var u = 0; u < nu; u++) TEAM_FIELDS.forEach(function (f) { keys.push(kTeam_(room, u, f)); });
  var c = keys.length ? cache_().getAll(keys) : {}, subs = {}, teams = {}, rawS = {}, rawT = {};
  ix.forEach(function (cl) {
    var r = parse_(c[kSub_(room, cl)], null);
    if (!r || r.gen !== meta.gen) return;
    rawS[cl] = r;
    var o = { u: r.u, s: r.s, t: r.t };
    SUB_FIELDS.forEach(function (f) { if (r[f] != null && live_(r['t' + f], meta, f)) o[f] = r[f]; });
    subs[cl] = o;
  });
  for (var u2 = 0; u2 < nu; u2++) {
    var tm = {};
    TEAM_FIELDS.forEach(function (f) {
      var raw = c[kTeam_(room, u2, f)], r = parse_(raw, null);
      if (raw != null) rawT[u2 + ':' + f] = r;
      if (r && live_(r.t, meta, f) && r.v != null) { tm[f] = r.v; tm['t' + f] = r.t; }
    });
    if (Object.keys(tm).length) teams[u2] = tm;
  }
  return { subs: subs, teams: teams, rawS: rawS, rawT: rawT };
}
/* 生徒に返す「自分」：端末の値＋自分の班の値（語り手の絵は自分の班にだけ返す） */
function mine_(rec, meta, tc) {
  if (!rec || rec.gen !== meta.gen) return null;
  var o = { u: rec.u, s: rec.s };
  SUB_FIELDS.forEach(function (f) { o[f] = rec[f] != null && live_(rec['t' + f], meta, f) ? rec[f] : null; });
  TEAM_FIELDS.forEach(function (f) { var r = tc && tc[f]; o[f] = r && live_(r.t, meta, f) ? r.v : null; });
  return o;
}
function teamOf_(room, u, c) {
  var o = {};
  TEAM_FIELDS.forEach(function (f) { o[f] = parse_(c && c[kTeam_(room, u, f)], null); });
  return o;
}
/* 変わったかどうかの印（中身から作る。同じ時刻に何度書いても見のがさない） */
function sig_(meta, all) {
  var s = JSON.stringify([meta.gen, meta.clr, all.subs, all.teams]), h = 5381;
  for (var i = 0; i < s.length; i++) h = ((h * 33) ^ s.charCodeAt(i)) | 0;
  return meta.gen + '-' + (h >>> 0).toString(36) + '-' + s.length;
}
function mirror_(room, b, all) {
  var sh = sheet_('rooms'), n = sh.getLastRow(), row = -1;
  if (n >= 2) {
    var ids = sh.getRange(2, 1, n - 1, 1).getValues();
    for (var i = 0; i < ids.length; i++) if (String(ids[i][0]) === room) { row = i + 2; break; }
  }
  var st = { meta: b.meta, s: all.rawS, t: all.rawT };
  var vals = [[room, JSON.stringify(b.pub), JSON.stringify(st), new Date()]];
  if (row < 0) sh.appendRow(vals[0]); else sh.getRange(row, 1, 1, 4).setValues(vals);
  cache_().put('mt:' + room, '1', CFG.MIRROR_SEC);
  cache_().remove('md:' + room);
}

/* ---------------- 生徒：状態を読む（ロックなし） ---------------- */
function state_(p) {
  var room = room_(p);
  var cl = /^[A-Za-z0-9]{8,40}$/.test(String(p.client || '')) ? String(p.client) : '';
  var hint = /^\d{1,2}$/.test(String(p.u == null ? '' : p.u)) ? Number(p.u) : null;
  var more = [];
  if (cl) more.push(kSub_(room, cl));
  if (cl && hint != null) TEAM_FIELDS.forEach(function (f) { more.push(kTeam_(room, hint, f)); });
  var b = base_(room, more), me = null;
  if (cl) {
    var rec = parse_(b.c[kSub_(room, cl)], null), c = b.c;
    if (rec && rec.gen === b.meta.gen && rec.u !== hint) c = cache_().getAll(TEAM_FIELDS.map(function (f) { return kTeam_(room, rec.u, f); }));
    me = rec ? mine_(rec, b.meta, teamOf_(room, rec ? rec.u : 0, c)) : null;
  }
  var ver = b.pub ? Number(b.pub.ver || 0) : 0;
  var res = { ok: true, ver: ver, me: me, time: Date.now() };
  if (String(p.v || '') !== String(ver)) res.pub = b.pub;
  else res.same = true;
  return res;
}

/* ---------------- 生徒：参加（班・席を選ぶ）。席の重なりを見るのでロックの中 ---------------- */
function join_(p) {
  var room = room_(p), cl = client_(p);
  return withLock_(function () {
    var b = base_(room);
    if (!b.pub) fail_('noroom');
    var meta = b.meta, units = nUnits_(b.pub);
    var u = int_(p.unit, 0, Math.max(0, units - 1)), s = int_(p.seat, 1, 12);
    var ix = meta.ix || (meta.ix = []);
    if (ix.indexOf(cl) < 0 && ix.length >= (isFree_(room) ? CFG.FREE_CLIENTS : CFG.MAX_CLIENTS)) fail_('full');
    var c = ix.length ? cache_().getAll(ix.map(function (k) { return kSub_(room, k); })) : {}, taken = false, old = null;
    ix.forEach(function (k) {
      var r = parse_(c[kSub_(room, k)], null);
      if (!r || r.gen !== meta.gen) return;
      if (k === cl) old = r; else if (r.u === u && r.s === s) taken = true;
    });
    var rec = { u: u, s: s, t: Date.now(), gen: meta.gen };
    if (old && old.u === u) SUB_FIELDS.forEach(function (f) { if (old[f] != null) { rec[f] = old[f]; rec['t' + f] = old['t' + f]; } });
    putJ_(kSub_(room, cl), rec);
    if (ix.indexOf(cl) < 0) { ix.push(cl); putJ_(kMeta_(room), meta); }
    cache_().put('md:' + room, '1', CFG.CACHE_SEC);
    var tc = cache_().getAll(TEAM_FIELDS.map(function (f) { return kTeam_(room, u, f); }));
    return { ok: true, taken: taken, me: mine_(rec, meta, teamOf_(room, u, tc)) };
  });
}

/* ---------------- 生徒：操作（ロックなし。自分のキー・自分の班のキーにだけ書く） ---------------- */
/* kind: guess（ディクシットの班の答え）／pick（語り手の絵）／hint（語り手のヒント）／word（itoのことば）／play（itoで数字を出す）／unplay */
function act_(p) {
  var room = room_(p), cl = client_(p), kind = String(p.kind || '');
  var text = null;
  if (kind === 'word' || kind === 'hint') {
    text = String(p.value == null ? '' : p.value).trim() ? checkText_(p.value) : '';
    if (cache_().get('rl:' + cl)) fail_('rate');
  }
  var b = base_(room, [kSub_(room, cl)]), pub = b.pub, meta = b.meta;
  if (!pub) fail_('noroom');
  var me = parse_(b.c[kSub_(room, cl)], null);
  if (!me || me.gen !== meta.gen) fail_('join');
  var ph = String(pub.phase || ''), g = pub.game || {};
  /* 語り手の準備：② の準備（dx-prep）は全部の班、答えの場面では語り手の班だけ */
  var canTell = ph === 'dx-prep' || ((ph === 'dx-tell' || ph === 'dx-guess') && g.st === me.u);
  var team = null;
  switch (kind) {
    case 'guess':
      if (ph !== 'dx-guess') fail_('phase');
      if (g.st === me.u) fail_('teller');
      team = { f: 'g', v: p.value === '' || p.value == null ? null : int_(p.value, 0, 5) };
      break;
    case 'pick':
      if (ph !== 'dx-prep' && ph !== 'dx-tell' && ph !== 'dx-guess') fail_('phase');
      if (!canTell) fail_('notteller');
      team = { f: 'p', v: int_(p.value, 0, 5) };
      break;
    case 'hint':
      if (ph !== 'dx-prep' && ph !== 'dx-tell' && ph !== 'dx-guess') fail_('phase');
      if (!canTell) fail_('notteller');
      team = { f: 'h', v: text };
      cache_().put('rl:' + cl, '1', CFG.TEXT_INTERVAL_SEC);
      break;
    case 'word':
      if (ph.indexOf('ito') !== 0) fail_('phase');
      me.w = text; me.tw = stamp_(meta, 'w');
      cache_().put('rl:' + cl, '1', CFG.TEXT_INTERVAL_SEC);
      break;
    case 'play':
      if (ph !== 'ito-reveal') fail_('phase');
      if (g.rv !== -1 && g.rv !== me.u) fail_('notyou');
      if (!(me.pl && live_(me.tpl, meta, 'pl'))) { me.pl = Date.now(); me.tpl = stamp_(meta, 'pl'); }
      break;
    case 'unplay':
      if (ph !== 'ito-reveal') fail_('phase');
      me.pl = null; me.tpl = stamp_(meta, 'pl');
      break;
    default: fail_('kind');
  }
  me.t = Date.now();
  putJ_(kSub_(room, cl), me);
  var tk = TEAM_FIELDS.map(function (f) { return kTeam_(room, me.u, f); }), tc = cache_().getAll(tk);
  if (team) { var tv = { v: team.v, t: stamp_(meta, team.f) }; putJ_(kTeam_(room, me.u, team.f), tv); tc[kTeam_(room, me.u, team.f)] = JSON.stringify(tv); }
  cache_().put('md:' + room, '1', CFG.CACHE_SEC);
  return { ok: true, me: mine_(me, meta, teamOf_(room, me.u, tc)) };
}

/* ---------------- スクリーン（先生）：暗証番号つき ---------------- */
/* op: sync（pub を送り、生徒の操作を受け取る）／clear（生徒の操作を消す。参加はそのまま。fields で項目を選べる）／reset（参加も消す） */
function host_(p) {
  var room = room_(p), free = isFree_(room);
  if (free) {
    var key = String(p.pin || ''), own = cache_().get('own:' + room);
    if (!/^[A-Za-z0-9]{8,40}$/.test(key)) fail_('pin');
    if (own && own !== key) fail_('owned');
    cache_().put('own:' + room, key, CFG.CACHE_SEC);
  } else {
    var pin = PropertiesService.getScriptProperties().getProperty('TEACHER_PIN');
    if (!pin) fail_('nopin');
    var fk = 'pf', fails = Number(cache_().get(fk) || 0);
    if (fails >= CFG.PIN_FAIL_LIMIT) fail_('locked');
    if (String(p.pin || '') !== String(pin)) { cache_().put(fk, String(fails + 1), CFG.PIN_LOCK_SEC); fail_('pin'); }
  }
  var op = String(p.op || 'sync');
  var pubText = p.pub == null ? null : (typeof p.pub === 'string' ? p.pub : JSON.stringify(p.pub));
  if (pubText != null && pubText.length > CFG.MAX_PUB) fail_('large');
  var pub = pubText != null ? parse_(pubText, null) : null;
  if (pubText != null && (!pub || typeof pub !== 'object')) fail_('badpub');
  var b, force = false;
  if (op === 'clear' || op === 'reset') {
    /* 参加と同時に書きかえないよう、ここだけロック */
    b = withLock_(function () {
      var bb = base_(room), meta = bb.meta, all = SUB_FIELDS.concat(TEAM_FIELDS);
      var fields = op === 'reset' ? all : String(p.fields || 'g,p,w,h,pl').split(',').filter(function (f) { return all.indexOf(f) >= 0; });
      meta.clr = meta.clr || {};
      fields.forEach(function (f) { meta.clr[f] = Math.max(Date.now(), Number(meta.clr[f] || 0) + 1); });
      if (op === 'reset') { meta.gen = Number(meta.gen || 1) + 1; meta.ix = []; }
      putJ_(kMeta_(room), meta);
      return bb;
    });
    force = true;
  } else b = base_(room);
  if (pub) {
    pub.ver = Number((b.pub && b.pub.ver) || 0) + 1;
    pub.at = Date.now();
    b.pub = pub; putJ_(kPub_(room), pub);
    cache_().put('md:' + room, '1', CFG.CACHE_SEC);
  }
  var all = readAll_(room, b), sv = sig_(b.meta, all);
  /* シートの控え：変わったときに、20秒に1回まで */
  if (!free && (force || (cache_().get('md:' + room) && !cache_().get('mt:' + room)))) { try { mirror_(room, b, all); } catch (err) { console.error(err); } }
  var res = { ok: true, version: VERSION, ver: b.pub ? b.pub.ver : 0, sver: sv, time: Date.now() };
  if (String(p.since || '') !== sv) { res.subs = all.subs; res.teams = all.teams; }
  return res;
}
