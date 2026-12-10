// UP-ONLY / AVG-BUTTON-LATEST (2026-12-10): 生徒向けの前回比較は上がったときだけ・最新テストの学年平均が全教科登録済みなら平均入力ボタンを出さない。
// Harness copied from tests/public_history_view_ui_test.js (below, unchanged). Synthetic students and values only; no network.
// SCORE-HISTORY-VIEW-1: タイトル変更・保存後に同じ生徒のメニューへ戻る・これまでの結果の3区分（テスト結果／内申点／学年平均点）。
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
  'avg-tests', 'avg-form', 'avg-confirm', 'avg-done', 'grade-select', 'grade-form', 'grade-confirm', 'grade-done', 'private-exams'];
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
// only tests with the student's own score, so the former unscored T5 (STUDENT_RECORD_UNCHANGED) is gone; T1 (own score
// partially entered: science missing) now has an average instead, and T8 is the NOT_REGISTERED case.
const SCHOOL_AVERAGES = [
  { test_id: 'T2', test_name: '合成2学期中間', has_own_score: true, status: 'OK', basis: 'SCORE_SNAPSHOT', average: { english: 67.6, math: 50.5, science: 55, social: null, japanese: 73, five_subject_total: null } },
  { test_id: 'T1', test_name: '合成1学期期末', has_own_score: true, status: 'OK', basis: 'SCORE_SNAPSHOT', average: { english: 62.345, math: 48.25, science: 0, social: 51, japanese: 60, five_subject_total: 221.595 } },
  { test_id: 'T8', test_name: '合成1学期中間', has_own_score: true, status: 'NOT_REGISTERED', basis: 'SCORE_SNAPSHOT', average: null },
  { test_id: 'T0', test_name: '合成前年度テスト', has_own_score: true, status: 'UNRESOLVED', basis: null, average: null }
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

// ===================== UP-ONLY / AVG-BUTTON-LATEST (2026-12-10) =====================
function gfact(gap, change) {
  return change === undefined ? { current_comparable: true, current_gap: gap, comparable: false }
    : { current_comparable: true, current_gap: gap, comparable: true, difference_change: change };
}
const RG_MIX = {
  current_test_id: 'T2',
  subjects: { english: gfact(5, 3), math: gfact(4, -2), science: gfact(3, 0), social: gfact(2), japanese: gfact(1, 0.04) },
  five_subject: gfact(10, 7.25)
};
const FULL_AVG = { english: 60, math: 0, science: 55.5, social: 51, japanese: 70, five_subject_total: 236.5, updated_at: '2026-12-01T00:00:00.000Z' };
const PART_AVG = { english: 60, math: 0, science: null, social: null, japanese: 70, five_subject_total: null, updated_at: '2026-12-02T00:00:00.000Z' };
const AVG_TESTS = [{ testId: 'T9', testName: '合成最新テスト' }, { testId: 'T8', testName: '合成前回テスト' }];
function avgHandlers(byStudentTest, extra) {
  return handlers(Object.assign({
    listAverageInputTests: () => ({ ok: true, tests: AVG_TESTS }),
    getSchoolGradeAverage: (p) => {
      const v = byStudentTest[p.studentId + '|' + p.testId];
      return typeof v === 'function' ? v(p) : { ok: true, average: v === undefined ? null : v };
    }
  }, extra || {}));
}
const noDownText = (t) => !/DOWN|変化なし|−|-\d|▼|↓/.test(t);

(async () => {
  // ---- U1: 完了画面の前回比較（学年平均との差の推移）は上がったときだけ
  {
    const sb = loadSandbox(handlers({ submitStudentScore: () => ({ ok: true, score: {}, feedback: [], relativeGrowth: RG_MIX }) }), { stored: KEY_A });
    await tick(6); await pick(sb, 0); await enterScore(sb);
    sb.context.ScoreAppUi.submitScore();
    await tick(10);
    const lines = el(sb, 'doneRelativeGrowthItems').children.map((c) => c.textContent);
    check_(lines.indexOf('英語：学年平均より5点上（前回より3点UP）') !== -1, 'U1-1 上昇はUPと上昇点数を表示');
    check_(lines.indexOf('数学：学年平均より4点上') !== -1, 'U1-2 下降は比較表示を出さない（DOWN・マイナスなし）');
    check_(lines.indexOf('理科：学年平均より3点上') !== -1, 'U1-3 同点は比較表示を出さない（「変化なし」も出さない）');
    check_(lines.indexOf('社会：学年平均より2点上') !== -1, 'U1-4 前回なし（comparable=false）は比較表示を出さない');
    check_(lines.indexOf('国語：学年平均より1点上') !== -1, 'U1-5 丸めると0になる変化も出さない');
    check_(lines.indexOf('5教科合計：学年平均より10点上（前回より7.3点UP）') !== -1, 'U1-6 合計点も上昇だけUP');
    check_(lines.every(noDownText), 'U1-7 完了画面にDOWN・マイナス・変化なしの文字がない');
  }
  // ---- U2: これまでの結果の詳細も同じ
  {
    const sb = loadSandbox(handlers({ getRelativeGrowth: () => ({ ok: true, relativeGrowth: RG_MIX }) }), { stored: KEY_A });
    await tick(6); await pick(sb, 0);
    sb.context.ScoreAppUi.showScoreHistory();
    await tick(10);
    el(sb, 'historyList').children[0].click();
    await tick(10);
    const lines = el(sb, 'historyRelativeGrowthItems').children.map((c) => c.textContent);
    check_(lines.length === 6 && lines.indexOf('英語：学年平均より5点上（前回より3点UP）') !== -1 && lines.indexOf('数学：学年平均より4点上') !== -1 && lines.every(noDownText),
      'U2-1 結果の詳細でも上昇だけUP・下降/同点/前回なしは比較なし');
    // 学年平均との差の表（学校平均との比較）は変更しない: マイナスの差も従来どおり
  }
  // ---- U3: 内申点タブの増減（前期→後期）は上がったときだけ
  {
    const GH = [
      grade(2026, '中2', '後期', { japanese: 4, social: 2, math: 3, science: 3, music: 3, art: 3, pe: 3, tech_home: 3, english: null }),
      grade(2026, '中2', '前期', { japanese: 3, social: 3, math: 3, science: 3, music: 3, art: 3, pe: 3, tech_home: 3, english: 3 })
    ];
    const sb = loadSandbox(handlers({ listGradeHistory: () => ({ ok: true, history: GH }) }), { stored: KEY_A });
    await tick(6); await pick(sb, 0);
    sb.context.ScoreAppUi.showScoreHistory();
    await tick(10);
    sb.context.ScoreAppUi.showHistoryTab('grades');
    await tick(10);
    const r = rows(el(sb, 'gradeHistoryList'));
    check_(r.indexOf('国語|3|4|+1') !== -1, 'U3-1 上がった教科は+1');
    check_(r.indexOf('社会|3|2|') !== -1, 'U3-2 下がった教科は空欄（−1を出さない）');
    check_(r.indexOf('数学|3|3|') !== -1, 'U3-3 同じは空欄（±0を出さない）');
    check_(r.indexOf('英語|3|—|') !== -1, 'U3-4 片方未登録は空欄');
    check_(r.indexOf('5教科合計（25点満点）|15|—|') !== -1, 'U3-5 合計も片方そろわなければ空欄');
    let downCls = 0;
    (function walk(n) { if (!n) return; if (/diff-down/.test(n.className || '')) downCls++; (n.children || []).forEach(walk); })(el(sb, 'gradeHistoryList'));
    check_(downCls === 0 && r.every(noDownText), 'U3-6 下降の色（diff-down）・マイナスを出さない');
  }
  {
    const GH = [
      grade(2026, '中2', '後期', { japanese: 2, social: 2, math: 2, science: 2, music: 2, art: 2, pe: 2, tech_home: 2, english: 2 }),
      grade(2026, '中2', '前期', ALL3)
    ];
    const sb = loadSandbox(handlers({ listGradeHistory: () => ({ ok: true, history: GH }) }), { stored: KEY_A });
    await tick(6); await pick(sb, 0);
    sb.context.ScoreAppUi.showScoreHistory(); await tick(10);
    sb.context.ScoreAppUi.showHistoryTab('grades'); await tick(10);
    const r = rows(el(sb, 'gradeHistoryList'));
    check_(r.indexOf('5教科合計（25点満点）|15|10|') !== -1 && r.indexOf('9教科合計（45点満点）|27|18|') !== -1, 'U3-7 合計が下がっても空欄');
  }
  // ---- U4: 学年平均との差の表（学校平均との比較）は変更しない
  {
    const sb = loadSandbox(handlers(), { stored: KEY_A });
    await tick(6); await pick(sb, 0);
    sb.context.ScoreAppUi.showScoreHistory(); await tick(10);
    sb.context.ScoreAppUi.showHistoryTab('averages'); await tick(10);
    el(sb, 'averageHistoryList').children[1].click();
    const av = rows(el(sb, 'averageHistoryDetail'));
    check_(av.indexOf('英語|60|62.345|−2.345') !== -1, 'U4-1 学年平均との差はマイナスも従来どおり表示（変更しない）');
  }

  // ---- A1: 最新テストの平均が全教科登録済み（0点を含む）→ ボタンを出さない
  {
    const sb = loadSandbox(avgHandlers({ 'S9001|T9': FULL_AVG }), { stored: KEY_A });
    await tick(6); await pick(sb, 0); await tick(10);
    check_(el(sb, 'showAverageInputBtn').hidden === true, 'A1-1 全教科登録済み（0点も登録済み）→ 入力ボタン非表示');
    const g = calls(sb, 'getSchoolGradeAverage');
    check_(g.length === 1 && g[0].payload.testId === 'T9' && g[0].payload.studentId === 'S9001', 'A1-2 判定は最新テスト（一覧の先頭）だけ・学校/学年はサーバーが本人から解決（送らない）');
    check_(!('schoolId' in g[0].payload) && !('grade' in g[0].payload), 'A1-3 学校・学年はクライアントから送らない');
    check_(writes(sb).length === 0, 'A1-4 判定で書込みはしない');
  }
  // ---- A2: 一部登録済み → 表示・不足教科だけ入力・保存済みは上書きしない
  {
    const store = { 'S9001|T9': PART_AVG };
    let saved = null;
    const sb = loadSandbox(avgHandlers(store, {
      saveSchoolGradeAverage: (p) => { saved = p; store['S9001|T9'] = Object.assign({}, FULL_AVG); return { ok: true, average: {} }; }
    }), { stored: KEY_A });
    await tick(6); await pick(sb, 0); await tick(10);
    check_(el(sb, 'showAverageInputBtn').hidden === false, 'A2-1 一部未登録 → 入力ボタン表示');
    sb.context.ScoreAppUi.showAverageInputTests(); await tick(10);
    el(sb, 'avgTestList').children[0].click(); await tick(10);
    const st = (k) => [el(sb, 'avg_' + k).value, el(sb, 'avg_' + k).disabled].join(':');
    check_(st('english') === '60:true' && st('math') === '0:true' && st('japanese') === '70:true', 'A2-2 登録済み教科（0点含む）は値を表示して入力不可');
    check_(st('science') === ':false' && st('social') === ':false', 'A2-3 未登録教科だけ入力可');
    check_(/登録済みの教科は変更できません/.test(el(sb, 'avgFormMessage').textContent), 'A2-4 案内を表示');
    sb.context.ScoreAppUi.goToAverageConfirm();
    check_(activeStep(sb) === 'avg-form' && /まだ登録されていない教科/.test(el(sb, 'avgFormMessage').textContent), 'A2-5 未登録教科を1つも入力しないと確認へ進めない');
    el(sb, 'avg_english').value = '99'; // 入力不可の欄が書き換えられても登録済みの値を送る
    el(sb, 'avg_science').value = '55.5';
    el(sb, 'avg_social').value = '51';
    sb.context.ScoreAppUi.goToAverageConfirm();
    check_(activeStep(sb) === 'avg-confirm' && el(sb, 'avgc_english').textContent === '60点（登録済み）' && el(sb, 'avgc_science').textContent === '55.5点', 'A2-6 確認画面: 登録済みは（登録済み）・新しい教科は入力値');
    sb.context.ScoreAppUi.saveAverageScore(); await tick(10);
    check_(saved && saved.english === '60' && saved.math === '0' && saved.japanese === '70' && saved.science === '55.5' && saved.social === '51' && saved.expectedUpdatedAt === PART_AVG.updated_at,
      'A2-7 保存: 登録済みの値は変えずに送る（空欄で消さない）・楽観ロックは読み込んだupdated_at');
    check_(activeStep(sb) === 'avg-done', 'A2-8 保存成功 → 完了画面');
    const before = calls(sb, 'getSchoolGradeAverage').length;
    sb.context.ScoreAppUi.backToStudentMenu(); await tick(12);
    check_(calls(sb, 'getSchoolGradeAverage').length === before + 1 && el(sb, 'showAverageInputBtn').hidden === true, 'A2-9 保存後メニューに戻ると登録状況を取り直し、全教科そろったのでボタン非表示');
  }
  // ---- A3: 全教科未登録 → 表示・全教科入力可
  {
    const sb = loadSandbox(avgHandlers({}), { stored: KEY_A });
    await tick(6); await pick(sb, 0); await tick(10);
    check_(el(sb, 'showAverageInputBtn').hidden === false, 'A3-1 全教科未登録 → 入力ボタン表示');
    sb.context.ScoreAppUi.showAverageInputTests(); await tick(10);
    el(sb, 'avgTestList').children[0].click(); await tick(10);
    check_(['english', 'math', 'science', 'social', 'japanese'].every((k) => el(sb, 'avg_' + k).disabled === false && el(sb, 'avg_' + k).value === ''), 'A3-2 全教科入力可・空欄');
    sb.context.ScoreAppUi.goToAverageConfirm();
    check_(/少なくとも1教科/.test(el(sb, 'avgFormMessage').textContent), 'A3-3 従来どおり1教科以上必要');
  }
  // ---- A4: 他のテスト（前回テスト）だけ登録済み → 表示
  {
    const sb = loadSandbox(avgHandlers({ 'S9001|T8': FULL_AVG }), { stored: KEY_A });
    await tick(6); await pick(sb, 0); await tick(10);
    check_(el(sb, 'showAverageInputBtn').hidden === false, 'A4-1 別テストだけ登録済み → 表示（別テストで非表示にしない）');
  }
  // ---- A5: 他校・他学年の生徒（S9002）だけ登録済み → S9001は表示
  {
    const sb = loadSandbox(avgHandlers({ 'S9002|T9': FULL_AVG }), { stored: KEY_A });
    await tick(6); await pick(sb, 0); await tick(10);
    check_(el(sb, 'showAverageInputBtn').hidden === false, 'A5-1 他校・他学年（別の生徒の所属）の登録では非表示にしない');
  }
  // ---- A6: 生徒切替（前の生徒の状況を引き継がない・遅れた応答を反映しない）
  {
    const slowA = deferred();
    const sb = loadSandbox(avgHandlers({ 'S9001|T9': () => slowA.promise, 'S9002|T9': PART_AVG }), { stored: KEY_A });
    await tick(6); await pick(sb, 0); await tick(10);
    check_(el(sb, 'showAverageInputBtn').hidden === true, 'A6-1 読込中はボタンを出さない（未登録と判定しない）');
    sb.context.ScoreAppUi.backToSearch();
    await pick(sb, 1); await tick(10);
    check_(el(sb, 'testsStudentLabel').textContent === '合成生徒B さん' && el(sb, 'showAverageInputBtn').hidden === false, 'A6-2 切り替えた生徒Bの状況で表示');
    slowA.resolve({ ok: true, average: null }); await tick(10);
    check_(el(sb, 'showAverageInputBtn').hidden === false, 'A6-3 前の生徒Aの遅れた応答は反映しない');
  }
  {
    const sb = loadSandbox(avgHandlers({ 'S9001|T9': PART_AVG, 'S9002|T9': FULL_AVG }), { stored: KEY_A });
    await tick(6); await pick(sb, 0); await tick(10);
    check_(el(sb, 'showAverageInputBtn').hidden === false, 'A6-4 （前提）生徒Aは表示');
    sb.context.ScoreAppUi.backToSearch();
    await pick(sb, 1); await tick(10);
    check_(el(sb, 'showAverageInputBtn').hidden === true, 'A6-5 生徒Bは全教科登録済みなので非表示（Aの表示を引き継がない）');
  }
  {
    const slowForm = deferred();
    let n = 0;
    const sb = loadSandbox(avgHandlers({ 'S9001|T9': () => (++n === 1 ? { ok: true, average: null } : slowForm.promise), 'S9002|T9': PART_AVG }), { stored: KEY_A });
    await tick(6); await pick(sb, 0); await tick(10);
    sb.context.ScoreAppUi.showAverageInputTests(); await tick(10);
    el(sb, 'avgTestList').children[0].click(); await tick(4);
    check_(['english', 'science'].every((k) => el(sb, 'avg_' + k).disabled === true), 'A6-6 入力欄は登録状況の読込中は入力不可');
    sb.context.ScoreAppUi.goToAverageConfirm();
    check_(activeStep(sb) === 'avg-form', 'A6-7 読込中は確認へ進めない');
    sb.context.ScoreAppUi.resetAll(); await tick(4);
    await pick(sb, 1); await tick(10);
    slowForm.resolve({ ok: true, average: FULL_AVG }); await tick(10);
    sb.context.ScoreAppUi.showAverageInputTests(); await tick(10);
    el(sb, 'avgTestList').children[0].click(); await tick(10);
    check_(el(sb, 'avg_english').value === '60' && el(sb, 'avg_science').value === '' && el(sb, 'avg_science').disabled === false, 'A6-8 生徒Bの入力欄はBの登録状況（Aの遅れた応答を反映しない）');
  }
  // ---- A7: 通信失敗・エラーは未登録と判定しない
  for (const [label, h] of [
    ['getSchoolGradeAverageの通信失敗', avgHandlers({ 'S9001|T9': () => ({ __networkError: true }) })],
    ['getSchoolGradeAverageのエラー応答', avgHandlers({ 'S9001|T9': () => ({ ok: false, error: '学年平均の入力権限がありません。' }) })],
    ['listAverageInputTestsの通信失敗', avgHandlers({}, { listAverageInputTests: () => ({ __networkError: true }) })],
    ['listAverageInputTestsのエラー応答', avgHandlers({}, { listAverageInputTests: () => ({ ok: false, error: 'x' }) })]
  ]) {
    const sb = loadSandbox(h, { stored: KEY_A });
    await tick(6); await pick(sb, 0); await tick(20);
    check_(el(sb, 'showAverageInputBtn').hidden === true && writes(sb).length === 0, 'A7 ' + label + ' → 未登録と判定せずボタンを出さない');
  }
  {
    let n = 0;
    const sb = loadSandbox(avgHandlers({ 'S9001|T9': () => (++n === 1 ? { ok: true, average: PART_AVG } : { __networkError: true }) }), { stored: KEY_A });
    await tick(6); await pick(sb, 0); await tick(10);
    sb.context.ScoreAppUi.showAverageInputTests(); await tick(10);
    el(sb, 'avgTestList').children[0].click(); await tick(20);
    check_(['english', 'math', 'science', 'social', 'japanese'].every((k) => el(sb, 'avg_' + k).disabled === true) && /確認できませんでした/.test(el(sb, 'avgFormMessage').textContent),
      'A7-5 入力画面の読込失敗 → どの欄も入力不可・案内（空欄を未登録として出さない）');
    sb.context.ScoreAppUi.goToAverageConfirm();
    check_(activeStep(sb) === 'avg-form' && writes(sb).length === 0, 'A7-6 読込失敗のまま確認・保存へ進めない');
  }
  // ---- A8: 担当者でない → 判定APIを呼ばず非表示（既存条件の維持）
  {
    const sb = loadSandbox(avgHandlers({}, { isAverageInputMember: () => ({ ok: true, isMember: false }) }), { stored: KEY_A });
    await tick(6); await pick(sb, 0); await tick(10);
    check_(el(sb, 'showAverageInputBtn').hidden === true && calls(sb, 'listAverageInputTests').length === 0 && calls(sb, 'getSchoolGradeAverage').length === 0, 'A8-1 担当者でなければ従来どおり非表示（追加の読込もしない）');
  }
  // ---- A9: 本人リンク（入力可）でも同じ判定
  {
    const entryVerify = (p) => (p.homeToken === HS ? { ok: true, student: { studentId: 'S9001', displayName: '合成生徒A', grade: '中2' }, expiresAt: '2027-11-27T00:00:00.000Z', access: 'entry' } : { ok: false, error: 'x', errorCode: 'HOME_ACCESS_DENIED' });
    const sbFull = loadSandbox(avgHandlers({ 'S9001|T9': FULL_AVG }, { verifyHomeAccess: entryVerify }), { hash: '#hs=' + HS });
    await tick(20);
    check_(activeStep(sbFull) === 'tests' && el(sbFull, 'showAverageInputBtn').hidden === true && calls(sbFull, 'getSchoolGradeAverage').length === 1, 'A9-1 本人リンク: 全教科登録済み → 非表示');
    const sbPart = loadSandbox(avgHandlers({ 'S9001|T9': PART_AVG }, { verifyHomeAccess: entryVerify }), { hash: '#hs=' + HS });
    await tick(20);
    check_(activeStep(sbPart) === 'tests' && el(sbPart, 'showAverageInputBtn').hidden === false, 'A9-2 本人リンク: 一部未登録 → 表示');
  }
  // ---- A10: 対象テストが無い → 従来どおり表示（一覧で「ありません」）
  {
    const sb = loadSandbox(avgHandlers({}, { listAverageInputTests: () => ({ ok: true, tests: [] }) }), { stored: KEY_A });
    await tick(6); await pick(sb, 0); await tick(10);
    check_(el(sb, 'showAverageInputBtn').hidden === false && calls(sb, 'getSchoolGradeAverage').length === 0, 'A10-1 対象テストなし → 従来どおり表示');
  }
  // ---- A11: CONFLICT時は最新を読み直し、新たに登録済みになった教科も入力不可になる
  {
    let n = 0;
    const sb = loadSandbox(avgHandlers({ 'S9001|T9': () => { n++; return { ok: true, average: n <= 2 ? null : PART_AVG }; } }, {
      saveSchoolGradeAverage: () => ({ ok: false, error: '別の担当者によって平均点が更新されました。', errorCode: 'CONFLICT' })
    }), { stored: KEY_A });
    await tick(6); await pick(sb, 0); await tick(10);
    sb.context.ScoreAppUi.showAverageInputTests(); await tick(10);
    el(sb, 'avgTestList').children[0].click(); await tick(10);
    el(sb, 'avg_english').value = '61';
    sb.context.ScoreAppUi.goToAverageConfirm();
    sb.context.ScoreAppUi.saveAverageScore(); await tick(12);
    check_(activeStep(sb) === 'avg-form' && el(sb, 'avg_english').value === '60' && el(sb, 'avg_english').disabled === true && el(sb, 'avg_science').disabled === false,
      'A11-1 CONFLICT → 最新を読み直し、他の人が登録した教科は入力不可');
  }

  console.log('=== up_only_avg_button_ui_test.js: PASS=' + pass + ' FAIL=' + fail + ' ===');
  process.exit(fail === 0 ? 0 : 1);
})().catch((e) => { console.error(e); process.exit(1); });
