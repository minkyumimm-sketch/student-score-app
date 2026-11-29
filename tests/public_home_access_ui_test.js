// SCORE-HOME-ACCESS-S3: per-student home link (#hs=...) in the Public score app (device-auth.js HomeAuth / api.js / app.js).
//
// Same method as tests/public_device_access_ui_test.js (fake DOM from the real index.html, real config.js / device-auth.js
// / api.js / app.js in node:vm). The harness below is copied from that file (kept local so the existing test stays
// unchanged), plus windowListeners so pagehide / hashchange can be fired.
// Synthetic links, keys and students only; no network, no real data.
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
  // CLASSROOM-KEY (2026-11-29): classroom page of a registered browser by default (tests/classroom_test_env.js).
  require('./classroom_test_env').install(sandbox, (typeof opts !== 'undefined' && opts) ? opts.classroomEnv : undefined);
  sandbox.window = sandbox;
  const context = vm.createContext(sandbox);
  ['config.js', 'device-auth.js', 'classroom-auth.js', 'api.js', 'app.js'].forEach((f) => vm.runInContext(fs.readFileSync(path.join(PUBLIC_DIR, f), 'utf8'), context, { filename: f }));
  return { context, document: document_, fetchState, consoleLog, store, storageLog, windowListeners };
}
const active = (sb) => { let r = null; ['device', 'search', 'tests', 'private-exams'].forEach((s) => { const el = sb.document.getElementById('step-' + s); if (el && el.classList.contains('active')) r = s; }); return r; };
const dataCalls = (sb) => sb.fetchState.calls.filter((c) => c.action !== 'ping');

function baseHandlers(extra) {
  return Object.assign({
    ping: () => ({ ok: true }),
    verifyDeviceAccess: (p) => (!('deviceKey' in p) ? { ok: true, device: { label: '教室タブレット1', expiresAt: '2027-11-26T00:00:00.000Z' } } : { ok: false, error: 'denied', errorCode: 'DEVICE_ACCESS_DENIED' }),
    searchScoreEntryStudents: (p) => (!('deviceKey' in p) ? { ok: true, students: [STUDENT] } : { ok: false, error: 'この端末は登録されていないか、登録が無効になっています。先生に端末登録を依頼してください。', errorCode: 'DEVICE_ACCESS_DENIED' }),
    listAvailableTests: (p) => (!('deviceKey' in p) ? { ok: true, tests: [{ testId: 'T1', testName: '合成テスト' }] } : { ok: false, error: 'x', errorCode: 'DEVICE_ACCESS_DENIED' }),
    isAverageInputMember: (p) => (!('deviceKey' in p) ? { ok: true, isMember: false } : { ok: false, error: 'x', errorCode: 'DEVICE_ACCESS_DENIED' }),
    listStudentPrivateExams: (p) => (p.accessToken === PE_TOKEN ? { ok: true, displayName: '合成生徒', examYear: 2027, today: '2026-11-26', maxPrivateExams: 10, privateExams: [] } : { ok: false, error: 'pe denied', errorCode: 'PRIVATE_EXAM_ACCESS_DENIED' })
  }, extra || {});
}
async function search(sb, kw) {
  sb.document.getElementById('studentSearch').value = kw;
  sb.context.ScoreAppUi.onStudentSearchInput();
  await tick(8);
}

const HS = 'hs1_' + '7d'.repeat(32);
const HS2 = 'hs1_' + '7e'.repeat(32);
const STEPS = ['device', 'home', 'search', 'tests', 'private-exams', 'done'];
const activeStep = (sb) => { let r = null; STEPS.forEach((s) => { const el = sb.document.getElementById('step-' + s); if (el && el.classList.contains('active')) r = s; }); return r; };
function homeHandlers(extra) {
  return baseHandlers(Object.assign({
    verifyHomeAccess: (p) => (p.homeToken === HS && !('deviceKey' in p) ? { ok: true, student: { studentId: 'S0001', displayName: '合成生徒', grade: '中2' }, expiresAt: '2027-11-27T00:00:00.000Z' }
      : { ok: false, error: 'このリンクは使えません。先生から渡された最新のリンクで開いてください。', errorCode: 'HOME_ACCESS_DENIED' }),
    listAvailableTests: (p) => (p.homeToken === HS ? { ok: true, tests: [{ testId: 'T1', testName: '合成テスト' }] }
      : (!('deviceKey' in p) ? { ok: true, tests: [{ testId: 'T1', testName: '合成テスト' }] } : { ok: false, error: 'x', errorCode: p.homeToken ? 'HOME_ACCESS_DENIED' : 'DEVICE_ACCESS_DENIED' })),
    isAverageInputMember: (p) => (p.homeToken === HS || !('deviceKey' in p) ? { ok: true, isMember: false } : { ok: false, error: 'x', errorCode: p.homeToken ? 'HOME_ACCESS_DENIED' : 'DEVICE_ACCESS_DENIED' }),
    submitStudentScore: (p) => ({ ok: true, score: {}, feedback: [] }),
    getScoreHistory: (p) => (p.homeToken === HS || !('homeToken' in p) ? { ok: true, history: [] } : { ok: false, error: 'x', errorCode: 'HOME_ACCESS_DENIED' })
  }, extra || {}));
}
const homeCalls = (sb) => sb.fetchState.calls.filter((c) => c.action !== 'ping');

(async () => {
  // ---- U1: personal phone (unregistered) opens the home link
  {
    const sb = loadSandbox(homeHandlers(), { hash: '#hs=' + HS });
    check_(sb.context.location.hash === '', 'U1-1 #hs=のトークンは開いた直後にアドレスバーから消える');
    await tick(10);
    const v = sb.fetchState.calls.filter((c) => c.action === 'verifyHomeAccess');
    check_(v.length === 1 && v[0].method === 'POST' && v[0].payload.homeToken === HS && !('deviceKey' in v[0].payload) && v[0].url.indexOf('hs1_') === -1,
      'U1-2 リンクの確認はPOST本文のhomeTokenだけで送る（URLに載せない・端末キーなし）');
    check_(activeStep(sb) === 'tests' && sb.document.getElementById('testsStudentLabel').textContent === '合成生徒 さん', 'U1-3 未登録のスマホでも、本人のテスト一覧へ直接進む（名前検索なし）');
    // HOME-LINK-READ-ONLY (2026-11-29, spec change): the home link is view-only. Opening it loads no entry list (before:
    // listAvailableTests with homeToken) and asks nothing else than who the link is for.
    const doc = sb.document;
    check_(homeCalls(sb).map((c) => c.action).join(',') === 'verifyHomeAccess', 'U1-4 開いた直後に送るのはリンクの確認だけ（入力用のテスト一覧・学年平均担当の確認は送らない）');
    check_(doc.getElementById('homeReadOnlyNotice').hidden === false && doc.getElementById('scoreEntryBlock').hidden === true && doc.getElementById('testList').hidden === true &&
      doc.getElementById('testList').children.length === 0, 'U1-4b 「確認だけできます」の案内を出し、点数入力の見出し・テスト一覧は出さない');
    check_(['showAverageInputBtn', 'showGradeInputBtn', 'showPrivateExamsBtn'].every((id) => doc.getElementById(id).hidden === true) &&
      doc.getElementById('showScoreHistoryBtn').hidden === false, 'U1-4c 学年平均・内申点・私立受験校の入力ボタンは出さず、「これまでの結果を見る」は出す');
    check_(homeCalls(sb).every((c) => c.action !== 'searchScoreEntryStudents' && c.action !== 'getActiveStudents'), 'U1-5 名簿・名前検索は一度も呼ばない');
    check_(sb.document.getElementById('backToSearchBtn').hidden === true, 'U1-6 「生徒選択に戻る」は出さない');
    sb.context.ScoreAppUi.backToSearch();
    await tick(10);
    check_(activeStep(sb) === 'tests' && homeCalls(sb).every((c) => c.action !== 'searchScoreEntryStudents'), 'U1-7 戻る操作でも名前検索へ行かず、本人のテスト一覧に戻る');
    sb.context.ScoreAppUi.resetAll();
    await tick(10);
    check_(activeStep(sb) === 'tests', 'U1-8 保存後の「戻る」（resetAll）でも本人のテスト一覧に戻る');
    // HOME-LINK-READ-ONLY: while a home link is active, every non-view action is refused in api.js BEFORE anything is sent
    // (never sent without the token either, which would fall back to name selection on the normal URL).
    const c0 = sb.fetchState.calls.length;
    const refused = [];
    for (const [fn, a, p] of [['post', 'submitStudentScore', { studentId: 'S0001', testId: 'T1', english: '1' }], ['post', 'saveScoreRank', { studentId: 'S0001', testId: 'T1', englishRank: '1' }],
      ['post', 'saveGradeHistory', { studentId: 'S0001' }], ['post', 'saveSchoolGradeAverage', { studentId: 'S0001' }], ['read', 'listAvailableTests', { studentId: 'S0001' }],
      ['read', 'getGradeHistory', { studentId: 'S0001' }], ['read', 'isAverageInputMember', { studentId: 'S0001' }], ['read', 'getSchoolGradeAverage', { studentId: 'S0001' }],
      ['get', 'listAvailableTests', { studentId: 'S0001' }], ['get', 'getScoreHistory', { studentId: 'S0001' }]]) { // a GET never carries the link: even a view is refused
      refused.push(await sb.context.ScoreApi[fn](a, p));
    }
    check_(sb.fetchState.calls.length === c0 && refused.every((r) => r.ok === false && r.errorCode === 'HOME_READ_ONLY' && /確認だけ/.test(r.error)),
      'U1-9 家庭用リンクでは保存・入力用のactionを送らない（リンクなしでの送信にも切り替えない）');
    await sb.context.ScoreApi.read('searchScoreEntryStudents', { keyword: '合成' });
    check_(sb.fetchState.calls.length === c0 && sb.context.HomeAuth.isActive(), 'U1-10 家庭用リンクの対象外action（検索）も送らない（リンクは保持したまま）');
    const hv = await sb.context.ScoreApi.read('getScoreHistory', { studentId: 'S0001' });
    const hc = sb.fetchState.calls.filter((c) => c.action === 'getScoreHistory');
    check_(hv.ok === true && hc.length === 1 && hc[0].payload.homeToken === HS && !('deviceKey' in hc[0].payload), 'U1-10b 閲覧（これまでの結果）はhomeTokenで送る（端末キーなし）');
    check_(sb.storageLog.every((x) => x.indexOf('set:') !== 0) && Object.keys(sb.store).length === 0, 'U1-11 リンクは保存しない（localStorageに何も書かない）');
    check_(sb.consoleLog.every((m) => m.indexOf('hs1_') === -1), 'U1-12 リンクをconsoleに出さない');
    check_(sb.context.HomeAuth.getToken() === HS, 'U1-13 （前提）メモリ上にだけ保持している');
  }
  // ---- U2: a registered classroom tablet that opens a home link
  {
    const sb = loadSandbox(homeHandlers(), { hash: '#hs=' + HS, stored: KEY_A });
    await tick(10);
    const prot = sb.fetchState.calls.filter((c) => c.action !== 'ping');
    check_(activeStep(sb) === 'tests' && prot.length > 0 && prot.every((c) => !('deviceKey' in c.payload)), 'U2-1 登録済み端末で家庭用リンクを開いても端末キーは一緒に送らない');
    // SCORE-OPEN-NAME-SELECT (2026-11-28): the classroom device key was retired (spec change). A key stored by the old app is removed.
    check_(!(STORAGE_KEY in sb.store) && sb.fetchState.calls.every((c) => !('deviceKey' in c.payload)), 'U2-2 旧アプリが保存した端末キーは削除し、送らない');
  }
  // ---- U3: malformed link
  {
    const sb = loadSandbox(homeHandlers(), { hash: '#hs=hs1_short' });
    await tick(10);
    check_(sb.context.location.hash === '' && activeStep(sb) === 'home' && /使えません/.test(sb.document.getElementById('homeMessage').textContent), 'U3-1 形式不正のリンクは消して「使えません」と表示');
    check_(homeCalls(sb).length === 0, 'U3-2 形式不正のリンクではAPIを呼ばない');
  }
  // ---- U4: server refuses the link (revoked / reissued / expired)
  {
    const sb = loadSandbox(homeHandlers(), { hash: '#hs=' + HS2 });
    await tick(10);
    check_(activeStep(sb) === 'home' && /使えません/.test(sb.document.getElementById('homeMessage').textContent) && !sb.context.HomeAuth.isActive(), 'U4-1 サーバーが拒否したリンクは忘れ、「使えません」と表示');
    sb.context.ScoreAppUi.resetAll();
    await tick(10);
    // SCORE-OPEN-NAME-SELECT (2026-11-28): the classroom device key was retired (spec change). A refused link ends on its own screen.
    check_(activeStep(sb) === 'home' && homeCalls(sb).every((c) => c.action === 'verifyHomeAccess'), 'U4-2 拒否後もその画面で案内して終了（名前検索へ自動で切り替えない）');
  }
  // ---- U5: link revoked during the session
  {
    let revoked = false;
    const sb = loadSandbox(homeHandlers({
      getScoreHistory: (p) => (!revoked && p.homeToken === HS ? { ok: true, history: [] } : { ok: false, error: 'このリンクは使えません。', errorCode: 'HOME_ACCESS_DENIED' })
    }), { hash: '#hs=' + HS });
    await tick(10);
    check_(activeStep(sb) === 'tests', 'U5-0 （前提）本人のメニュー');
    revoked = true;
    sb.context.ScoreAppUi.showScoreHistory(); // HOME-LINK-READ-ONLY: the menu sends no entry list now, so a view is the next call
    await tick(10);
    check_(activeStep(sb) === 'home' && !sb.context.HomeAuth.isActive() && /使えません/.test(sb.document.getElementById('homeMessage').textContent),
      'U5-1 途中で失効されたら、次の通信でリンクを忘れて「使えません」画面になる');
  }
  // ---- U6: leaving the page / opening a B3 link in the same tab
  {
    const sb = loadSandbox(homeHandlers(), { hash: '#hs=' + HS });
    await tick(10);
    (sb.windowListeners.pagehide || []).forEach((fn) => fn());
    check_(!sb.context.HomeAuth.isActive(), 'U6-1 ページを離れると（pagehide）リンクを忘れる');
  }
  {
    const sb = loadSandbox(homeHandlers(), { hash: '#hs=' + HS });
    await tick(10);
    sb.context.location.hash = '#pe=' + PE_TOKEN;
    (sb.windowListeners.hashchange || []).forEach((fn) => fn());
    await tick(10);
    const pe = sb.fetchState.calls.filter((c) => c.action === 'listStudentPrivateExams');
    check_(!sb.context.HomeAuth.isActive() && activeStep(sb) === 'private-exams' && pe.length === 1 && !('homeToken' in pe[0].payload) && pe[0].payload.accessToken === PE_TOKEN,
      'U6-2 同じタブで私立受験校の専用リンクを開くと家庭用リンクは破棄し、B3 tokenだけで送る');
  }
  {
    const sb = loadSandbox(homeHandlers(), { stored: KEY_A });
    await tick(10);
    check_(activeStep(sb) === 'search' && !sb.context.HomeAuth.isActive(), 'U7-1 リンクなしの教室用ページ（登録済み）は名前検索から（旧S1キー保存済みのブラウザでも）');
    await search(sb, '合成');
    const sc = sb.fetchState.calls.filter((c) => c.action === 'searchScoreEntryStudents');
    // SCORE-OPEN-NAME-SELECT (2026-11-28): the classroom device key was retired (spec change). The normal URL sends no credential.
    check_(sc.length === 1 && !('deviceKey' in sc[0].payload) && !('homeToken' in sc[0].payload) && !(STORAGE_KEY in sb.store) && require('./classroom_test_env').verifySession(sc[0].payload.classroomSession, 'searchScoreEntryStudents'), 'U7-2 教室用ページの通信は教室の署名付きセッションだけ（旧端末キーもhomeTokenも送らない（旧キーは削除）');
    sb.document.getElementById('studentList').children[0].click();
    await tick(10);
    check_(activeStep(sb) === 'tests' && sb.document.getElementById('backToSearchBtn').hidden === false, 'U7-3 （回帰）教室端末では生徒を選ぶとテスト一覧へ進み、「生徒選択に戻る」を隠さない');
    sb.context.ScoreAppUi.backToSearch();
    // CLASSROOM-KEY (2026-11-29, spec change): 「利用終了・生徒切替」 also clears the previous person's search term and list.
    check_(activeStep(sb) === 'search' && sb.document.getElementById('studentSearch').value === '' && sb.document.getElementById('studentList').children.length === 0,
      'U7-4 （回帰）教室端末の「利用終了・生徒切替」は名前検索へ戻り、前の人の検索語・候補も消す');
    // HOME-LINK-READ-ONLY: the classroom page (name selection) keeps every entry part.
    const doc = sb.document;
    await search(sb, '合成');
    doc.getElementById('studentList').children[0].click();
    await tick(10);
    check_(doc.getElementById('homeReadOnlyNotice').hidden === true && doc.getElementById('scoreEntryBlock').hidden === false && doc.getElementById('testList').hidden === false &&
      doc.getElementById('testList').children.length === 1 && doc.getElementById('showGradeInputBtn').hidden === false &&
      sb.fetchState.calls.some((c) => c.action === 'listAvailableTests' && !('homeToken' in c.payload)), 'U7-5 （回帰）通常URLは案内を出さず、テスト一覧・内申点入力をこれまでどおり出す');
    const subByName = await sb.context.ScoreApi.post('submitStudentScore', { studentId: 'S0001', testId: 'T1', english: '1' });
    const scByName = sb.fetchState.calls.filter((c) => c.action === 'submitStudentScore');
    check_(subByName.ok === true && scByName.length === 1 && !('homeToken' in scByName[0].payload), 'U7-6 （回帰）通常URLの点数保存はこれまでどおり送る（リンクなし）');
  }
  {
    const html = fs.readFileSync(path.join(PUBLIC_DIR, 'index.html'), 'utf8');
    check_(/<div id="step-home" class="step( active)?">/.test(html) && /id="homeMessage"/.test(html) && /id="backToSearchBtn"/.test(html), 'U8-1 index.htmlに家庭用リンク画面と「生徒選択に戻る」のidがある');
    const da = fs.readFileSync(path.join(PUBLIC_DIR, 'device-auth.js'), 'utf8');
    const homePart = da.slice(da.indexOf('window.HomeAuth'));
    check_(homePart.length > 100 && !/localStorage|sessionStorage|document\.cookie|console\./.test(homePart.replace(/\/\/.*$/gm, '')), 'U8-2 HomeAuthはストレージ・cookie・consoleを使わない（メモリのみ）');
  }
  console.log('=== home_access_ui_test.js: PASS=' + pass + ' FAIL=' + fail + ' ===');
  process.exit(fail === 0 ? 0 : 1);
})().catch((e) => { console.error(e); process.exit(1); });
