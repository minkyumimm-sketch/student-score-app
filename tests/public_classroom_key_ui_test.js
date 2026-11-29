// CLASSROOM-KEY / STUDENT-LINK-ENTRY (2026-11-29): the classroom entry page (classroom/) with the shared classroom key and
// signed sessions (classroom-auth.js / api.js / app.js), the root page as the notice + student links, the student link
// permission (entry / view), stale responses after a switch, and a link opened in a classroom tab.
// Harness copied from tests/public_open_access_ui_test.js (fake DOM from the real index.html, real scripts in node:vm),
// plus tests/classroom_test_env.js (in-memory IndexedDB, HMAC with node crypto). Synthetic key, device, links only.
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

// ===== fetch mock (records url, method, body). A handler may return a Promise for a later reply. =====
function makeJsonResponse_(obj) {
  const text = typeof obj === 'string' ? obj : JSON.stringify(obj);
  return { status: 200, ok: true, redirected: false, url: 'https://script.google.com/macros/s/fake/exec', headers: { get: () => 'application/json' }, text: () => Promise.resolve(text) };
}
function makeFetchMock(state) {
  return function (url, opts) {
    const method = (opts && opts.method) || 'GET';
    const payload = method === 'POST' ? JSON.parse(opts.body) : {};
    state.calls.push({ url: String(url), method, action: payload.action, payload });
    const h = state.handlers[payload.action];
    if (!h) return Promise.resolve(makeJsonResponse_({ ok: false, error: 'mock: action not registered: ' + payload.action }));
    const out = h(payload, state.calls.filter((c) => c.action === payload.action).length);
    if (out && typeof out.then === 'function') return out.then((v) => (v && v.__networkError ? Promise.reject(new Error('Failed to fetch')) : makeJsonResponse_(v)));
    if (out && out.__networkError) return Promise.reject(new Error('Failed to fetch'));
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
function tick(n) { let p = Promise.resolve(); for (let i = 0; i < (n || 8); i++) p = p.then(() => new Promise((r) => setImmediate(r))); return p; }
function deferred() { let resolve; const promise = new Promise((r) => { resolve = r; }); return { promise, resolve }; }

const KEY_A = 'dv1_' + '0a'.repeat(32);
const HS = 'hs1_' + '7d'.repeat(32);
const PE_TOKEN = 'pe1_' + '9c'.repeat(32);
const STORAGE_KEY = 'scoreApp.deviceKey.v1';
const STU_A = { studentId: 'S9001', displayName: '合成生徒A', grade: '中2' };
const STU_B = { studentId: 'S9002', displayName: '合成生徒B', grade: '中3' };

function loadSandbox(handlers, opts) {
  const o = opts || {};
  const document_ = buildDocumentStub(fs.readFileSync(path.join(PUBLIC_DIR, 'index.html'), 'utf8'));
  const fetchState = { handlers: handlers || {}, calls: [] };
  const timers = makeFastTimers();
  const consoleLog = [];
  const rec = (k) => function () { consoleLog.push(k + ':' + Array.prototype.map.call(arguments, (a) => { try { return typeof a === 'string' ? a : JSON.stringify(a); } catch (e) { return String(a); } }).join(' ')); };
  const store = Object.assign({}, o.stored === undefined ? {} : { [STORAGE_KEY]: o.stored });
  const storageLog = [];
  const localStorage = { getItem: (k) => { storageLog.push('get:' + k); return Object.prototype.hasOwnProperty.call(store, k) ? store[k] : null; },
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
    confirm: () => true,
    localStorage: localStorage
  };
  // CLASSROOM-KEY (2026-11-29): classroom page of a registered browser by default (tests/classroom_test_env.js).
  const cenv = require('./classroom_test_env').install(sandbox, o.classroomEnv);
  sandbox.window = sandbox;
  const context = vm.createContext(sandbox);
  // CLASSROOM-SITE: o.rootFiles = exactly the scripts of the real root index.html (no classroom-auth.js).
  (o.rootFiles ? ['config.js', 'device-auth.js', 'api.js', 'history-view.js', 'app.js'] : ['config.js', 'device-auth.js', 'classroom-auth.js', 'api.js', 'history-view.js', 'app.js'])
    .forEach((f) => vm.runInContext(fs.readFileSync(path.join(PUBLIC_DIR, f), 'utf8'), context, { filename: f }));
  return { context, document: document_, fetchState, consoleLog, store, storageLog, windowListeners, cenv, location };
}
const STEPS = ['moved', 'classroom-register', 'device', 'home', 'search', 'tests', 'score', 'confirm', 'done', 'score-history', 'score-history-detail',
  'avg-tests', 'avg-form', 'avg-confirm', 'avg-done', 'grade-select', 'grade-form', 'grade-confirm', 'grade-done', 'private-exams', 'target-schools'];
const activeStep = (sb) => { let r = null; STEPS.forEach((s) => { const el = sb.document.getElementById('step-' + s); if (el && el.classList.contains('active')) r = s; }); return r; };
const el = (sb, id) => sb.document.getElementById(id);
const calls = (sb, action) => sb.fetchState.calls.filter((c) => c.action === action);
function flatten(node) {
  if (!node) return '';
  return [node.textContent || ''].concat((node.children || []).map(flatten)).join(' ');
}
// 表の各行（view-row）を「教科|値|値|値」の文字列にする
function rows(node) {
  const out = [];
  (function walk(n) {
    if (!n) return;
    if (/\bview-row\b/.test(n.className || '')) out.push(n.children.map((c) => c.textContent).join('|'));
    (n.children || []).forEach(walk);
  })(node);
  return out;
}

const HISTORY = [
  { test_id: 'T2', test_name: '合成2学期中間', english: 80, math: 0, science: 55, social: 61, japanese: 70, five_subject_total: 266,
    english_rank: null, math_rank: null, science_rank: null, social_rank: null, japanese_rank: null, total_rank: null },
  { test_id: 'T1', test_name: '合成1学期期末', english: 60, math: 50, science: null, social: 40, japanese: 45, five_subject_total: null,
    english_rank: null, math_rank: null, science_rank: null, social_rank: null, japanese_rank: null, total_rank: null }
];
function fact(gap) { return gap === null ? { current_comparable: false, current_incomparable_reason: 'AVERAGE_MISSING', current_gap: null, comparable: false } : { current_comparable: true, current_gap: gap, comparable: false }; }
const RG_T2 = { current_test_id: 'T2', subjects: { english: fact(12.4), math: fact(-50.5), science: fact(0), social: fact(null), japanese: fact(-3) }, five_subject: fact(null) };
const RG_T1_NONE = { current_test_id: 'T1', subjects: { english: fact(null), math: fact(null), science: fact(null), social: fact(null), japanese: fact(null) }, five_subject: fact(null) };
function grade(year, gradeLevel, term, subjects, status) {
  const s = Object.assign({ japanese: null, social: null, math: null, science: null, music: null, art: null, pe: null, tech_home: null, english: null }, subjects);
  return { studentId: 'S9001', year, grade: gradeLevel, term, subjects: s, confirmationStatus: status || 'confirmed', revision: 1, updatedAt: '2026-10-01T00:00:00.000Z', sonNaishin: null, kansanNaishin: null, referenceScore300: null };
}
// SCORE-SCHOOL-AVERAGE-VIEW: registered averages from listStudentSchoolAverages (synthetic). 2026-11-29: the server lists
// only tests with the student's own score (the former unscored T5 entry was removed from this fixture).
const SCHOOL_AVERAGES = [
  { test_id: 'T2', test_name: '合成2学期中間', has_own_score: true, status: 'OK', average: { english: 67.6, math: 50.5, science: 55, social: null, japanese: 73, five_subject_total: null } },
  { test_id: 'T1', test_name: '合成1学期期末', has_own_score: true, status: 'NOT_REGISTERED', average: null },
  { test_id: 'T0', test_name: '合成前年度テスト', has_own_score: true, status: 'UNRESOLVED', average: null }
];
const ALL3 = { japanese: 3, social: 3, math: 3, science: 3, music: 3, art: 3, pe: 3, tech_home: 3, english: 3 };
const GRADE_HISTORY = [
  grade(2026, '中3', '仮評定', Object.assign({}, ALL3, { math: 5 })),
  grade(2026, '中2', '後期', Object.assign({}, ALL3, { math: 4, english: 4 }), 'unconfirmed'),
  grade(2026, '中2', '前期', ALL3),
  grade(2025, '中1', '前期', { japanese: 4, social: 2, math: 3, science: 3, english: null })
];

function handlers(extra) {
  return Object.assign({
    ping: () => ({ ok: true }),
    searchScoreEntryStudents: (p) => (!('deviceKey' in p) ? { ok: true, students: [STU_A, STU_B] } : { ok: false, error: 'x', errorCode: 'DEVICE_ACCESS_DENIED' }),
    listAvailableTests: (p) => (!('deviceKey' in p) || p.homeToken === HS ? { ok: true, tests: [{ testId: 'T3', testName: '合成期末' }] } : { ok: false, error: 'x', errorCode: p.homeToken ? 'HOME_ACCESS_DENIED' : 'DEVICE_ACCESS_DENIED' }),
    isAverageInputMember: (p) => ({ ok: true, isMember: true }),
    submitStudentScore: () => ({ ok: true, score: {}, feedback: [{ text: '英語が前回より5点UP' }] }),
    getScoreHistory: () => ({ ok: true, history: HISTORY }),
    getScoreFeedback: () => ({ ok: true, feedback: [] }),
    getRelativeGrowth: (p) => ({ ok: true, relativeGrowth: p.testId === 'T2' ? RG_T2 : RG_T1_NONE }),
    listGradeHistory: () => ({ ok: true, history: GRADE_HISTORY }),
    listStudentSchoolAverages: () => ({ ok: true, tests: SCHOOL_AVERAGES }),
    getGradeHistory: () => ({ ok: true, record: null }),
    saveGradeHistory: () => ({ ok: true, record: grade(2026, '中2', '後期', ALL3) }),
    listAverageInputTests: () => ({ ok: true, tests: [{ testId: 'T3', testName: '合成期末' }] }),
    getSchoolGradeAverage: () => ({ ok: true, average: null }),
    saveSchoolGradeAverage: () => ({ ok: true, average: {} }),
    verifyHomeAccess: (p) => (p.homeToken === HS ? { ok: true, student: { studentId: 'S9001', displayName: '合成生徒A', grade: '中2' }, expiresAt: '2027-11-27T00:00:00.000Z' } : { ok: false, error: 'x', errorCode: 'HOME_ACCESS_DENIED' }),
    listStudentPrivateExams: (p) => (p.accessToken === PE_TOKEN ? { ok: true, displayName: '合成生徒B', examYear: 2027, today: '2026-11-28', maxPrivateExams: 10, privateExams: [], entryState: 'open' } : { ok: false, error: 'pe', errorCode: 'PRIVATE_EXAM_ACCESS_DENIED' })
  }, extra || {});
}
// ===== CLASSROOM-KEY / STUDENT-LINK-ENTRY tests =====
const { verifySession, SYNTHETIC_DEVICE, makeIndexedDb } = require('./classroom_test_env');
const KEY = 'ABCDE-FGHJK'; // synthetic
const NEW_DEVICE = { id: 'cd1_' + 'c4'.repeat(16), secret: '9e'.repeat(32) };
const HS_ENTRY = 'hs1_' + 'e1'.repeat(32);
const HS_VIEW = 'hs1_' + 'f2'.repeat(32);
const fire = (sb, type) => (sb.windowListeners[type] || []).forEach((f) => f());
const lastPayload = (sb, action) => { const c = calls(sb, action); return c.length ? c[c.length - 1].payload : null; };
async function search(sb, kw) {
  el(sb, 'studentSearch').value = kw || '合成';
  sb.context.ScoreAppUi.onStudentSearchInput();
  await tick(12);
}
const students = [{ studentId: 'S9001', displayName: '合成生徒A', grade: '中2' }, { studentId: 'S9002', displayName: '合成生徒B', grade: '中3' }];
function classroomHandlers(extra) {
  return Object.assign({
    ping: () => ({ ok: true, type: 'post-ping' }),
    registerClassroom: (p) => (p.classroomKey === KEY.replace('-', '') ? { ok: true, device: { id: NEW_DEVICE.id, secret: NEW_DEVICE.secret }, serverTime: Date.now() }
      : { ok: false, error: '教室用キーが違います。先生に確認してください。', errorCode: 'CLASSROOM_KEY_INVALID' }),
    searchScoreEntryStudents: () => ({ ok: true, students: students }),
    listAvailableTests: () => ({ ok: true, tests: [{ testId: 'T3', testName: '合成期末' }] }),
    isAverageInputMember: () => ({ ok: true, isMember: false }),
    getScoreHistory: () => ({ ok: true, history: [] }),
    submitStudentScore: () => ({ ok: true, total: 300, feedback: [], relativeGrowth: null }),
    verifyHomeAccess: (p) => (p.homeToken === HS_ENTRY ? { ok: true, student: students[0], expiresAt: '2027-11-30T00:00:00.000Z', access: 'entry' }
      : (p.homeToken === HS_VIEW ? { ok: true, student: students[1], expiresAt: '2027-11-30T00:00:00.000Z', access: 'view' }
        : { ok: false, error: 'このリンクは使えません。', errorCode: 'HOME_ACCESS_DENIED' }))
  }, extra || {});
}
const credFields = (p) => ['classroomSession', 'homeToken', 'accessToken', 'classroomKey', 'deviceKey'].filter((k) => Object.prototype.hasOwnProperty.call(p, k));

(async () => {
  // ---- C1: root page (the URL already given out) without a link: a notice only
  {
    const sb = loadSandbox(classroomHandlers(), { classroomEnv: { page: 'link' } });
    await tick(8);
    check_(activeStep(sb) === 'moved' && !el(sb, 'step-moved').hidden, 'C1-1 旧URL（ルート）をリンクなしで開くと案内だけ（名前検索・登録画面を出さない）');
    const r = await sb.context.ScoreApi.read('searchScoreEntryStudents', { keyword: '合成' });
    const reg = await sb.context.ScoreApi.post('registerClassroom', { classroomKey: KEY });
    check_(r.errorCode === 'LINK_REQUIRED' && reg.errorCode === 'LINK_REQUIRED' && sb.fetchState.calls.every((c) => c.action === 'ping' || c.method === 'GET'),
      'C1-2 ルートでは名前検索・教室登録を送らない（ping以外の通信0）');
    check_(sb.cenv.idb.log.length === 0, 'C1-3 ルートは教室の登録情報（IndexedDB）を読まない');
  }

  // ---- C2: classroom page, unregistered browser -> registration by the teacher
  const browser = makeIndexedDb(); // one browser, reused for the restart below
  {
    const sb = loadSandbox(classroomHandlers(), { classroomEnv: { idb: browser } });
    await tick(8);
    check_(activeStep(sb) === 'classroom-register', 'C2-1 未登録のブラウザで教室用ページを開くと登録画面');
    const sent0 = sb.fetchState.calls.length;
    el(sb, 'classroomKeyInput').value = 'ABCDE-FGHJ0';
    sb.context.ScoreAppUi.registerClassroom();
    await tick(6);
    check_(sb.fetchState.calls.length === sent0 && /10文字/.test(el(sb, 'classroomRegisterMessage').textContent) && el(sb, 'classroomKeyInput').value === '',
      'C2-2 形式の違うキーは送らずに案内（入力欄はすぐ空にする）');
    el(sb, 'classroomKeyInput').value = 'abcde fghjk';
    sb.context.ScoreAppUi.registerClassroom();
    check_(el(sb, 'classroomKeyInput').value === '', 'C2-3 送信と同時に入力欄からキーを消す');
    await tick(10);
    check_(activeStep(sb) === 'search', 'C2-4 正しいキー（小文字・区切り入り）で登録すると名前検索へ');
    const regCalls = calls(sb, 'registerClassroom');
    check_(regCalls.length === 1 && regCalls[0].payload.classroomKey === 'ABCDEFGHJK' && credFields(regCalls[0].payload).join(',') === 'classroomKey', 'C2-5 キーは登録の1回だけ、それ以外の資格情報なしで送る');
    const stored = browser.dbs.get('scoreAppClassroom').get('kv').get('device-v1');
    const storedText = JSON.stringify(stored);
    check_(stored && stored.id === NEW_DEVICE.id && stored.key.type === 'secret' && stored.key.extractable === false && storedText.indexOf(NEW_DEVICE.secret) === -1 &&
      storedText.indexOf('ABCDE') === -1 && Object.keys(stored).sort().join(',') === 'id,key,offset,registeredAt',
      'C2-6 保存するのは端末IDと取り出せない署名鍵だけ（秘密値・キーの平文は保存しない）');
    check_(sb.storageLog.every((m) => m.indexOf('set:') !== 0), 'C2-7 localStorageには何も書かない');
    await search(sb, '合成');
    const sp = lastPayload(sb, 'searchScoreEntryStudents');
    check_(!!sp && credFields(sp).join(',') === 'classroomSession' && verifySession(sp, 'searchScoreEntryStudents', NEW_DEVICE),
      'C2-8 名前検索は登録した端末の署名付きセッションだけで送る（キーは再送しない）');
    const leaked = sb.fetchState.calls.filter((c) => c.action !== 'registerClassroom').some((c) => JSON.stringify(c.payload).indexOf('ABCDEFGHJK') !== -1 || JSON.stringify(c.payload).indexOf(NEW_DEVICE.secret) !== -1);
    check_(!leaked && sb.consoleLog.every((m) => m.indexOf('ABCDE') === -1 && m.indexOf(NEW_DEVICE.secret) === -1), 'C2-9 以後の通信・consoleにキー・秘密値が出ない');
  }

  // ---- C2b: the server does not know registerClassroom yet (old GAS during the switch-over)
  {
    const sb = loadSandbox(classroomHandlers({ registerClassroom: () => ({ ok: false, error: 'unknown action' }) }), { classroomEnv: { classroom: false } });
    await tick(8);
    el(sb, 'classroomKeyInput').value = KEY;
    sb.context.ScoreAppUi.registerClassroom();
    await tick(10);
    check_(activeStep(sb) === 'classroom-register' && /まだ使えません/.test(el(sb, 'classroomRegisterMessage').textContent) && !sb.context.ClassroomAuth.isRegistered(),
      'C2b 切替前の旧サーバーでは登録できないと案内する（「unknown action」をそのまま出さない）');
  }

  // ---- C3: restart the browser: still registered
  {
    const sb = loadSandbox(classroomHandlers(), { classroomEnv: { idb: browser } });
    await tick(8);
    check_(activeStep(sb) === 'search' && calls(sb, 'registerClassroom').length === 0, 'C3-1 ブラウザを閉じて開き直しても登録が続く（再入力なしで名前検索）');
    await search(sb);
    el(sb, 'studentList').children[0].click();
    await tick(10);
    const lp = lastPayload(sb, 'listAvailableTests');
    check_(activeStep(sb) === 'tests' && verifySession(lp, 'listAvailableTests', NEW_DEVICE) && credFields(lp).join(',') === 'classroomSession', 'C3-2 生徒を選ぶとその生徒のメニュー（署名付き）');
    sb.context.ScoreAppUi.backToSearch();
    check_(activeStep(sb) === 'search' && el(sb, 'studentSearch').value === '' && el(sb, 'studentList').children.length === 0 && el(sb, 'testList').innerHTML === '',
      'C3-3 「利用終了・生徒切替」で前の生徒の画面・検索語を消し、登録は残す（名前検索に戻る）');
  }

  // ---- C4: key reissued / revoked -> the next request is refused, the registration is forgotten
  {
    const sb = loadSandbox(classroomHandlers({ searchScoreEntryStudents: () => ({ ok: false, error: 'この端末は教室用の登録がないか、登録が無効になりました。', errorCode: 'CLASSROOM_DENIED' }) }), { classroomEnv: {} });
    await tick(8);
    await search(sb);
    await tick(6);
    check_(activeStep(sb) === 'classroom-register' && /無効になりました/.test(el(sb, 'classroomRegisterMessage').textContent), 'C4-1 キーの更新・失効後は次の通信で拒否され、登録画面に戻る');
    check_(!sb.cenv.idb.dbs.get('scoreAppClassroom').get('kv').has('device-v1') && !sb.context.ClassroomAuth.isRegistered(), 'C4-2 拒否された登録はブラウザから消す');
    const before = sb.fetchState.calls.length;
    const r = await sb.context.ScoreApi.read('getScoreHistory', { studentId: 'S9001' });
    check_(r.errorCode === 'CLASSROOM_NOT_REGISTERED' && sb.fetchState.calls.length === before, 'C4-3 登録がなくなった後は成績の要求を送らない');
  }

  // ---- C5: clock error: a read is retried once with the corrected time, a save is never resent
  {
    let n = 0;
    const sb = loadSandbox(classroomHandlers({
      getScoreHistory: () => (++n === 1 ? { ok: false, error: '端末の時刻がずれていたため、補正しました。', errorCode: 'CLASSROOM_CLOCK', serverTime: Date.now() + 3600000 } : { ok: true, history: [] }),
      submitStudentScore: () => ({ ok: false, error: '端末の時刻がずれていたため、補正しました。もう一度操作してください。', errorCode: 'CLASSROOM_CLOCK', serverTime: Date.now() + 3600000 })
    }), { classroomEnv: {} });
    await tick(8);
    const r = await sb.context.ScoreApi.read('getScoreHistory', { studentId: 'S9001' });
    const hc = calls(sb, 'getScoreHistory');
    check_(r.ok === true && hc.length === 2 && hc[1].payload.classroomSession.ts - Date.now() > 3500000, 'C5-1 読み取りは時刻を補正して1回だけ再送');
    const s = await sb.context.ScoreApi.post('submitStudentScore', { studentId: 'S9001', testId: 'T3' });
    check_(s.ok === false && s.errorCode === 'CLASSROOM_CLOCK' && calls(sb, 'submitStudentScore').length === 1 && /もう一度/.test(s.error), 'C5-2 保存は自動で再送しない（もう一度押してもらう）');
  }

  // ---- C6: a late answer of the previous student never updates the next screen; a retry is not sent after a switch
  {
    const d = deferred();
    let histCalls = 0;
    const sb = loadSandbox(classroomHandlers({ getScoreHistory: () => { histCalls++; return d.promise; } }), { classroomEnv: {} });
    await tick(8);
    let settled = false;
    sb.context.ScoreApi.read('getScoreHistory', { studentId: 'S9001' }).then(() => { settled = true; });
    await tick(4);
    sb.context.ScoreAppUi.resetAll();
    d.resolve({ ok: true, history: [{ test_id: 'T1', test_name: '前の生徒のテスト', english: 99 }] });
    await tick(10);
    check_(settled === false && el(sb, 'historyList').children.length === 0, 'C6-1 生徒切替の前に始まった要求の応答は画面へ渡さない');
    const first = deferred();
    let attempts = 0;
    const sb2 = loadSandbox(classroomHandlers({ getScoreHistory: () => { attempts++; return attempts === 1 ? first.promise.then(() => ({ __networkError: true })) : { ok: true, history: [] }; } }), { classroomEnv: {} });
    await tick(8);
    sb2.context.ScoreApi.read('getScoreHistory', { studentId: 'S9001' });
    await tick(6);
    const sentFirst = attempts === 1;
    first.resolve(); // the first attempt fails (network) -> a retry would follow after the delay
    sb2.context.ScoreAppUi.resetAll(); // the student is switched before the retry
    await tick(20);
    check_(sentFirst && attempts === 1, 'C6-2 閲覧の自動再試行の待ち中に生徒を切り替えると、再試行を送らない');
    const d3 = deferred();
    const sb3 = loadSandbox(classroomHandlers({ searchScoreEntryStudents: () => d3.promise }), { classroomEnv: {} });
    await tick(8);
    sb3.context.ScoreApi.read('searchScoreEntryStudents', { keyword: '合成' });
    sb3.context.ScoreAppUi.resetAll();
    d3.resolve({ ok: false, error: '無効', errorCode: 'CLASSROOM_DENIED' });
    await tick(10);
    check_(sb3.context.ClassroomAuth.isRegistered() && activeStep(sb3) === 'search', 'C6-3 切替前の要求の拒否通知では、今の画面・登録を変えない');
  }

  // ---- C7: a student link opened in a classroom tab uses only the link's rights
  {
    const sb = loadSandbox(classroomHandlers({ getScoreHistory: (p) => (p.homeToken ? { ok: false, error: 'このリンクは使えません。', errorCode: 'HOME_ACCESS_DENIED' } : { ok: true, history: [] }) }), { classroomEnv: {} });
    await tick(8);
    check_(activeStep(sb) === 'search', 'C7-0 （前提）登録済みの教室タブ');
    sb.location.hash = '#hs=' + HS_VIEW;
    fire(sb, 'hashchange');
    await tick(10);
    check_(activeStep(sb) === 'tests' && el(sb, 'homeReadOnlyNotice').hidden === false, 'C7-1 教室タブで閲覧リンクを開くと、そのリンクの閲覧画面');
    const nonLink = sb.fetchState.calls.filter((c) => c.method === 'POST' && c.action !== 'ping' && c.action !== 'searchScoreEntryStudents').filter((c) => credFields(c.payload).join(',') !== 'homeToken');
    check_(nonLink.length === 0, 'C7-2 リンクを開いた後の通信はすべて生徒リンクだけ（教室の署名を付けない・混ぜない）');
    sb.context.ScoreAppUi.showScoreHistory();
    await tick(10);
    check_(activeStep(sb) === 'home' && !sb.context.HomeAuth.isActive() && el(sb, 'classroomReturnBtn').hidden === false, 'C7-3 リンクが無効になるとその場で案内し、教室用の画面に戻るボタンを出す');
    const c0 = sb.fetchState.calls.length;
    const r = await sb.context.ScoreApi.read('searchScoreEntryStudents', { keyword: '合成' });
    sb.context.ScoreAppUi.resetAll();
    check_(r.errorCode === 'LINK_REQUIRED' && sb.fetchState.calls.length === c0 && activeStep(sb) === 'home', 'C7-4 そのタブは教室の登録で自動復帰しない（名前検索を送らない）');
    const tabStorage = sb.context.sessionStorage;
    const sbReload = loadSandbox(classroomHandlers(), { classroomEnv: { idb: sb.cenv.idb, sessionStorage: tabStorage } });
    await tick(8);
    check_(activeStep(sbReload) === 'home' && el(sbReload, 'classroomReturnBtn').hidden === false && calls(sbReload, 'searchScoreEntryStudents').length === 0, 'C7-5 再読込しても教室画面へ自動で戻らず案内する');
    let replaced = null;
    sbReload.location.replace = (u) => { replaced = u; };
    sbReload.context.ScoreAppUi.returnToClassroom();
    check_(replaced === sbReload.location.pathname && tabStorage.getItem('scoreApp.linkTab.v1') === null, 'C7-6 講師が「教室用の画面に戻る」を押すと、リンクなしで開き直す');
    const sbBack = loadSandbox(classroomHandlers(), { classroomEnv: { idb: sb.cenv.idb, sessionStorage: tabStorage } });
    await tick(8);
    check_(activeStep(sbBack) === 'search', 'C7-7 開き直すと教室の名前検索に戻る');
  }

  // ---- C8: student link permission: entry link shows the entry menu, view link does not
  {
    const sb = loadSandbox(classroomHandlers(), { hash: '#hs=' + HS_ENTRY, classroomEnv: { page: 'link' } });
    await tick(12);
    const lp = lastPayload(sb, 'listAvailableTests');
    check_(activeStep(sb) === 'tests' && el(sb, 'homeEntryNotice').hidden === false && el(sb, 'homeReadOnlyNotice').hidden === true && el(sb, 'scoreEntryBlock').hidden === false &&
      !!lp && credFields(lp).join(',') === 'homeToken' && lp.homeToken === HS_ENTRY, 'C8-1 入力・閲覧可のリンクでは入力メニュー（入力用の一覧もリンクだけで送る）');
    check_(el(sb, 'backToSearchBtn').hidden === true && el(sb, 'showPrivateExamsBtn').hidden === true, 'C8-2 入力可のリンクでも名前検索・私立受験校（B3）の導線は出さない');
    const sp = await sb.context.ScoreApi.post('submitStudentScore', { studentId: 'S9001', testId: 'T3', english: '1' });
    const s = lastPayload(sb, 'submitStudentScore');
    check_(sp.ok === true && credFields(s).join(',') === 'homeToken', 'C8-3 保存は生徒リンクだけで送る（教室の資格情報なし）');
    const refused = await sb.context.ScoreApi.read('searchScoreEntryStudents', { keyword: '合成' });
    check_(refused.ok === false && refused.errorCode === 'HOME_READ_ONLY' && calls(sb, 'searchScoreEntryStudents').length === 0, 'C8-4 入力可のリンクでも名前検索は送らない');
    const sbv = loadSandbox(classroomHandlers(), { hash: '#hs=' + HS_VIEW, classroomEnv: { page: 'link' } });
    await tick(12);
    const w = await sbv.context.ScoreApi.post('submitStudentScore', { studentId: 'S9002', testId: 'T3' });
    check_(el(sbv, 'homeReadOnlyNotice').hidden === false && el(sbv, 'scoreEntryBlock').hidden === true && w.errorCode === 'HOME_READ_ONLY' && calls(sbv, 'submitStudentScore').length === 0,
      'C8-5 閲覧のみのリンクは従来どおり確認だけ（入力を送らない）');
    const sbOld = loadSandbox(classroomHandlers({ verifyHomeAccess: () => ({ ok: true, student: students[0], expiresAt: '2027-11-30T00:00:00.000Z' }) }), { hash: '#hs=' + HS_ENTRY, classroomEnv: { page: 'link' } });
    await tick(12);
    check_(sbOld.context.HomeAuth.getAccess() === 'view' && el(sbOld, 'homeReadOnlyNotice').hidden === false, 'C8-6 権限を返さない旧サーバーでは閲覧のみとして扱う');
    // history detail: blank ranks can be filled with an entry link (classroom rules), never with a view link
    const H1 = [{ test_id: 'T1', test_name: '合成1学期期末', english: 60, math: 50, science: 40, social: 30, japanese: 20, five_subject_total: 200,
      english_rank: 12, math_rank: null, science_rank: null, social_rank: null, japanese_rank: null, total_rank: null }];
    const histHandlers = { getScoreHistory: () => ({ ok: true, history: H1 }), getScoreFeedback: () => ({ ok: true, feedback: [] }),
      getRelativeGrowth: () => ({ ok: true, relativeGrowth: null }), listGradeHistory: () => ({ ok: true, history: [] }), listStudentSchoolAverages: () => ({ ok: true, tests: [] }) };
    const openDetail = async (link) => {
      const s = loadSandbox(classroomHandlers(histHandlers), { hash: '#hs=' + link, classroomEnv: { page: 'link' } });
      await tick(12);
      s.context.ScoreAppUi.showScoreHistory();
      await tick(12);
      el(s, 'historyList').children[0].click();
      await tick(12);
      return s;
    };
    const se = await openDetail(HS_ENTRY);
    check_(el(se, 'saveHistoryRankBtn').hidden === false && el(se, 'hdr_math').disabled === false && el(se, 'hdr_english').disabled === true,
      'C8-7 入力可のリンクでは結果詳細で空欄の順位を入力できる（登録済みの順位はロック・教室と同じ）');
    const sv2 = await openDetail(HS_VIEW);
    check_(el(sv2, 'saveHistoryRankBtn').hidden === true && el(sv2, 'hdr_math').disabled === true, 'C8-8 閲覧のみのリンクでは順位を表示だけ');
  }

  // ---- C10: STALE-SAVE-GUARD / SIGNED-BODY: the screens present the permission they were shown; the signed body = what runs
  {
    const GR = { studentId: 'S9001', year: 2026, grade: '中2', term: '前期', subjects: { japanese: 3, social: 3, math: 3, science: 3, music: 3, art: 3, pe: 3, tech_home: 3, english: 3 },
      confirmationStatus: 'unconfirmed', revision: 2, updatedAt: '2026-11-01T00:00:00.000Z', sonNaishin: 27, kansanNaishin: 39, referenceScore300: 180 };
    const H = [{ test_id: 'T1', test_name: '合成1学期期末', english: 60, math: 50, science: 40, social: 30, japanese: 20, five_subject_total: 200,
      english_rank: 12, math_rank: 10, science_rank: 9, social_rank: 8, japanese_rank: 7, total_rank: 6, edit_granted: true, edit_granted_at: 'G-RANK' }];
    const sb = loadSandbox(classroomHandlers({
      listAvailableTests: () => ({ ok: true, tests: [{ testId: 'T3', testName: '合成期末', resubmit: true, grantedAt: 'G-SCORE' }] }),
      getScoreHistory: () => ({ ok: true, history: H }), getScoreFeedback: () => ({ ok: true, feedback: [] }), getRelativeGrowth: () => ({ ok: true, relativeGrowth: null }),
      listGradeHistory: () => ({ ok: true, history: [] }), listStudentSchoolAverages: () => ({ ok: true, tests: [] }),
      saveScoreRank: () => ({ ok: true, history: H[0] }),
      getGradeHistory: () => ({ ok: true, record: GR, editGranted: true, editGrantedAt: 'G-GRADE' }),
      saveGradeHistory: (p) => ({ ok: true, record: Object.assign({}, GR, { revision: 3, subjects: p.subjects }) })
    }), { classroomEnv: {} });
    await tick(8);
    await search(sb);
    el(sb, 'studentList').children[0].click();
    await tick(10);
    el(sb, 'testList').children[0].click();
    ['english', 'math', 'science', 'social', 'japanese'].forEach((k) => { el(sb, 's_' + k).value = '50'; });
    sb.context.ScoreAppUi.goToConfirm();
    sb.context.ScoreAppUi.submitScore();
    await tick(10);
    const sp = lastPayload(sb, 'submitStudentScore');
    const inner = sp && JSON.parse(sp.signed);
    check_(!!sp && sp.editGrantedAt === 'G-SCORE' && inner.editGrantedAt === 'G-SCORE' && inner.studentId === 'S9001' && inner.testId === 'T3' && inner.english === '50' &&
      verifySession(sp, 'submitStudentScore'), 'C10-1 先生の許可で修正する保存は、見せられた許可（grantedAt）を署名した内容に含めて送る');
    sb.context.ScoreAppUi.backToStudentMenu();
    await tick(10);
    sb.context.ScoreAppUi.showScoreHistory();
    await tick(10);
    el(sb, 'historyList').children[0].click();
    await tick(10);
    el(sb, 'hdr_english').value = '11';
    sb.context.ScoreAppUi.saveHistoryRank();
    await tick(10);
    const rp = lastPayload(sb, 'saveScoreRank');
    check_(!!rp && rp.editGrantedAt === 'G-RANK' && JSON.parse(rp.signed).editGrantedAt === 'G-RANK' && verifySession(rp, 'saveScoreRank'), 'C10-2 結果詳細の順位の修正も、その記録の許可（edit_granted_at）を送る');
    sb.context.ScoreAppUi.backToStudentMenu();
    await tick(10);
    sb.context.ScoreAppUi.showGradeInput();
    el(sb, 'gradeYearSelect').value = '2026';
    el(sb, 'gradeLevelSelect').value = '中2';
    el(sb, 'gradeTermSelect').value = '前期';
    sb.context.ScoreAppUi.goToGradeForm();
    await tick(10);
    el(sb, 'g_japanese').value = '4';
    sb.context.ScoreAppUi.goToGradeConfirm();
    sb.context.ScoreAppUi.saveGradeHistoryEntry();
    await tick(10);
    const gp = lastPayload(sb, 'saveGradeHistory');
    check_(!!gp && gp.editGrantedAt === 'G-GRADE' && gp.expectedRevision === 2 && JSON.parse(gp.signed).editGrantedAt === 'G-GRADE' && verifySession(gp, 'saveGradeHistory'),
      'C10-3 内申点の修正も、見せられた許可（editGrantedAt）と版を送る');
    const sb2 = loadSandbox(classroomHandlers({ getScoreHistory: () => ({ ok: true, history: [Object.assign({}, H[0], { edit_granted: undefined, edit_granted_at: undefined, math_rank: null })] }),
      getScoreFeedback: () => ({ ok: true, feedback: [] }), getRelativeGrowth: () => ({ ok: true, relativeGrowth: null }), saveScoreRank: () => ({ ok: true, history: H[0] }) }), { classroomEnv: {} });
    await tick(8);
    await search(sb2);
    el(sb2, 'studentList').children[0].click();
    await tick(10);
    sb2.context.ScoreAppUi.showScoreHistory();
    await tick(10);
    el(sb2, 'historyList').children[0].click();
    await tick(10);
    el(sb2, 'hdr_math').value = '5';
    sb2.context.ScoreAppUi.saveHistoryRank();
    await tick(10);
    const rp2 = lastPayload(sb2, 'saveScoreRank');
    check_(!!rp2 && !('editGrantedAt' in rp2) && !('editGrantedAt' in JSON.parse(rp2.signed)), 'C10-4 許可のない記録では許可を送らない（空欄の入力だけ）');
  }

  // ---- C11: the real root page (no classroom-auth.js): notice without a link, student link works, no classroom key code at all
  {
    const sb = loadSandbox(classroomHandlers(), { rootFiles: true, classroomEnv: { page: 'link', classroom: false } });
    await tick(8);
    const r = await sb.context.ScoreApi.read('searchScoreEntryStudents', { keyword: '合成' });
    check_(activeStep(sb) === 'moved' && typeof sb.context.ClassroomAuth === 'undefined' && r.errorCode === 'LINK_REQUIRED' && sb.cenv.idb.log.length === 0 &&
      sb.fetchState.calls.every((c) => c.action === 'ping' || c.method === 'GET'), 'C11-1 ルート（教室の鍵のコードなし）: リンクなしは案内だけ、名前検索は送らない、IndexedDBに触れない');
    const sl = loadSandbox(classroomHandlers(), { rootFiles: true, hash: '#hs=' + HS_ENTRY, classroomEnv: { page: 'link', classroom: false } });
    await tick(12);
    const lp = lastPayload(sl, 'listAvailableTests');
    check_(activeStep(sl) === 'tests' && !!lp && credFields(lp).join(',') === 'homeToken' && sl.cenv.idb.log.length === 0, 'C11-2 ルートで生徒専用リンク（入力可）を開くと本人のメニュー（リンクだけで送る・IndexedDBに触れない）');
  }

  // ---- C9: page files
  {
    // CLASSROOM-SITE (2026-11-30): the classroom entry is a separate host built from this repository by
    // tools/build_classroom_site.js; the existing Pages (this root) only opens the student links and has no classroom/.
    const os = require('os');
    const site = require('../tools/build_classroom_site');
    const root = fs.readFileSync(path.join(PUBLIC_DIR, 'index.html'), 'utf8').replace(/\r\n/g, '\n');
    const out = fs.mkdtempSync(path.join(os.tmpdir(), 'classroom-site-'));
    const manifest = site.build(PUBLIC_DIR, out, 'test');
    let verified = false;
    try { site.verify(out); verified = true; } catch (e) { verified = false; }
    const cls = fs.readFileSync(path.join(out, 'index.html'), 'utf8');
    const lines = (t) => t.split('\n');
    const extra = lines(cls).filter((l) => lines(root).indexOf(l) === -1);
    check_(verified && Object.keys(manifest.files).length === 8 && !fs.existsSync(path.join(PUBLIC_DIR, 'classroom')) &&
      JSON.stringify(extra) === JSON.stringify(['<title>成績・進路管理（教室用）</title>', "<script>window.SCORE_APP_PAGE = 'classroom';</script>", '<script src="classroom-auth.js?v=' + (root.match(/device-auth\.js\?v=([0-9a-z]+)/) || [])[1] + '"></script>']),
      'C9-1 教室サイトは同じindex.htmlから作り、違いはページの印・題名・classroom-auth.jsの追加だけ（ルートにclassroom/は置かない）');
    check_(/window\.SCORE_APP_PAGE = 'link';/.test(root) && root.indexOf('classroom-auth.js') === -1, 'C9-2 ルート（生徒リンクの入口）は教室の鍵のコードを読み込まない');
    const vs = (html) => Array.from(html.matchAll(/(?:src|href)="([a-z-]+\.(?:js|css))\?v=([0-9a-z]+)"/g)).map((m) => m[1] + '@' + m[2]);
    const files = vs(root);
    const clsFiles = vs(cls);
    check_(files.length === 6 && new Set(files.concat(clsFiles).map((f) => f.split('@')[1])).size === 1 &&
      files.map((f) => f.split('@')[0]).join(',') === 'style.css,config.js,device-auth.js,api.js,history-view.js,app.js' &&
      clsFiles.map((f) => f.split('@')[0]).join(',') === 'style.css,config.js,device-auth.js,classroom-auth.js,api.js,history-view.js,app.js' &&
      clsFiles.every((f) => fs.existsSync(path.join(out, f.split('@')[0]))),
      'C9-3 両方の入口のスクリプト・CSSに同じ版番号、教室サイトは必要なファイルをすべて同じホストから読む');
    fs.rmSync(out, { recursive: true, force: true });
    const ca = fs.readFileSync(path.join(PUBLIC_DIR, 'classroom-auth.js'), 'utf8').replace(/\/\/.*$/gm, '');
    check_(!/localStorage|sessionStorage|document\.cookie|console\./.test(ca) && /importKey\('raw', secretBytes, \{ name: 'HMAC', hash: 'SHA-256' \}, false, \['sign'\]\)/.test(ca),
      'C9-4 classroom-auth.jsはlocalStorage・Cookie・consoleを使わず、署名鍵は取り出せない形（extractable=false）で作る');
  }

  console.log('=== classroom_key_ui_test.js: PASS=' + pass + ' FAIL=' + fail + ' ===');
  if (fail) process.exitCode = 1;
})().catch((e) => { console.error('RUNNER ERROR: ' + (e && e.stack || e)); process.exitCode = 1; });
