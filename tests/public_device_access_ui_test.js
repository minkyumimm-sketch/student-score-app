// SCORE-API-DEVICE-ACCESS-S1: classroom device registration in the Public score app (device-auth.js / api.js / app.js).
//
// Same method as tests/public_grade_input_ui_test.js / public_private_exam_ui_test.js: a minimal fake DOM is built from
// the real index.html, and the real config.js / device-auth.js / api.js / app.js run unchanged in node:vm. The fake DOM,
// fetch mock and fast timers below are copied from those files (kept local so the existing test files stay unchanged).
// Synthetic keys, students and tokens only; no network, no real data.
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const PUBLIC_DIR = path.join(__dirname, '..');
let pass = 0;
let fail = 0;
function check_(cond, label) {
  if (cond) { pass++; console.log('  ok  ' + label); } else { fail++; console.error('FAIL: ' + label); }
}

// ===== fake DOM (copied) =====
function parseAttrs(attrString) {
  const attrs = {};
  const re = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)(?:\s*=\s*"([^"]*)")?/g;
  let m;
  while ((m = re.exec(attrString))) attrs[m[1]] = m[2] === undefined ? true : m[2];
  return attrs;
}
class FakeElement {
  constructor(tag, id) {
    this.tagName = (tag || 'div').toUpperCase(); this.id = id || ''; this.children = []; this.hidden = false; this.disabled = false;
    this.className = ''; this.textContent = ''; this._innerHTML = ''; this._value = ''; this._listeners = {}; this.style = {};
    this.onclick = null; this.oninput = null; if (this.tagName === 'SELECT') this.options = [];
  }
  get classList() {
    const self = this;
    return {
      add: (c) => { if (self.className.split(/\s+/).indexOf(c) === -1) self.className = (self.className + ' ' + c).trim(); },
      remove: (c) => { self.className = self.className.split(/\s+/).filter((x) => x !== c).join(' '); },
      contains: (c) => self.className.split(/\s+/).indexOf(c) !== -1
    };
  }
  get value() { if (this.tagName === 'SELECT') { const o = this.options[this.selectedIndex]; return o ? o.value : ''; } return this._value; }
  set value(v) { if (this.tagName === 'SELECT') { const t = String(v); this.selectedIndex = this.options.findIndex((o) => o.value === t); return; } this._value = v; }
  get innerHTML() { return this._innerHTML; }
  set innerHTML(html) { this._innerHTML = html; if (html === '') this.children = []; }
  appendChild(child) { this.children.push(child); if (this.tagName === 'SELECT' && child.tagName === 'OPTION') this.options.push(child); return child; }
  addEventListener(type, handler) { (this._listeners[type] = this._listeners[type] || []).push(handler); }
  click() { if (typeof this.onclick === 'function') this.onclick(); }
  focus() { this._focused = true; }
}
function buildDocumentStub(html) {
  const elementsById = new Map();
  const tagRe = /<(\w+)\b([^>]*)>/g;
  let tm;
  while ((tm = tagRe.exec(html))) {
    const attrs = parseAttrs(tm[2]);
    if (!attrs.id || elementsById.has(attrs.id)) continue;
    const el = new FakeElement(tm[1], attrs.id);
    if (typeof attrs.class === 'string') el.className = attrs.class;
    if (attrs.hidden === true) el.hidden = true;
    if (tm[1].toLowerCase() === 'select') el.selectedIndex = -1;
    elementsById.set(attrs.id, el);
  }
  return {
    getElementById: (id) => elementsById.get(id) || null,
    createElement: (tag) => new FakeElement(tag),
    querySelectorAll: (selector) => {
      if (selector !== '.step') throw new Error('unsupported selector ' + selector);
      const r = []; elementsById.forEach((el) => { if (el.classList.contains('step')) r.push(el); }); return r;
    }
  };
}

// ===== fetch mock (records url, method, body) =====
function makeJsonResponse_(obj) {
  const text = typeof obj === 'string' ? obj : JSON.stringify(obj);
  return { status: 200, ok: true, redirected: false, url: 'https://script.google.com/macros/s/fake/exec', headers: { get: () => 'application/json' }, text: () => Promise.resolve(text) };
}
function parseQueryString_(url) {
  const q = url.indexOf('?'); const params = {};
  (q === -1 ? '' : url.slice(q + 1)).split('&').filter(Boolean).forEach((pair) => { const i = pair.indexOf('='); params[decodeURIComponent(pair.slice(0, i))] = decodeURIComponent(pair.slice(i + 1)); });
  return params;
}
function makeFetchMock(state) {
  return function (url, opts) {
    const method = (opts && opts.method) || 'GET';
    const payload = method === 'POST' ? JSON.parse(opts.body) : parseQueryString_(url);
    state.calls.push({ url: String(url), method, action: payload.action, payload });
    const h = state.handlers[payload.action];
    if (!h) return Promise.resolve(makeJsonResponse_({ ok: false, error: 'mock: action not registered: ' + payload.action }));
    const out = h(payload, state.calls.filter((c) => c.action === payload.action).length);
    if (out && out.__networkError) return Promise.reject(new Error('Failed to fetch'));
    if (out && out.__raw !== undefined) return Promise.resolve(makeJsonResponse_(out.__raw));
    return Promise.resolve(makeJsonResponse_(out));
  };
}
function makeFastTimers() {
  let nextId = 1; const handles = new Map();
  return {
    setTimeout: (fn) => { const id = nextId++; handles.set(id, setImmediate(() => { if (handles.has(id)) { handles.delete(id); fn(); } })); return id; },
    clearTimeout: (id) => { const h = handles.get(id); if (h) { clearImmediate(h); handles.delete(id); } }
  };
}
function tick(n) { let p = Promise.resolve(); for (let i = 0; i < (n || 6); i++) p = p.then(() => new Promise((r) => setImmediate(r))); return p; }

const KEY_A = 'dv1_' + '0a'.repeat(32);
const KEY_B = 'dv1_' + '0b'.repeat(32);
const PE_TOKEN = 'pe1_' + '9c'.repeat(32);
const STORAGE_KEY = 'scoreApp.deviceKey.v1';
const STUDENT = { studentId: 'S0001', displayName: '合成生徒', grade: '中2' };

function loadSandbox(handlers, opts) {
  const o = opts || {};
  const document_ = buildDocumentStub(fs.readFileSync(path.join(PUBLIC_DIR, 'index.html'), 'utf8'));
  const fetchState = { handlers: handlers || {}, calls: [] };
  const timers = makeFastTimers();
  const consoleLog = [];
  const rec = (k) => function () { consoleLog.push(k + ':' + Array.prototype.map.call(arguments, (a) => { try { return typeof a === 'string' ? a : JSON.stringify(a); } catch (e) { return String(a); } }).join(' ')); };
  const store = Object.assign({}, o.stored === undefined ? {} : { [STORAGE_KEY]: o.stored });
  const storageLog = [];
  const localStorage = o.storageThrows
    ? { getItem: () => { throw new Error('blocked'); }, setItem: () => { throw new Error('blocked'); }, removeItem: () => { throw new Error('blocked'); } }
    : { getItem: (k) => { storageLog.push('get:' + k); return Object.prototype.hasOwnProperty.call(store, k) ? store[k] : null; },
        setItem: (k, v) => { storageLog.push('set:' + k); store[k] = String(v); },
        removeItem: (k) => { storageLog.push('remove:' + k); delete store[k]; } };
  const location = { hash: o.hash || '', pathname: '/student-score-app/index.html', search: '' };
  const windowListeners = {};
  const sandbox = {
    document: document_, fetch: makeFetchMock(fetchState), AbortController: global.AbortController,
    console: { log: rec('log'), warn: rec('warn'), error: rec('error'), info: rec('info') },
    setTimeout: timers.setTimeout, clearTimeout: timers.clearTimeout, location: location,
    history: { replaceState: (s, t, url) => { const u = String(url); const i = u.indexOf('#'); location.hash = i === -1 ? '' : u.slice(i); } },
    addEventListener: (type, fn) => { (windowListeners[type] = windowListeners[type] || []).push(fn); },
    confirm: () => (o.confirm === undefined ? true : o.confirm),
    localStorage: localStorage
  };
  sandbox.window = sandbox;
  const context = vm.createContext(sandbox);
  ['config.js', 'device-auth.js', 'api.js', 'app.js'].forEach((f) => vm.runInContext(fs.readFileSync(path.join(PUBLIC_DIR, f), 'utf8'), context, { filename: f }));
  return { context, document: document_, fetchState, consoleLog, store, storageLog };
}
const active = (sb) => { let r = null; ['device', 'search', 'tests', 'private-exams'].forEach((s) => { const el = sb.document.getElementById('step-' + s); if (el && el.classList.contains('active')) r = s; }); return r; };
const dataCalls = (sb) => sb.fetchState.calls.filter((c) => c.action !== 'ping');

function baseHandlers(extra) {
  return Object.assign({
    ping: () => ({ ok: true }),
    verifyDeviceAccess: (p) => (p.deviceKey === KEY_A ? { ok: true, device: { label: '教室タブレット1', expiresAt: '2027-11-26T00:00:00.000Z' } } : { ok: false, error: 'denied', errorCode: 'DEVICE_ACCESS_DENIED' }),
    searchScoreEntryStudents: (p) => (p.deviceKey === KEY_A ? { ok: true, students: [STUDENT] } : { ok: false, error: 'この端末は登録されていないか、登録が無効になっています。先生に端末登録を依頼してください。', errorCode: 'DEVICE_ACCESS_DENIED' }),
    listAvailableTests: (p) => (p.deviceKey === KEY_A ? { ok: true, tests: [{ testId: 'T1', testName: '合成テスト' }] } : { ok: false, error: 'x', errorCode: 'DEVICE_ACCESS_DENIED' }),
    isAverageInputMember: (p) => (p.deviceKey === KEY_A ? { ok: true, isMember: false } : { ok: false, error: 'x', errorCode: 'DEVICE_ACCESS_DENIED' }),
    listStudentPrivateExams: (p) => (p.accessToken === PE_TOKEN ? { ok: true, displayName: '合成生徒', examYear: 2027, today: '2026-11-26', maxPrivateExams: 10, privateExams: [] } : { ok: false, error: 'pe denied', errorCode: 'PRIVATE_EXAM_ACCESS_DENIED' })
  }, extra || {});
}
async function search(sb, kw) {
  sb.document.getElementById('studentSearch').value = kw;
  sb.context.ScoreAppUi.onStudentSearchInput();
  await tick(8);
}

(async () => {
  // ---- D1: unregistered device
  {
    const sb = loadSandbox(baseHandlers());
    await tick();
    check_(active(sb) === 'device', 'D1-1 未登録端末は起動時に端末登録画面を出す（名前検索を出さない）');
    check_(dataCalls(sb).length === 0, 'D1-2 未登録端末の起動時は名簿・成績等のAPIを呼ばない（pingのみ）');
    sb.context.ScoreAppUi.resetAll();
    check_(active(sb) === 'device', 'D1-3 resetAll・戻る操作でも未登録なら名前検索へ行かない');
    await search(sb, '合成');
    check_(dataCalls(sb).filter((c) => c.action === 'searchScoreEntryStudents').every((c) => !c.payload.deviceKey), 'D1-4 未登録端末から検索が呼ばれても端末キーは付かない（サーバーが拒否）');
  }
  // ---- D2: registration (bad format / denied / ok)
  {
    const sb = loadSandbox(baseHandlers());
    await tick();
    const input = sb.document.getElementById('deviceKeyInput');
    input.value = 'dv1_short';
    sb.context.ScoreAppUi.registerDevice();
    await tick();
    check_(sb.fetchState.calls.filter((c) => c.action === 'verifyDeviceAccess').length === 0 && input.value === '', 'D2-1 形式不正のキーは送信せず、入力欄を消す');
    input.value = KEY_B;
    sb.context.ScoreAppUi.registerDevice();
    await tick();
    check_(!sb.store[STORAGE_KEY] && active(sb) === 'device' && input.value === '', 'D2-2 サーバーが拒否したキーは保存せず、登録画面のまま・入力欄を消す');
    check_(/使えません/.test(sb.document.getElementById('deviceMessage').textContent), 'D2-3 拒否時は一般的な案内だけを出す');
    input.value = '  ' + KEY_A.slice(0, 30) + '\n' + KEY_A.slice(30) + ' ';
    sb.context.ScoreAppUi.registerDevice();
    await tick();
    const v = sb.fetchState.calls.filter((c) => c.action === 'verifyDeviceAccess');
    const last = v[v.length - 1];
    check_(last && last.method === 'POST' && last.payload.deviceKey === KEY_A && last.url.indexOf('dv1_') === -1, 'D2-4 確認はPOST本文で送る（空白・改行を除去、URLにキーを載せない）');
    check_(sb.store[STORAGE_KEY] === KEY_A && input.value === '' && active(sb) === 'search', 'D2-5 サーバーが受け付けたら保存し、入力欄を消して名前検索へ進む');
    check_(sb.consoleLog.every((m) => m.indexOf('dv1_') === -1), 'D2-6 端末キーをconsoleに出さない');
  }
  // ---- D3: registered device: every protected call is POST + key in the body; never in a URL
  {
    const sb = loadSandbox(baseHandlers(), { stored: KEY_A });
    await tick();
    check_(active(sb) === 'search', 'D3-1 登録済み端末は起動時に名前検索を出す（生徒の操作手順は従来どおり）');
    await search(sb, '合成');
    const items = sb.document.getElementById('studentList').children;
    check_(items.length === 1, 'D3-1b 登録済み端末では名前検索の結果が表示される');
    if (items.length) items[0].click();
    await tick(10);
    const prot = dataCalls(sb);
    check_(prot.length >= 3 && prot.every((c) => c.method === 'POST' && c.payload.deviceKey === KEY_A), 'D3-2 検索・テスト一覧・平均入力会員確認はPOST＋端末キー（' + prot.map((c) => c.action).join(',') + '）');
    check_(sb.fetchState.calls.every((c) => c.url.indexOf('dv1_') === -1 && c.url.indexOf('studentId=') === -1 && c.url.indexOf('keyword=') === -1), 'D3-3 GETのURLに端末キー・studentId・検索語が出ない（GETはpingのみ）');
    check_(sb.fetchState.calls.filter((c) => c.method === 'GET').every((c) => c.action === 'ping'), 'D3-4 GETで呼ぶactionはpingだけ');
    check_(active(sb) === 'tests', 'D3-5 生徒選択→テスト一覧の操作が従来どおり進む');
  }
  // ---- D4: server refuses the device (revoked / reissued / expired) -> key forgotten, back to registration, student cleared
  {
    // The search succeeds, then the PERF-4C preload of the top candidate's test list is refused (device revoked meanwhile).
    const sb = loadSandbox(baseHandlers({ listAvailableTests: () => ({ ok: false, error: 'x', errorCode: 'DEVICE_ACCESS_DENIED' }) }), { stored: KEY_A });
    await tick();
    await search(sb, '合成');
    await tick(10);
    check_(sb.fetchState.calls.some((c) => c.action === 'listAvailableTests'), 'D4-0 （前提）検索後の先読みでlistAvailableTestsが呼ばれ、拒否された');
    check_(!sb.store[STORAGE_KEY], 'D4-1 DEVICE_ACCESS_DENIED応答で端末キーを消す');
    check_(active(sb) === 'device' && /無効/.test(sb.document.getElementById('deviceMessage').textContent), 'D4-2 登録画面へ戻し、先生への再登録依頼を案内する');
    check_(sb.document.getElementById('studentSearch').value === '' && sb.document.getElementById('studentList').children.length === 0, 'D4-3 検索語・候補（生徒データ）を消す');
    const n = sb.fetchState.calls.filter((c) => c.action === 'listAvailableTests').length;
    await tick(10);
    check_(sb.fetchState.calls.filter((c) => c.action === 'listAvailableTests').length === n, 'D4-4 拒否後に同じrequestを自動再送しない');
  }
  // ---- D5: unregister
  {
    const sb = loadSandbox(baseHandlers(), { stored: KEY_A });
    await tick();
    sb.context.ScoreAppUi.unregisterDevice();
    check_(!sb.store[STORAGE_KEY] && active(sb) === 'device', 'D5-1 登録解除で端末キーを消し、登録画面へ戻る');
    const sb2 = loadSandbox(baseHandlers(), { stored: KEY_A, confirm: false });
    await tick();
    sb2.context.ScoreAppUi.unregisterDevice();
    check_(sb2.store[STORAGE_KEY] === KEY_A && active(sb2) === 'search', 'D5-2 確認でキャンセルすれば解除しない');
  }
  // ---- D6: B3 link works on an unregistered device, and never carries the device key
  {
    const sb = loadSandbox(baseHandlers(), { hash: '#pe=' + PE_TOKEN });
    await tick(10);
    const pe = sb.fetchState.calls.filter((c) => c.action === 'listStudentPrivateExams');
    check_(active(sb) === 'private-exams' && pe.length === 1, 'D6-1 未登録端末でもB3専用リンクから私立受験校画面を開ける');
    check_(JSON.stringify(Object.keys(pe[0].payload).sort()) === JSON.stringify(['accessToken', 'action']), 'D6-2 B3のPOST本文はaccessTokenとactionのみ（端末キーを送らない）');
    check_(dataCalls(sb).every((c) => c.action === 'listStudentPrivateExams'), 'D6-3 B3リンクでは名簿・成績・評定のAPIを呼ばない');
    sb.context.ScoreAppUi.backToTestsFromPrivateExams();
    check_(active(sb) === 'device', 'D6-4 B3画面から戻ると、未登録端末は登録画面（名前検索・成績は出ない）');
    const sb2 = loadSandbox(baseHandlers(), { hash: '#pe=' + PE_TOKEN, stored: KEY_A });
    await tick(10);
    const pe2 = sb2.fetchState.calls.filter((c) => c.action === 'listStudentPrivateExams');
    check_(pe2.length === 1 && !('deviceKey' in pe2[0].payload), 'D6-5 登録済み端末でもB3のPOSTに端末キーを付けない');
    check_(Object.values(sb2.store).every((v) => v.indexOf('pe1_') === -1) && sb2.storageLog.every((m) => m.indexOf('pe1_') === -1), 'D6-6 B3トークンをstorageに保存しない');
  }
  // ---- D7: read() keeps the NET-2D policy (retry once only for an unreadable reply; never for a JSON denial)
  {
    const sb = loadSandbox(baseHandlers({ searchScoreEntryStudents: (p, nth) => (nth === 1 ? { __raw: '<html>404</html>' } : { ok: true, students: [STUDENT] }) }), { stored: KEY_A });
    await tick();
    await search(sb, '合成');
    await tick(10);
    const s = sb.fetchState.calls.filter((c) => c.action === 'searchScoreEntryStudents');
    check_(s.length === 2 && s.every((c) => c.payload.deviceKey === KEY_A), 'D7-1 読み取りPOSTはJSONとして読めない応答のときだけ1回再試行する');
    const sb2 = loadSandbox(baseHandlers({ searchScoreEntryStudents: () => ({ ok: false, error: 'x', errorCode: 'DEVICE_ACCESS_DENIED' }) }), { stored: KEY_A });
    await tick();
    await search(sb2, '合成');
    await tick(10);
    check_(sb2.fetchState.calls.filter((c) => c.action === 'searchScoreEntryStudents').length === 1, 'D7-2 拒否応答（JSON）は再試行しない');
  }
  // ---- D8: device-auth.js storage edge cases
  {
    const sb = loadSandbox(baseHandlers(), { stored: 'garbage' });
    await tick();
    check_(active(sb) === 'device' && !sb.store[STORAGE_KEY], 'D8-1 形式不正の保存値は使わずに削除する');
    const sb2 = loadSandbox(baseHandlers(), { storageThrows: true });
    await tick();
    check_(active(sb2) === 'device', 'D8-2 storageが使えない環境でも起動できる（未登録扱い）');
    const input = sb2.document.getElementById('deviceKeyInput');
    input.value = KEY_A;
    sb2.context.ScoreAppUi.registerDevice();
    await tick(8);
    check_(active(sb2) === 'search', 'D8-3 storageが使えなくても、このページを開いている間はメモリ上のキーで使える');
  }
  // ---- D9: static checks
  {
    const app = fs.readFileSync(path.join(PUBLIC_DIR, 'app.js'), 'utf8').replace(/\/\/.*$/gm, '');
    const api = fs.readFileSync(path.join(PUBLIC_DIR, 'api.js'), 'utf8');
    const dev = fs.readFileSync(path.join(PUBLIC_DIR, 'device-auth.js'), 'utf8').replace(/\/\/.*$/gm, '');
    const html = fs.readFileSync(path.join(PUBLIC_DIR, 'index.html'), 'utf8');
    check_(!/localStorage|sessionStorage|document\.cookie/.test(app), 'D9-1 app.jsはstorageを直接使わない（端末キーはdevice-auth.jsだけが扱う）');
    check_(!/console\./.test(dev) && !/innerHTML/.test(dev), 'D9-2 device-auth.jsはconsole・innerHTMLを使わない');
    check_(/ScoreApi\.get\('ping'/.test(app) && (app.match(/ScoreApi\.get\(/g) || []).length === 1, 'D9-3 app.jsのGETはpingだけ');
    // SCORE-EDIT-LOCK-S2 (expectation changed): the B3 list gained completeStudentPrivateExams (入力完了, B3 link only).
    check_(/var PRIVATE_EXAM_ACTIONS_ = \['listStudentPrivateExams', 'saveStudentPrivateExam', 'deleteStudentPrivateExam', 'completeStudentPrivateExams'\];/.test(api), 'D9-4 api.jsはB3の4 action（S2の入力完了を含む）に端末キーを付けない（固定リスト）');
    check_(/<script src="device-auth\.js"><\/script>\r?\n<script src="api\.js"><\/script>/.test(html), 'D9-5 index.htmlはapi.jsより前にdevice-auth.jsを読み込む');
    check_(/id="deviceKeyInput"[^>]*type="password"|type="password"[^>]*id="deviceKeyInput"/.test(html) && /id="deviceKeyInput"[^>]*autocomplete="off"/.test(html), 'D9-6 端末キー入力欄はpassword・autocomplete=off');
    check_(/<div id="step-device" class="step active">/.test(html) && /<div id="step-search" class="step">/.test(html), 'D9-7 HTMLの初期表示は端末登録画面（名前検索は登録確認後にJSが出す）');
  }
  console.log('=== device_access_ui_test.js: PASS=' + pass + ' FAIL=' + fail + ' ===');
  process.exit(fail === 0 ? 0 : 1);
})().catch((e) => { console.error(e); process.exit(1); });
