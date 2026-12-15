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
 *  - 速さのため、読み書きは CacheService（6時間）で行い、スクリーンが送るたびにシートにも控えを書く。
 *
 * 個人情報は集めない：生徒の名前・メールは保存しない。client は端末ごとのランダムな英数字。
 *
 * 公開範囲が「学校のドメイン内の全員」しか選べない場合：このウェブアプリの URL そのものを配る。
 *   画面もここから配信し（doGet）、通信は google.script.run → api() で行う。
 *   画面の本体は、開いた人のブラウザが APP_URL（スクリプト プロパティで変更可）から読み込む。
 *   学校のネットワークで APP_URL が開けないときは、index.html を HTML ファイル「Index」として貼り付ける。
 */
var APP_URL = 'https://sakadosoutan-boop.github.io/kotoba-tsutawaru/';
var VERSION = '1.0.0';
var CFG = {
  CACHE_SEC: 21600,        // CacheService の上限（6時間）
  MAX_PUB: 60000,          // pub の最大バイト数
  MAX_CLIENTS: 120,        // 1ルームに参加できる端末の数
  MAX_LEN: 30,             // ことば・ヒントの最大文字数
  TEXT_INTERVAL_SEC: 2,    // ことば・ヒントの連投間隔
  PIN_FAIL_LIMIT: 10,
  PIN_LOCK_SEC: 600,
};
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

/* ---------------- 保存（CacheService ＋ シートの控え） ---------------- */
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
/* ルームの記録：{ pub, ver, subs, sver } */
function load_(room) {
  var c = cache_().getAll(['pub:' + room, 'subs:' + room]);
  var pub = c['pub:' + room], subs = c['subs:' + room];
  if (pub != null && subs != null) return { pub: parse_(pub, null), subs: parse_(subs, { ver: 0, list: {} }) };
  /* キャッシュが消えていたらシートの控えから戻す */
  var sh = sheet_('rooms'), n = sh.getLastRow();
  if (n >= 2) {
    var rows = sh.getRange(2, 1, n - 1, 4).getValues();
    for (var i = 0; i < rows.length; i++) if (String(rows[i][0]) === room) {
      var r = { pub: parse_(String(rows[i][1]), null), subs: parse_(String(rows[i][2]), { ver: 0, list: {} }) };
      putCache_(room, r);
      return r;
    }
  }
  return { pub: null, subs: { ver: 0, list: {} } };
}
function putCache_(room, r) {
  var o = {};
  o['pub:' + room] = JSON.stringify(r.pub);
  o['subs:' + room] = JSON.stringify(r.subs);
  cache_().putAll(o, CFG.CACHE_SEC);
}
function saveSubs_(room, r) { cache_().put('subs:' + room, JSON.stringify(r.subs), CFG.CACHE_SEC); }
function mirror_(room, r) {
  var sh = sheet_('rooms'), n = sh.getLastRow(), row = -1;
  if (n >= 2) {
    var ids = sh.getRange(2, 1, n - 1, 1).getValues();
    for (var i = 0; i < ids.length; i++) if (String(ids[i][0]) === room) { row = i + 2; break; }
  }
  var vals = [[room, JSON.stringify(r.pub), JSON.stringify(r.subs), new Date()]];
  if (row < 0) sh.appendRow(vals[0]); else sh.getRange(row, 1, 1, 4).setValues(vals);
}
/* 生徒に返してよい pub（語り手の選んだ絵などは、もともと pub に入れない） */
function mine_(r, cl) {
  var s = r.subs.list[cl];
  return s ? { u: s.u, s: s.s, g: s.g, p: s.p, w: s.w, h: s.h, pl: s.pl } : null;
}

/* ---------------- 生徒：状態を読む ---------------- */
function state_(p) {
  var room = room_(p), r = load_(room);
  var cl = /^[A-Za-z0-9]{8,40}$/.test(String(p.client || '')) ? String(p.client) : '';
  var ver = r.pub ? Number(r.pub.ver || 0) : 0;
  var res = { ok: true, ver: ver, me: cl ? mine_(r, cl) : null, time: Date.now() };
  if (String(p.v || '') !== String(ver)) res.pub = r.pub;
  else res.same = true;
  return res;
}

/* ---------------- 生徒：参加（班・席を選ぶ） ---------------- */
function join_(p) {
  var room = room_(p), cl = client_(p);
  return withLock_(function () {
    var r = load_(room);
    if (!r.pub) fail_('noroom');
    var units = (r.pub.units || []).length;
    var u = int_(p.unit, 0, Math.max(0, units - 1)), s = int_(p.seat, 1, 12);
    var list = r.subs.list;
    if (!list[cl] && Object.keys(list).length >= CFG.MAX_CLIENTS) fail_('full');
    var taken = false;
    Object.keys(list).forEach(function (k) { if (k !== cl && list[k].u === u && list[k].s === s) taken = true; });
    var old = list[cl] || {};
    list[cl] = { u: u, s: s, t: Date.now() };
    if (old.u === u) { ['g', 'p', 'w', 'h', 'pl'].forEach(function (k) { if (old[k] != null) list[cl][k] = old[k]; }); }
    r.subs.ver = Number(r.subs.ver || 0) + 1;
    saveSubs_(room, r);
    return { ok: true, taken: taken, me: mine_(r, cl) };
  });
}

/* ---------------- 生徒：操作 ---------------- */
/* kind: guess（ディクシットの答え）／pick（語り手の選択）／hint（語り手のヒント）／word（itoのことば）／play（itoで数字を出す）／unplay */
function act_(p) {
  var room = room_(p), cl = client_(p), kind = String(p.kind || '');
  var text = null;
  if (kind === 'word' || kind === 'hint') {
    text = String(p.value == null ? '' : p.value).trim() ? checkText_(p.value) : '';
    if (cache_().get('rl:' + cl)) fail_('rate');
  }
  return withLock_(function () {
    var r = load_(room), pub = r.pub;
    if (!pub) fail_('noroom');
    var me = r.subs.list[cl];
    if (!me) fail_('join');
    var ph = String(pub.phase || ''), g = pub.game || {};
    switch (kind) {
      case 'guess':
        if (ph !== 'dx-guess') fail_('phase');
        if (g.st === me.u) fail_('teller');
        me.g = p.value === '' || p.value == null ? null : int_(p.value, 0, 5);
        break;
      case 'pick':
        if (ph !== 'dx-tell' && ph !== 'dx-guess') fail_('phase');
        if (g.st !== me.u) fail_('notteller');
        me.p = int_(p.value, 0, 5);
        break;
      case 'hint':
        if (ph !== 'dx-tell' && ph !== 'dx-guess') fail_('phase');
        if (g.st !== me.u) fail_('notteller');
        me.h = text;
        cache_().put('rl:' + cl, '1', CFG.TEXT_INTERVAL_SEC);
        break;
      case 'word':
        if (ph.indexOf('ito') !== 0) fail_('phase');
        me.w = text;
        cache_().put('rl:' + cl, '1', CFG.TEXT_INTERVAL_SEC);
        break;
      case 'play':
        if (ph !== 'ito-reveal') fail_('phase');
        if (g.rv !== -1 && g.rv !== me.u) fail_('notyou');
        if (!me.pl) me.pl = Date.now();
        break;
      case 'unplay':
        if (ph !== 'ito-reveal') fail_('phase');
        me.pl = null;
        break;
      default: fail_('kind');
    }
    me.t = Date.now();
    r.subs.ver = Number(r.subs.ver || 0) + 1;
    saveSubs_(room, r);
    return { ok: true, me: mine_(r, cl) };
  });
}

/* ---------------- スクリーン（先生）：暗証番号つき ---------------- */
/* op: sync（pub を送り、生徒の操作を受け取る）／clear（生徒の操作を消す。参加はそのまま。fields で項目を選べる）／reset（参加も消す） */
function host_(p) {
  var room = room_(p);
  var pin = PropertiesService.getScriptProperties().getProperty('TEACHER_PIN');
  if (!pin) fail_('nopin');
  var fk = 'pf', fails = Number(cache_().get(fk) || 0);
  if (fails >= CFG.PIN_FAIL_LIMIT) fail_('locked');
  if (String(p.pin || '') !== String(pin)) { cache_().put(fk, String(fails + 1), CFG.PIN_LOCK_SEC); fail_('pin'); }
  var op = String(p.op || 'sync');
  var pubText = p.pub == null ? null : (typeof p.pub === 'string' ? p.pub : JSON.stringify(p.pub));
  if (pubText != null && pubText.length > CFG.MAX_PUB) fail_('large');
  var pub = pubText != null ? parse_(pubText, null) : null;
  if (pubText != null && (!pub || typeof pub !== 'object')) fail_('badpub');
  return withLock_(function () {
    var r = load_(room), changed = false;
    if (op === 'clear' || op === 'reset') {
      if (op === 'reset') r.subs.list = {};
      else {
        /* fields を指定すると、その項目だけ消す（例：'pl' で ito の「出した」だけをやり直す） */
        var fields = String(p.fields || 'g,p,w,h,pl').split(',').filter(function (f) { return ['g', 'p', 'w', 'h', 'pl'].indexOf(f) >= 0; });
        Object.keys(r.subs.list).forEach(function (k) { var s = r.subs.list[k]; fields.forEach(function (f) { delete s[f]; }); });
      }
      r.subs.ver = Number(r.subs.ver || 0) + 1; changed = true;
    }
    if (pub) {
      pub.ver = Number((r.pub && r.pub.ver) || 0) + 1;
      pub.at = Date.now();
      r.pub = pub; changed = true;
    }
    if (changed) { putCache_(room, r); mirror_(room, r); }
    var res = { ok: true, ver: r.pub ? r.pub.ver : 0, sver: Number(r.subs.ver || 0), time: Date.now() };
    if (String(p.since || '') !== String(res.sver)) res.subs = r.subs.list;
    return res;
  });
}
