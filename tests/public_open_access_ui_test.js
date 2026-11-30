// SCORE-OPEN-NAME-SELECT (2026-11-28): the classroom device key (S1) was retired. The normal URL is name selection with no
// registration; links (#hs= / #pe=) end on their own screen; the 中3 target-school view needs the home link.
// Replaces tests/public_device_access_ui_test.js (its premise, device registration, no longer exists).
//
// Same method as tests/public_home_access_ui_test.js (fake DOM from the real index.html, real config.js / device-auth.js /
// api.js / history-view.js / app.js in node:vm). The harness is copied (kept local so the existing tests stay unchanged), with
// one addition: a handler may return a Promise (a reply that arrives later) to test late / out-of-order responses.
// Synthetic students, keys, links and scores only; no network, no real data.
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
  require('./classroom_test_env').install(sandbox, (typeof opts !== 'undefined' && opts) ? opts.classroomEnv : undefined);
  sandbox.window = sandbox;
  const context = vm.createContext(sandbox);
  ['config.js', 'device-auth.js', 'classroom-auth.js', 'api.js', 'history-view.js', 'app.js'].forEach((f) => vm.runInContext(fs.readFileSync(path.join(PUBLIC_DIR, f), 'utf8'), context, { filename: f }));
  return { context, document: document_, fetchState, consoleLog, store, storageLog, windowListeners };
}
const STEPS = ['device', 'home', 'search', 'tests', 'score', 'confirm', 'done', 'score-history', 'score-history-detail',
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
async function pick(sb, index) {
  el(sb, 'studentSearch').value = '合成';
  sb.context.ScoreAppUi.onStudentSearchInput();
  await tick(10);
  el(sb, 'studentList').children[index || 0].click();
  await tick(10);
}
async function enterScore(sb) {
  el(sb, 'testList').children[0].click();
  ['english', 'math', 'science', 'social', 'japanese'].forEach((k) => { el(sb, 's_' + k).value = '50'; });
  sb.context.ScoreAppUi.goToConfirm();
}
const WRITE_ACTIONS = ['submitStudentScore', 'saveScoreRank', 'saveGradeHistory', 'saveSchoolGradeAverage', 'saveStudentPrivateExam', 'deleteStudentPrivateExam', 'completeStudentPrivateExams'];
const writes = (sb) => sb.fetchState.calls.filter((c) => WRITE_ACTIONS.indexOf(c.action) !== -1);

const TARGET_VIEW = {
  examYear: 2027, today: '2026-11-28', targetLabel: '60％合格目安', esatjUsed: 'estimated',
  grade: { year: 2026, grade: '中3', term: '後期', label: '中3 後期（2026年度）', subjects: {}, isComplete: true, sonNaishin: 36, kansanNaishin: 52, referenceScore300: 240 },
  targetSchools: [
    { priority: 1, displayName: '合成都立高校 普通科', requirement: { status: 'OK', requiredRawScore: 312, rawScoreMax: 500, message: '60％合格目安まで、当日5科で最低312点（500点満点）が必要です。', reasons: [], targetIncludesEsatj: true, esatjUsed: 'estimated' } },
    { priority: 2, displayName: '合成第二高校 普通科', requirement: { status: 'NOT_COMPUTABLE', requiredRawScore: null, rawScoreMax: null, message: '', reasons: ['この学校・学科の60％合格目安がまだ登録されていません。'], targetIncludesEsatj: null, esatjUsed: null } },
    // STUDENT-VIEW-ESATJ-LABEL: a target without ESAT-J (1000-point scale) in the same list
    { priority: 3, displayName: '合成第三高校 普通科', requirement: { status: 'OK', requiredRawScore: 346, rawScoreMax: 500, message: '60％合格目安まで、当日5科で最低346点（500点満点）が必要です。', reasons: [], targetIncludesEsatj: false, esatjUsed: null } }
  ]
};
const HS_G3 = 'hs1_' + '3c'.repeat(32);
function openHandlers(extra) {
  return handlers(Object.assign({
    verifyHomeAccess: (p) => (p.homeToken === HS ? { ok: true, student: { studentId: 'S9001', displayName: '合成生徒A', grade: '中2' }, expiresAt: '2027-11-27T00:00:00.000Z' }
      : (p.homeToken === HS_G3 ? { ok: true, student: { studentId: 'S9002', displayName: '合成生徒B', grade: '中3' }, expiresAt: '2027-11-27T00:00:00.000Z' }
        : { ok: false, error: 'このリンクは使えません。先生から渡された最新のリンクで開いてください。', errorCode: 'HOME_ACCESS_DENIED' })),
    getStudentTargetSchoolsView: (p) => (p.homeToken === HS_G3 ? { ok: true, view: TARGET_VIEW } : { ok: false, error: 'このリンクは使えません。', errorCode: 'HOME_ACCESS_DENIED' }),
    listAvailableTests: (p) => ({ ok: true, tests: [{ testId: 'T3', testName: '合成期末' }] })
  }, extra || {}));
}

(async () => {
  // ---- O1: 新しいブラウザ（何も保存なし）。登録なしで名前検索から
  {
    const sb = loadSandbox(openHandlers());
    await tick(6);
    check_(activeStep(sb) === 'search' && !el(sb, 'step-device') && !el(sb, 'deviceKeyInput') && !el(sb, 'deviceUnregisterBtn'), 'O1-1 （CLASSROOM-KEY: 登録済みの教室用ページ）名前検索から（旧S1の端末登録画面・端末キー入力・登録解除ボタンは無い）');
    await pick(sb, 0);
    const se = calls(sb, 'searchScoreEntryStudents');
    // CLASSROOM-KEY (2026-11-29, spec change): the name search carries the browser's signed classroom session (and nothing else).
    check_(se.length === 1 && !('deviceKey' in se[0].payload) && !('homeToken' in se[0].payload) &&
      require('./classroom_test_env').verifySession(se[0].payload, 'searchScoreEntryStudents'), 'O1-2 名前検索は教室の署名付きセッションだけで送る（旧端末キー・生徒リンクなし）');
    check_(activeStep(sb) === 'tests' && el(sb, 'testsStudentLabel').textContent === '合成生徒A さん' && el(sb, 'backToSearchBtn').hidden === false, 'O1-3 名前を選ぶとその生徒の総合メニュー');
    check_(el(sb, 'showTargetSchoolsBtn').hidden === true, 'O1-4 名前選択では「志望校を見る」を出さない');
    check_(sb.storageLog.every((x) => x.indexOf('set:') !== 0), 'O1-5 何も保存しない（localStorageへの書込み0件）');
    await enterScore(sb);
    sb.context.ScoreAppUi.submitScore();
    await tick(10);
    check_(activeStep(sb) === 'done' && el(sb, 'doneExitBtn').hidden === false && el(sb, 'doneExitHint').hidden === false, 'O1-6 保存後は完了画面（利用終了の案内つき）');
    sb.context.ScoreAppUi.backToStudentMenu();
    await tick(10);
    check_(activeStep(sb) === 'tests' && el(sb, 'testsStudentLabel').textContent === '合成生徒A さん', 'O1-7 「メニューに戻る」で同じ生徒のメニュー');
    sb.context.ScoreAppUi.backToSearch();
    check_(activeStep(sb) === 'search' && el(sb, 'testList').children.length === 0, 'O1-8 「利用終了・生徒切替」で名前検索へ（前の生徒の一覧を残さない）');
    await pick(sb, 1);
    // CAREER-TARGET-SCHOOLS-1 (2026-11-30, spec change): on a registered classroom browser a 中3 student gets
    // 「都立志望校を入力・確認する」 (the read-only 「志望校を見る」 stays a 閲覧のみ-link button); the view itself is opened from
    // that list (「内申・必要当日点を見る」) and is sent with the signed classroom session.
    check_(el(sb, 'testsStudentLabel').textContent === '合成生徒B さん' && el(sb, 'showTargetSchoolsBtn').hidden === true && el(sb, 'showCareerTargetsBtn').hidden === false,
      'O1-9 別の生徒へ切り替え（中3は名前選択で「都立志望校を入力・確認する」・読み取り専用の「志望校を見る」は出さない）');
    sb.context.ScoreAppUi.showTargetSchools();
    await tick(6);
    const tv = calls(sb, 'getStudentTargetSchoolsView');
    check_(tv.length === 1 && !('homeToken' in tv[0].payload) && require('./classroom_test_env').verifySession(tv[0].payload, 'getStudentTargetSchoolsView'),
      'O1-10 教室端末からの志望校の表示は教室の署名付きセッションで送る（生徒リンクなし）');
    sb.context.ScoreAppUi.backToTestsFromTargetSchools();
  }

  // ---- O2: 旧アプリで端末登録済みのブラウザ。旧キーはその項目だけ削除し、以後送らない
  {
    const sb = loadSandbox(openHandlers(), { stored: KEY_A });
    sb.store['other.app.setting'] = 'keep';
    await tick(6);
    check_(!(STORAGE_KEY in sb.store) && sb.storageLog.indexOf('remove:' + STORAGE_KEY) !== -1, 'O2-1 旧端末キー（scoreApp.deviceKey.v1）を削除');
    check_(sb.storageLog.filter((x) => x.indexOf('remove:') === 0).every((x) => x === 'remove:' + STORAGE_KEY), 'O2-2 削除するのは旧端末キーの項目だけ');
    await pick(sb, 0);
    await enterScore(sb);
    sb.context.ScoreAppUi.submitScore();
    await tick(10);
    check_(sb.fetchState.calls.every((c) => !('deviceKey' in c.payload)), 'O2-3 旧キー保存済みでも、どの通信にも端末キーを付けない');
    check_(activeStep(sb) === 'done', 'O2-4 旧キー保存済みのブラウザでも名前選択から保存まで使える');
    const direct = await sb.context.ScoreApi.read('listAvailableTests', { studentId: 'S9001', deviceKey: KEY_A });
    const last = sb.fetchState.calls[sb.fetchState.calls.length - 1];
    check_(direct.ok === true && !('deviceKey' in last.payload), 'O2-5 呼び出し側がdeviceKeyを渡しても送信しない（api.js）');
  }

  // ---- O3: ページの離脱・再表示で前の生徒を出さない（通常URL）
  {
    const sb = loadSandbox(openHandlers());
    await tick(6); await pick(sb, 0);
    sb.context.ScoreAppUi.showScoreHistory();
    await tick(8);
    (sb.windowListeners.pagehide || []).forEach((fn) => fn());
    check_(activeStep(sb) === 'search' && calls(sb, 'searchScoreEntryStudents').length === 1, 'O3-1 pagehideで名前検索へ戻す（戻る/進むキャッシュで前の生徒を出さない）');
    check_(el(sb, 'historyList').children.length === 0 && el(sb, 'studentSearch').value === '', 'O3-2 pagehideで履歴・検索語を消す');
  }

  // ---- O4: 家庭用リンク（S3）中3本人だけが志望校を見られる
  {
    const sb = loadSandbox(openHandlers(), { hash: '#hs=' + HS_G3 });
    await tick(12);
    check_(activeStep(sb) === 'tests' && el(sb, 'showTargetSchoolsBtn').hidden === false, 'O4-1 中3本人の家庭用リンクでは「志望校を見る」を出す');
    sb.context.ScoreAppUi.showTargetSchools();
    await tick(10);
    const tv = calls(sb, 'getStudentTargetSchoolsView');
    check_(tv.length === 1 && tv[0].payload.homeToken === HS_G3 && !('deviceKey' in tv[0].payload), 'O4-2 志望校はhomeTokenで取得（端末キーなし）');
    const text = flatten(el(sb, 'targetSchoolsView'));
    check_(activeStep(sb) === 'target-schools' && /第1志望　合成都立高校 普通科/.test(text) && /312点（500点満点）/.test(text), 'O4-3 志望校と必要当日点を表示');
    check_(/算出できません/.test(text) && /60％合格目安がまだ登録されていません/.test(text), 'O4-4 算出できない志望校は理由つきで「算出できません」');
    check_(/中3 後期（2026年度）/.test(text) && /36点/.test(text) && /52点/.test(text) && /240点/.test(text), 'O4-5 使用した正式な評定と内申（素内申・換算内申・300点換算）');
    // STUDENT-VIEW-ESATJ-LABEL (2026-11-29): per school (cards: [title, grade card, 1st, 2nd, 3rd, ...]).
    const cards = el(sb, 'targetSchoolsView').children[0].children.filter((c) => c.className === 'view-card').slice(1).map(flatten);
    check_(cards.length === 3 && /ESAT-Jは見込み/.test(cards[0]) && !/含まない基準/.test(cards[0]), 'O4-6 ESAT-Jを見込みで計算した志望校にだけ、その注記を表示');
    check_(/ESAT-Jを含まない基準です（ESAT-Jの点は加えていません）/.test(cards[2]) && /346点（500点満点）/.test(cards[2]) && !/ESAT-Jは見込み|ESAT-Jは結果/.test(cards[2]),
      'O4-6b ESAT-Jを含まない目安の志望校は、その旨を表示し見込みの注記は出さない（同じ一覧に混在しても）');
    check_(!/ESAT-J/.test(cards[1]), 'O4-6c 算出できない志望校は既存の理由だけ（ESAT-Jの注記なし）');
    check_(writes(sb).length === 0, 'O4-7 志望校の表示では書込みをしない（生徒による登録・編集なし）');
    sb.context.ScoreAppUi.backToTestsFromTargetSchools();
    check_(activeStep(sb) === 'tests' && el(sb, 'targetSchoolsView').children.length === 0 && el(sb, 'showTargetSchoolsBtn').hidden === false, 'O4-8 メニューへ戻ると表示を消す（ボタンは残す）');
  }
  {
    const sb = loadSandbox(openHandlers(), { hash: '#hs=' + HS });
    await tick(12);
    check_(activeStep(sb) === 'tests' && el(sb, 'showTargetSchoolsBtn').hidden === true, 'O4-9 中2本人の家庭用リンクでは「志望校を見る」を出さない');
    sb.context.ScoreAppUi.showTargetSchools();
    await tick(6);
    check_(calls(sb, 'getStudentTargetSchoolsView').length === 0, 'O4-10 中2では志望校を取得しない');
  }
  {
    // STUDENT-VIEW-ESATJ-LABEL: the page follows each school's esatjUsed, not the top-level one (an older server set the
    // top-level value from the plan even when no target included ESAT-J).
    const onlyWithout = Object.assign({}, TARGET_VIEW, { esatjUsed: 'estimated', targetSchools: [TARGET_VIEW.targetSchools[2]] });
    const sb = loadSandbox(openHandlers({ getStudentTargetSchoolsView: () => ({ ok: true, view: onlyWithout }) }), { hash: '#hs=' + HS_G3 });
    await tick(12);
    sb.context.ScoreAppUi.showTargetSchools();
    await tick(10);
    const text = flatten(el(sb, 'targetSchoolsView'));
    check_(/346点/.test(text) && /含まない基準/.test(text) && !/ESAT-Jは見込み/.test(text), 'O4-6d ESAT-Jを含まない目安だけなら、見込みの注記は出さない');
  }
  {
    const sb = loadSandbox(openHandlers({ getStudentTargetSchoolsView: () => ({ ok: true, view: Object.assign({}, TARGET_VIEW, { grade: null, targetSchools: [] }) }) }), { hash: '#hs=' + HS_G3 });
    await tick(12);
    sb.context.ScoreAppUi.showTargetSchools();
    await tick(10);
    const text = flatten(el(sb, 'targetSchoolsView'));
    check_(/志望校はまだ登録されていません/.test(text) && /中3の正式な評定（前期または後期）がまだ登録されていません/.test(text), 'O4-11 志望校・正式評定が未登録の案内');
  }
  {
    let revoked = false;
    const sb = loadSandbox(openHandlers({ getStudentTargetSchoolsView: () => (revoked ? { ok: false, error: 'このリンクは使えません。', errorCode: 'HOME_ACCESS_DENIED' } : { ok: true, view: TARGET_VIEW }) }), { hash: '#hs=' + HS_G3 });
    await tick(12);
    revoked = true;
    sb.context.ScoreAppUi.showTargetSchools();
    await tick(10);
    check_(activeStep(sb) === 'home' && /使えません/.test(el(sb, 'homeMessage').textContent) && el(sb, 'targetSchoolsView').children.length === 0, 'O4-12 失効したリンクでは志望校を出さず、案内して終了');
    sb.context.ScoreAppUi.resetAll();
    check_(activeStep(sb) === 'home' && calls(sb, 'searchScoreEntryStudents').length === 0, 'O4-13 その後も名前検索へは自動で切り替えない');
  }

  // ---- O5: B3専用リンクでは成績・志望校を取得しない
  {
    const sb = loadSandbox(openHandlers(), { hash: '#pe=' + PE_TOKEN });
    await tick(12);
    sb.context.ScoreAppUi.showTargetSchools();
    await tick(6);
    check_(calls(sb, 'getStudentTargetSchoolsView').length === 0 && calls(sb, 'getScoreHistory').length === 0 && calls(sb, 'listGradeHistory').length === 0, 'O5-1 B3リンクからは志望校・成績を取得しない');
    const pe = calls(sb, 'listStudentPrivateExams');
    check_(pe.length === 1 && pe[0].payload.accessToken === PE_TOKEN && !('deviceKey' in pe[0].payload) && !('homeToken' in pe[0].payload), 'O5-2 B3は自分のtokenだけで私立受験校を取得');
  }

  // ---- O6: 静的確認
  {
    const app = fs.readFileSync(path.join(PUBLIC_DIR, 'app.js'), 'utf8');
    const api = fs.readFileSync(path.join(PUBLIC_DIR, 'api.js'), 'utf8');
    const da = fs.readFileSync(path.join(PUBLIC_DIR, 'device-auth.js'), 'utf8');
    check_(!/DeviceAuth|verifyDeviceAccess|registerDevice/.test(app + api), 'O6-1 app.js・api.jsに端末登録の処理が残っていない');
    check_(!/window\.DeviceAuth\s*=/.test(da) && /removeItem\('scoreApp\.deviceKey\.v1'\)/.test(da) && !/setItem/.test(da), 'O6-2 device-auth.jsは旧キーの削除だけ（保存しない）');
  }

  console.log('=== open_access_ui_test.js: PASS=' + pass + ' FAIL=' + fail + ' ===');
  process.exit(fail === 0 ? 0 : 1);
})().catch((e) => { console.error(e); process.exit(1); });
