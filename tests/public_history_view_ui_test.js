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

(async () => {
  // ---- T1: タイトル（アプリ名だけ変える。操作名・URL・action・接続先は変えない）
  {
    const html = fs.readFileSync(path.join(PUBLIC_DIR, 'index.html'), 'utf8');
    check_(/<title>成績・進路管理<\/title>/.test(html) && /<h1>成績・進路管理<\/h1>/.test(html) && html.indexOf('<title>点数入力</title>') === -1, 'T1-1 タイトル・見出しは「成績・進路管理」');
    check_(/点数・順位を入力/.test(html) && /内申点（9教科評定）を入力する/.test(html) && /学年平均を登録する/.test(html) && /これまでの結果を見る/.test(html), 'T1-2 メニューの操作名（点数・順位／内申点／学年平均／これまでの結果）は残す');
    const app = fs.readFileSync(path.join(PUBLIC_DIR, 'app.js'), 'utf8');
    check_(['submitStudentScore', 'saveScoreRank', 'saveGradeHistory', 'saveSchoolGradeAverage', 'listGradeHistory', 'getRelativeGrowth', 'getScoreHistory'].every((a) => app.indexOf("'" + a + "'") !== -1), 'T1-3 API action名は変えない');
    // CLASSROOM-KEY (2026-11-29): the script tags carry a version query (?v=...) so a page never runs with older cached scripts.
    check_(/<script src="history-view\.js(\?v=[0-9a-z]+)?"><\/script>\s*<script src="app\.js(\?v=[0-9a-z]+)?"><\/script>/.test(html), 'T1-4 history-view.jsをapp.jsの前に読み込む');
  }

  // ---- T2: 教室端末。点数保存 → 完了画面 → 「メニューに戻る」で同じ生徒の総合メニュー（最新のテスト一覧を取り直す）
  {
    const sb = loadSandbox(handlers(), { stored: KEY_A });
    await tick(6);
    await pick(sb, 0);
    check_(activeStep(sb) === 'tests' && el(sb, 'testsStudentLabel').textContent === '合成生徒A さん' && el(sb, 'backToSearchBtn').hidden === false && /id="backToSearchBtn"[^>]*>利用終了・生徒切替</.test(fs.readFileSync(path.join(PUBLIC_DIR, 'index.html'), 'utf8')), 'T2-1 （前提）生徒メニュー。「利用終了・生徒切替」を表示');
    await enterScore(sb);
    check_(activeStep(sb) === 'confirm', 'T2-2 （前提）確認画面（複数ステップの途中では戻らない）');
    const latBefore = calls(sb, 'listAvailableTests').length;
    sb.context.ScoreAppUi.submitScore();
    await tick(10);
    check_(activeStep(sb) === 'done' && el(sb, 'doneStudent').textContent === '合成生徒A' && el(sb, 'doneExitBtn').hidden === false, 'T2-3 保存成功で完了メッセージ（既存の完了画面）・「利用終了・生徒切替」も出す');
    check_(flatten(el(sb, 'doneFeedback')).indexOf('5点UP') !== -1, 'T2-4 完了画面のフィードバック表示は維持');
    sb.context.ScoreAppUi.backToStudentMenu();
    await tick(10);
    check_(activeStep(sb) === 'tests' && el(sb, 'testsStudentLabel').textContent === '合成生徒A さん', 'T2-5 「メニューに戻る」で同じ生徒の総合メニューへ');
    check_(calls(sb, 'listAvailableTests').length === latBefore + 1 && calls(sb, 'listAvailableTests').slice(-1)[0].payload.studentId === 'S9001', 'T2-6 戻ったときにテスト一覧を最新に取り直す（同じ生徒ID）');
    el(sb, 'testList').children[0].click();
    check_(['english', 'math', 'science', 'social', 'japanese'].every((k) => el(sb, 's_' + k).value === ''), 'T2-8 次の入力画面に前回の点数を出さない');
    check_(calls(sb, 'submitStudentScore').length === 1, 'T2-9 保存は1回だけ（自動再送なし）');
    // 利用終了: 生徒の情報を残さない
    sb.context.ScoreAppUi.backToTests();
    sb.context.ScoreAppUi.backToSearch();
    check_(activeStep(sb) === 'search' && el(sb, 'testList').children.length === 0, 'T2-10 「利用終了・生徒切替」で名前検索へ・前の生徒の一覧を消す');
  }

  // ---- T3: 失敗・通信不明・認証失効は成功扱いにしない
  {
    const sb = loadSandbox(handlers({ submitStudentScore: () => ({ ok: false, error: '入力期限を過ぎています。' }) }), { stored: KEY_A });
    await tick(6); await pick(sb, 0); await enterScore(sb);
    sb.context.ScoreAppUi.submitScore();
    await tick(10);
    check_(activeStep(sb) === 'confirm' && /入力期限/.test(el(sb, 'confirmMessage').textContent), 'T3-1 サーバーの拒否は確認画面に留まる（完了にしない）');
  }
  {
    const sb = loadSandbox(handlers({ submitStudentScore: () => ({ __networkError: true }) }), { stored: KEY_A });
    await tick(6); await pick(sb, 0); await enterScore(sb);
    sb.context.ScoreAppUi.submitScore();
    await tick(10);
    check_(activeStep(sb) === 'confirm' && calls(sb, 'submitStudentScore').length === 1 && /通信エラー/.test(el(sb, 'confirmMessage').textContent), 'T3-2 通信失敗は完了にせず、自動再送もしない（POST 1回）');
  }
  // SCORE-OPEN-NAME-SELECT (2026-11-28): the device key (and its denial) was retired; the remaining credential that can be
  // revoked during use is the home link. HOME-LINK-READ-ONLY (2026-11-29, spec change): the home link saves nothing, so the
  // revocation is now noticed on the next view (before: on a save).
  {
    const sb = loadSandbox(handlers({ getScoreHistory: () => ({ ok: false, error: 'このリンクは使えません。', errorCode: 'HOME_ACCESS_DENIED' }) }), { hash: '#hs=' + HS });
    await tick(12);
    sb.context.ScoreAppUi.showScoreHistory();
    await tick(10);
    check_(activeStep(sb) === 'home' && /使えません/.test(el(sb, 'homeMessage').textContent), 'T3-3 閲覧中に家庭用リンクが失効したら案内して終了（結果・メニューへは行かない）');
    sb.context.ScoreAppUi.backToStudentMenu();
    await tick(6);
    check_(activeStep(sb) === 'home' && calls(sb, 'searchScoreEntryStudents').length === 0, 'T3-4 その後「メニューに戻る」を押しても前の生徒のメニュー・名前検索は出ない');
  }

  // ---- T4: 内申点・学年平均点の保存後も同じ生徒のメニューへ。CONFLICTは完了にしない
  {
    const sb = loadSandbox(handlers(), { stored: KEY_A });
    await tick(6); await pick(sb, 0);
    sb.context.ScoreAppUi.showGradeInput();
    sb.context.ScoreAppUi.goToGradeForm();
    await tick(8);
    el(sb, 'g_japanese').value = '4';
    sb.context.ScoreAppUi.goToGradeConfirm();
    sb.context.ScoreAppUi.saveGradeHistoryEntry();
    await tick(10);
    check_(activeStep(sb) === 'grade-done' && el(sb, 'gradeDoneExitBtn').hidden === false, 'T4-1 内申点の保存成功 → 完了画面');
    check_(el(sb, 'g_japanese').value === '', 'T4-2 保存後、評定の入力欄は消す（次の画面で古い値を出さない）');
    sb.context.ScoreAppUi.backToStudentMenu();
    await tick(10);
    check_(activeStep(sb) === 'tests' && el(sb, 'testsStudentLabel').textContent === '合成生徒A さん', 'T4-3 内申点の保存後も同じ生徒のメニューへ戻る');
    check_(el(sb, 'showAverageInputBtn').hidden === false, 'T4-4 （担当者）学年平均ボタンは担当者判定を取り直して表示');
    sb.context.ScoreAppUi.showAverageInputTests();
    await tick(8);
    el(sb, 'avgTestList').children[0].click();
    await tick(8);
    el(sb, 'avg_english').value = '55.5';
    sb.context.ScoreAppUi.goToAverageConfirm();
    sb.context.ScoreAppUi.saveAverageScore();
    await tick(10);
    check_(activeStep(sb) === 'avg-done', 'T4-5 学年平均点の保存成功 → 完了画面');
    sb.context.ScoreAppUi.backToStudentMenu();
    await tick(10);
    check_(activeStep(sb) === 'tests' && el(sb, 'testsStudentLabel').textContent === '合成生徒A さん' && el(sb, 'avg_english').value === '', 'T4-6 学年平均点の保存後も同じ生徒のメニュー・入力値は残さない');
  }
  {
    const sb = loadSandbox(handlers({ saveGradeHistory: () => ({ ok: false, error: '別の画面から更新されています。', errorCode: 'CONFLICT' }) }), { stored: KEY_A });
    await tick(6); await pick(sb, 0);
    sb.context.ScoreAppUi.showGradeInput();
    sb.context.ScoreAppUi.goToGradeForm();
    await tick(8);
    el(sb, 'g_japanese').value = '4';
    sb.context.ScoreAppUi.goToGradeConfirm();
    sb.context.ScoreAppUi.saveGradeHistoryEntry();
    await tick(12);
    check_(activeStep(sb) === 'grade-form' && calls(sb, 'saveGradeHistory').length === 1, 'T4-7 CONFLICTは完了にせず最新を読み直す（保存は1回だけ）');
  }
  {
    const sb = loadSandbox(handlers({ saveSchoolGradeAverage: () => ({ ok: false, error: '担当者ではありません。' }) }), { stored: KEY_A });
    await tick(6); await pick(sb, 0);
    sb.context.ScoreAppUi.showAverageInputTests();
    await tick(8);
    el(sb, 'avgTestList').children[0].click();
    await tick(8);
    el(sb, 'avg_english').value = '55';
    sb.context.ScoreAppUi.goToAverageConfirm();
    sb.context.ScoreAppUi.saveAverageScore();
    await tick(10);
    check_(activeStep(sb) === 'avg-confirm', 'T4-8 学年平均点の書込みを拒否されたら完了にしない（担当者条件はサーバーのまま）');
  }

  // ---- T5: 家庭用リンク（S3）。HOME-LINK-READ-ONLY (2026-11-29, spec change): 確認だけ（入力・保存はできない）。
  //      「利用終了・生徒切替」は出さない。他の生徒へ行けない
  {
    const sb = loadSandbox(handlers(), { hash: '#hs=' + HS });
    await tick(12);
    check_(activeStep(sb) === 'tests' && el(sb, 'testsStudentLabel').textContent === '合成生徒A さん', 'T5-1 （前提）家庭用リンクで本人のメニュー');
    check_(el(sb, 'testList').hidden === true && el(sb, 'testList').children.length === 0 && el(sb, 'homeReadOnlyNotice').hidden === false &&
      calls(sb, 'listAvailableTests').length === 0 && calls(sb, 'isAverageInputMember').length === 0 && el(sb, 'showAverageInputBtn').hidden === true,
      'T5-2 家庭用: 入力するテストの一覧・学年平均の入力は出さず（取得もしない）、確認だけの案内を出す');
    sb.context.ScoreAppUi.showScoreHistory();
    await tick(8);
    el(sb, 'historyList').children[0].click();
    await tick(10);
    const rg = calls(sb, 'getRelativeGrowth');
    check_(['hdr_english', 'hdr_math', 'hdr_science', 'hdr_social', 'hdr_japanese', 'hdr_total'].every((id) => el(sb, id).disabled === true) &&
      el(sb, 'saveHistoryRankBtn').hidden === true && /登録されている順位/.test(el(sb, 'historyRankHint').textContent),
      'T5-2b 家庭用: 結果詳細の学年順位は表示だけ（入力欄は無効・「順位を保存する」なし）');
    check_(el(sb, 'historyAverageComparison').hidden === false && rg.length >= 1 && rg.every((c) => c.payload.homeToken === HS),
      'T5-2c 家庭用: 結果詳細の学年平均点との比較は見られる（homeTokenで取得）');
    sb.context.ScoreAppUi.saveHistoryRank();
    await tick(10);
    check_(writes(sb).length === 0, 'T5-2d 家庭用: 順位の保存を呼んでも何も送らない');
    sb.context.ScoreAppUi.backToScoreHistory();
    sb.context.ScoreAppUi.backToStudentMenu();
    await tick(10);
    check_(activeStep(sb) === 'tests' && el(sb, 'testsStudentLabel').textContent === '合成生徒A さん' && calls(sb, 'searchScoreEntryStudents').length === 0, 'T5-3 家庭用: 本人のメニューへ戻る（名簿・検索は呼ばない）');
    sb.context.ScoreAppUi.showScoreHistory();
    await tick(8);
    sb.context.ScoreAppUi.showHistoryTab('grades');
    await tick(8);
    const lg = calls(sb, 'listGradeHistory');
    check_(lg.length === 1 && lg[0].payload.homeToken === HS && !('deviceKey' in lg[0].payload) && lg[0].payload.studentId === 'S9001', 'T5-4 家庭用: 内申点の取得もhomeTokenだけ（本人のID）');
    check_(sb.storageLog.every((x) => x.indexOf('set:') !== 0), 'T5-5 家庭用: localStorageに何も保存しない');
  }

  // ---- T6: B3専用リンクからは成績・内申点の画面へ行けない
  {
    const sb = loadSandbox(handlers(), { hash: '#pe=' + PE_TOKEN });
    await tick(12);
    check_(activeStep(sb) === 'private-exams', 'T6-1 （前提）B3リンクは私立受験校の画面');
    sb.context.ScoreAppUi.showHistoryTab('grades');
    sb.context.ScoreAppUi.backToStudentMenu();
    await tick(10);
    check_(calls(sb, 'listGradeHistory').length === 0 && calls(sb, 'getScoreHistory').length === 0 && calls(sb, 'getRelativeGrowth').length === 0 && calls(sb, 'listAvailableTests').length === 0,
      'T6-2 B3リンクのままでは内申点・成績・テスト一覧を一切取得しない');
    check_(activeStep(sb) === 'home' && /終了しました/.test(el(sb, 'homeMessage').textContent), 'T6-3 B3画面から「メニューに戻る」相当の操作をしても終了画面（成績メニュー・名前検索は開かない）');
  }

  // ---- T7: これまでの結果の3区分（テスト結果・内申点・学年平均点）
  {
    const sb = loadSandbox(handlers(), { stored: KEY_A });
    await tick(6); await pick(sb, 0);
    sb.context.ScoreAppUi.showScoreHistory();
    await tick(8);
    check_(activeStep(sb) === 'score-history' && el(sb, 'historyPanelTests').hidden === false && el(sb, 'historyPanelGrades').hidden === true && el(sb, 'historyPanelAverages').hidden === true && el(sb, 'historyTabTests').classList.contains('active'),
      'T7-1 開いたときは「テスト結果」タブ（既存の一覧）');
    check_(el(sb, 'historyList').children.length === 2, 'T7-2 テスト結果の一覧（既存表示）を維持');
    // テスト結果の詳細: 学年平均点との比較
    el(sb, 'historyList').children[0].click();
    await tick(10);
    const cmp = rows(el(sb, 'historyAverageComparisonTable'));
    check_(el(sb, 'historyAverageComparison').hidden === false && cmp[0] === '教科|自分|学年平均点|差', 'T7-3 結果詳細に「学年平均点との比較」（教科・自分・学年平均点・差）');
    check_(cmp.indexOf('英語|80|67.6|+12.4') !== -1, 'T7-4 平均点差＝本人−学年平均点（英語 80−67.6＝+12.4）');
    check_(cmp.indexOf('数学|0|50.5|−50.5') !== -1, 'T7-5 0点は正しい点数として扱う（数学0点・平均50.5・差−50.5）');
    check_(cmp.indexOf('理科|55|55|±0') !== -1, 'T7-6 同点は±0');
    check_(cmp.indexOf('社会|61|—|') !== -1, 'T7-7 平均が未登録の教科は「—」で差を出さない（他の値で補わない）');
    check_(cmp.indexOf('5教科合計|266|—|') !== -1, 'T7-8 5教科の平均がそろわなければ合計の平均・差は出さない');
    sb.context.ScoreAppUi.backToScoreHistory();
    el(sb, 'historyList').children[1].click();
    await tick(10);
    check_(el(sb, 'historyAverageComparison').hidden === true, 'T7-9 比較できる教科が無いテストでは比較ブロックを出さない');
    sb.context.ScoreAppUi.backToScoreHistory();

    // 内申点タブ
    sb.context.ScoreAppUi.showHistoryTab('grades');
    await tick(10);
    check_(el(sb, 'historyPanelGrades').hidden === false && el(sb, 'historyPanelTests').hidden === true && el(sb, 'historyTabGrades').classList.contains('active'), 'T7-10 内申点タブへ切り替え');
    const cards = el(sb, 'gradeHistoryList').children.filter((c) => c.className === 'view-card');
    const titles = cards.map((c) => c.children[0].textContent);
    check_(JSON.stringify(titles) === JSON.stringify(['2026年度 中2', '2025年度 中1']), 'T7-11 年度×学年ごと（中1・中2も表示・過年度も表示）');
    check_(flatten(el(sb, 'gradeHistoryList')).indexOf('中3') === -1, 'T7-12 講師用の仮評定は表示しない');
    const c2 = rows(cards[0]);
    check_(c2.indexOf('数学|3|4|+1') !== -1 && c2.indexOf('国語|3|3|') !== -1 && c2.indexOf('国語|3|3|±0') === -1, 'T7-13 前期→後期の増減（UP-ONLY: 上がったときだけ+N、同じは空欄）');
    check_(c2.indexOf('5教科合計（25点満点）|15|17|+2') !== -1 && c2.indexOf('9教科合計（45点満点）|27|29|+2') !== -1, 'T7-14 5教科合計（25点満点）・9教科合計（45点満点）');
    check_(flatten(cards[0]).indexOf('先生の確認前') !== -1, 'T7-15 先生の確認前の評定はその旨を表示');
    const c1 = rows(cards[1]);
    check_(c1[0] === '教科|前期|後期（未登録）|増減' && c1.indexOf('英語|—|—|') !== -1 && c1.indexOf('社会|2|—|') !== -1, 'T7-16 後期のみ未登録・未入力の教科は「—」（0にしない）');
    check_(c1.indexOf('5教科合計（25点満点）|—|—|') !== -1 && c1.indexOf('9教科合計（45点満点）|—|—|') !== -1, 'T7-17 未登録の教科があれば合計は確定値として出さない');
    check_(flatten(el(sb, 'gradeHistoryList')).indexOf('換算') === -1 && flatten(el(sb, 'gradeHistoryList')).indexOf('65') === -1, 'T7-18 内申点タブに都立入試の換算内申は出さない（9教科合計と混同させない）');

    // 学年平均点タブ
    sb.context.ScoreAppUi.showHistoryTab('averages');
    await tick(10);
    const avItems = el(sb, 'averageHistoryList').children.map((c) => c.textContent);
    // 2026-11-29: unscored tests are no longer listed (T7-19 / T7-20b / T7-20c rewritten for the partially entered T1).
    check_(avItems.length === 4 && el(sb, 'historyPanelAverages').hidden === false && avItems[0] === '合成2学期中間' && avItems.every((t) => t.indexOf('点数未入力') === -1),
      'T7-19 学年平均点タブ: サーバーの一覧（本人の点数があるテストだけ）をそのまま出す・「点数未入力」の表示は無い');
    const lsa = calls(sb, 'listStudentSchoolAverages');
    check_(lsa.length === 1 && lsa[0].payload.studentId === 'S9001' && !('deviceKey' in lsa[0].payload), 'T7-19b 平均の一覧は選んだ生徒のIDで1回だけ取得（端末キーなし）');
    el(sb, 'averageHistoryList').children[0].click();
    const av = rows(el(sb, 'averageHistoryDetail'));
    check_(av.indexOf('英語|80|67.6|+12.4') !== -1 && av.indexOf('数学|0|50.5|−50.5') !== -1 && av.indexOf('社会|61|—|') !== -1 && av.indexOf('5教科合計|266|—|') !== -1, 'T7-20 点数のあるテスト: 自分・学年平均点・差（得点済みの比較表示と同じ値）');
    el(sb, 'averageHistoryList').children[1].click();
    const av0 = rows(el(sb, 'averageHistoryDetail'));
    check_(av0.indexOf('英語|60|62.345|−2.345') !== -1 && av0.indexOf('理科|—|0|') !== -1 && av0.indexOf('数学|50|48.25|+1.75') !== -1 && av0.indexOf('5教科合計|—|221.595|') !== -1,
      'T7-20b 部分入力のテスト: 入力済み教科だけ差を出す・未入力の理科は「—」（0にしない）・本人の合計は全教科がそろうときだけ・平均0は有効値');
    check_(/この点数を登録したときの記録で確認/.test(flatten(el(sb, 'averageHistoryDetail'))) && !/変更のない生徒情報|まだ点数を入力していない/.test(flatten(el(sb, 'averageHistoryDetail'))),
      'T7-20c 判断根拠は点数登録時の記録だけ（廃止した根拠・未入力向けの文言は出さない）');
    el(sb, 'averageHistoryList').children[2].click();
    check_(/合成1学期中間の学年平均点は未登録/.test(el(sb, 'averageHistoryMessage').textContent) && rows(el(sb, 'averageHistoryDetail')).length === 0, 'T7-21 平均が無いテストは「未登録」と表示');
    el(sb, 'averageHistoryList').children[3].click();
    check_(/対象の学校・学年を確認できません/.test(el(sb, 'averageHistoryMessage').textContent) && rows(el(sb, 'averageHistoryDetail')).length === 0, 'T7-21b 所属が確定できないテストは「対象を確認できません」');
    check_(writes(sb).length === 0, 'T7-22 これまでの結果の表示では書込みを一切しない（S2の許可も使わない）');
    const reads = sb.fetchState.calls.filter((c) => c.method === 'POST').map((c) => c.action).filter((a) => a !== 'ping');
    check_(reads.every((a) => ['searchScoreEntryStudents', 'listAvailableTests', 'isAverageInputMember', 'getScoreHistory', 'getScoreFeedback', 'getRelativeGrowth', 'listGradeHistory', 'listStudentSchoolAverages',
      'listAverageInputTests', 'getSchoolGradeAverage'].indexOf(a) !== -1), 'T7-23 使うのは読み取りactionだけ（AVG-BUTTON-LATEST: 担当者のメニューの平均ボタン判定は読み取りの listAverageInputTests/getSchoolGradeAverage）');
    check_(sb.fetchState.calls.every((c) => !('deviceKey' in c.payload)), 'T7-24 通常URLではどの通信にも端末キーを付けない');
    sb.context.ScoreAppUi.backToTestsFromHistory();
    check_(activeStep(sb) === 'tests', 'T7-25 「メニューに戻る」で総合メニュー');
    sb.context.ScoreAppUi.showScoreHistory();
    await tick(8);
    check_(el(sb, 'historyPanelTests').hidden === false && el(sb, 'gradeHistoryList').children.length === 0, 'T7-26 開き直すとテスト結果タブから（前の内申点表示は残さない）');
  }

  // ---- T8: 空・失敗
  {
    const sb = loadSandbox(handlers({ listGradeHistory: () => ({ ok: true, history: [grade(2026, '中3', '仮評定', ALL3)] }), getScoreHistory: () => ({ ok: true, history: [] }), listStudentSchoolAverages: () => ({ ok: true, tests: [] }) }), { stored: KEY_A });
    await tick(6); await pick(sb, 0);
    sb.context.ScoreAppUi.showScoreHistory();
    await tick(8);
    sb.context.ScoreAppUi.showHistoryTab('grades');
    await tick(8);
    check_(/まだ登録された内申点はありません/.test(el(sb, 'gradeHistoryMessage').textContent), 'T8-1 正式な評定が無ければ空の案内（仮評定だけでも表示しない）');
    sb.context.ScoreAppUi.showHistoryTab('averages');
    await tick(8);
    check_(/まだ表示できる学年平均点はありません（点数を登録したテストだけ表示します）/.test(el(sb, 'averageHistoryMessage').textContent), 'T8-2 登録された平均が無ければ空の案内');
    sb.context.ScoreAppUi.backToTestsFromHistory();
    check_(activeStep(sb) === 'tests', 'T8-3 空でもメニューへ戻れる');
  }
  {
    const sb = loadSandbox(handlers({ listGradeHistory: () => ({ __networkError: true }) }), { stored: KEY_A });
    await tick(6); await pick(sb, 0);
    sb.context.ScoreAppUi.showScoreHistory();
    await tick(8);
    sb.context.ScoreAppUi.showHistoryTab('grades');
    await tick(12);
    const msg = el(sb, 'gradeHistoryMessage').textContent;
    check_(/通信エラー/.test(msg) && msg.indexOf('まだ登録') === -1 && el(sb, 'gradeHistoryList').children.length === 0, 'T8-4 取得失敗は「未登録」と言わない');
  }
  {
    // 2026-11-29: the averages tab also tells a communication failure apart from "no average registered".
    const sb = loadSandbox(handlers({ listStudentSchoolAverages: () => ({ __networkError: true }) }), { stored: KEY_A });
    await tick(6); await pick(sb, 0);
    sb.context.ScoreAppUi.showScoreHistory();
    await tick(8);
    sb.context.ScoreAppUi.showHistoryTab('averages');
    await tick(12);
    const msg = el(sb, 'averageHistoryMessage').textContent;
    check_(/通信エラー/.test(msg) && !/未登録|まだ表示できる/.test(msg) && el(sb, 'averageHistoryList').children.length === 0, 'T8-5 学年平均点の取得失敗は「未登録」「表示できる平均なし」と言わない');
  }

  // ---- T9: 遅れて返った応答（生徒切替・タブ切替・二重タップ）を新しい画面に出さない
  {
    const dA = deferred();
    let n = 0;
    const sb = loadSandbox(handlers({ listGradeHistory: () => { n++; return n === 1 ? dA.promise : { ok: true, history: [] }; } }), { stored: KEY_A });
    await tick(6); await pick(sb, 0);
    sb.context.ScoreAppUi.showScoreHistory();
    await tick(8);
    sb.context.ScoreAppUi.showHistoryTab('grades');
    await tick(4);
    sb.context.ScoreAppUi.backToTestsFromHistory();
    sb.context.ScoreAppUi.backToSearch();
    await pick(sb, 1);
    sb.context.ScoreAppUi.showScoreHistory();
    await tick(8);
    sb.context.ScoreAppUi.showHistoryTab('grades');
    await tick(8);
    dA.resolve({ ok: true, history: GRADE_HISTORY }); // 生徒Aの応答が後から届く
    await tick(12);
    const lg = calls(sb, 'listGradeHistory');
    check_(lg.length === 2 && lg[0].payload.studentId === 'S9001' && lg[1].payload.studentId === 'S9002' && el(sb, 'historyStudentLabel').textContent === '合成生徒B さん', 'T9-2 （前提）生徒A→生徒Bの順に取得・表示中は生徒B');
    check_(el(sb, 'gradeHistoryList').children.length === 0 && /まだ登録/.test(el(sb, 'gradeHistoryMessage').textContent), 'T9-3 生徒切替後に届いた前の生徒の内申点は表示しない');
  }
  {
    const dG = deferred();
    const sb = loadSandbox(handlers({ listGradeHistory: () => dG.promise }), { stored: KEY_A });
    await tick(6); await pick(sb, 0);
    sb.context.ScoreAppUi.showScoreHistory();
    await tick(8);
    sb.context.ScoreAppUi.showHistoryTab('grades');
    await tick(4);
    sb.context.ScoreAppUi.showHistoryTab('averages');
    dG.resolve({ ok: true, history: GRADE_HISTORY });
    await tick(12);
    check_(el(sb, 'gradeHistoryList').children.length === 0 && el(sb, 'historyPanelGrades').hidden === true, 'T9-4 タブ切替後に届いた内申点の応答は反映しない');
  }
  {
    const d1 = deferred();
    let n = 0;
    const sb = loadSandbox(handlers({ listStudentSchoolAverages: () => { n++; return n === 1 ? d1.promise : { ok: true, tests: [] }; } }), { stored: KEY_A });
    await tick(6); await pick(sb, 0);
    sb.context.ScoreAppUi.showScoreHistory();
    await tick(8);
    sb.context.ScoreAppUi.showHistoryTab('averages'); // 1回目（遅れる・生徒A）
    await tick(4);
    sb.context.ScoreAppUi.backToTestsFromHistory();
    sb.context.ScoreAppUi.backToSearch();
    await pick(sb, 1); // 生徒Bへ
    sb.context.ScoreAppUi.showScoreHistory();
    await tick(8);
    sb.context.ScoreAppUi.showHistoryTab('averages'); // 2回目（生徒B・0件）
    await tick(8);
    d1.resolve({ ok: true, tests: SCHOOL_AVERAGES });
    await tick(12);
    check_(el(sb, 'averageHistoryList').children.length === 0 && /まだ表示できる学年平均点はありません（点数を登録したテストだけ表示します）/.test(el(sb, 'averageHistoryMessage').textContent),
      'T9-5 生徒切替後に届いた前の生徒の平均一覧は表示しない');
  }
  {
    const d1 = deferred();
    const sb = loadSandbox(handlers({ listStudentSchoolAverages: () => d1.promise }), { stored: KEY_A });
    await tick(6); await pick(sb, 0);
    sb.context.ScoreAppUi.showScoreHistory();
    await tick(8);
    sb.context.ScoreAppUi.showHistoryTab('averages');
    await tick(4);
    sb.context.ScoreAppUi.showHistoryTab('grades');
    d1.resolve({ ok: true, tests: SCHOOL_AVERAGES });
    await tick(12);
    check_(el(sb, 'averageHistoryList').children.length === 0 && el(sb, 'historyPanelAverages').hidden === true, 'T9-5b タブ切替後に届いた平均一覧は反映しない');
  }
  {
    const d = deferred();
    const sb = loadSandbox(handlers({ submitStudentScore: () => d.promise }), { stored: KEY_A });
    await tick(6); await pick(sb, 0); await enterScore(sb);
    sb.context.ScoreAppUi.submitScore();
    await tick(4);
    sb.context.ScoreAppUi.backToScore();
    sb.context.ScoreAppUi.backToTests();
    sb.context.ScoreAppUi.backToSearch();
    await pick(sb, 1);
    d.resolve({ ok: true, score: {}, feedback: [] });
    await tick(12);
    check_(activeStep(sb) === 'tests' && el(sb, 'testsStudentLabel').textContent === '合成生徒B さん', 'T9-6 保存中に別の生徒へ切り替えたら、前の生徒の保存応答で完了画面に飛ばない');
  }

  // ---- T10: 共用端末で前の生徒の情報を残さない・保存しない
  {
    const sb = loadSandbox(handlers(), { stored: KEY_A });
    await tick(6); await pick(sb, 0);
    sb.context.ScoreAppUi.showScoreHistory();
    await tick(8);
    sb.context.ScoreAppUi.showHistoryTab('grades');
    await tick(10);
    check_(el(sb, 'gradeHistoryList').children.length > 0, 'T10-0 （前提）生徒Aの内申点を表示中');
    sb.context.ScoreAppUi.resetAll();
    check_(activeStep(sb) === 'search' && el(sb, 'gradeHistoryList').children.length === 0 && el(sb, 'averageHistoryDetail').children.length === 0 && el(sb, 'historyAverageComparisonTable').children.length === 0,
      'T10-1 利用終了で内申点・学年平均点の表示も消す');
    check_(sb.storageLog.filter((x) => x.indexOf('set:') === 0).length === 0, 'T10-2 生徒情報・成績をlocalStorageへ保存しない（端末キーの保持方式は変えない）');
    check_(sb.consoleLog.every((m) => m.indexOf('dv1_') === -1), 'T10-3 端末キーをconsoleへ出さない');
  }

  // ---- T11: 表示helper（history-view.js）
  {
    const sb = loadSandbox(handlers(), { stored: KEY_A });
    const HV = sb.context.ScoreHistoryView;
    check_(HV.gradeTotal({ japanese: 3, social: 3, math: 3, science: 3, english: 0 }, HV.FIVE_GRADE_KEYS) === null, 'T11-1 評定0（不正値）は合計に入れない');
    check_(HV.gradeTotal({ japanese: 5, social: 5, math: 5, science: 5, english: 5 }, HV.FIVE_GRADE_KEYS) === 25, 'T11-2 5教科合計は最大25');
    check_(HV.formatNumber(80 - 12.400000000000006) === '67.6' && HV.formatNumber(0) === '0' && HV.formatNumber(null) === '—', 'T11-3 平均点の表示は浮動小数の誤差を出さない・0は0・未登録は—');
    check_(HV.formatSigned(-1e-9) === '±0' && HV.formatSigned(-0.001) === '−0.001' && HV.formatSigned(2) === '+2' && HV.formatSigned(-2.5) === '−2.5', 'T11-4 差の符号表示');
    check_(HV.groupGradeRecords([grade(2026, '中2', '仮評定', ALL3), grade(2026, '高1', '前期', ALL3)]).length === 0, 'T11-5 仮評定・中学以外の学年はまとめない');
    const r = HV.averageComparisonRows(HISTORY[1], { subjects: { english: fact(5) }, five_subject: fact(null) });
    check_(r[2].label === '理科' && r[2].score === null && r[2].average === null, 'T11-6 本人点数が無い教科は平均を求めない（推測しない）');
    const r2 = HV.averageComparisonRows({ english: null, math: 40 }, { subjects: { english: fact(7), math: fact(-2) }, five_subject: fact(3) });
    check_(r2[0].average === null && r2[0].diff === null && r2[1].average === 42 && r2[5].average === null, 'T11-6b 差だけ返っても本人点数が無ければ平均・差を出さない（5教科合計も同じ）');
    const hv = fs.readFileSync(path.join(PUBLIC_DIR, 'history-view.js'), 'utf8').replace(/\/\/.*$/gm, '');
    check_(!/innerHTML|localStorage|sessionStorage|fetch\(|ScoreApi/.test(hv), 'T11-7 history-view.jsは通信・保存・innerHTMLを使わない（表示だけ）');
  }

  // ---- T12: 最終確認での修正（読み取りは通信失敗時に1回だけ自動再試行する既存仕様のため、失敗は2回分用意する）（平均点の桁・履歴取得失敗の表示・利用終了の案内）
  {
    const sb = loadSandbox(handlers(), { stored: KEY_A });
    const HV = sb.context.ScoreHistoryView;
    const r = HV.averageComparisonRows({ english: 70, math: 0 }, { subjects: { english: fact(70 - 62.345), math: fact(0 - 48.25) }, five_subject: fact(null) });
    check_(HV.formatNumber(r[0].average) === '62.345' && HV.formatSigned(r[0].diff) === '+7.655', 'T12-1 登録された平均点の桁（小数第3位）を丸めずに表示（計算誤差だけ除く）');
    check_(HV.formatNumber(r[1].average) === '48.25' && HV.formatSigned(r[1].diff) === '−48.25', 'T12-2 本人0点・小数平均でも正確');
    check_(HV.formatSigned(0.1 + 0.2 - 0.3) === '±0' && HV.formatNumber(0.1 + 0.2) === '0.3', 'T12-3 浮動小数の誤差は表示しない');
  }
  {
    let n = 0;
    const sb = loadSandbox(handlers({ getScoreHistory: () => { n++; return n <= 2 ? { __networkError: true } : { ok: true, history: HISTORY }; } }), { stored: KEY_A });
    await tick(6); await pick(sb, 0);
    sb.context.ScoreAppUi.showScoreHistory();
    await tick(12);
    check_(activeStep(sb) === 'tests' && /通信エラー/.test(el(sb, 'testsMessage').textContent) && /もう一度「これまでの結果を見る」/.test(el(sb, 'testsMessage').textContent), 'T12-4 結果の取得失敗は、表示中のメニュー画面にエラーと再取得の案内を出す');
    sb.context.ScoreAppUi.showScoreHistory();
    await tick(12);
    check_(activeStep(sb) === 'score-history' && el(sb, 'historyList').children.length === 2 && el(sb, 'testsMessage').textContent === '', 'T12-5 もう一度押すと取得でき、メニューのエラー表示は消える');
  }
  {
    const sb = loadSandbox(handlers(), { stored: KEY_A });
    await tick(6); await pick(sb, 0); await enterScore(sb);
    sb.context.ScoreAppUi.submitScore();
    await tick(10);
    check_(el(sb, 'doneExitHint').hidden === false && el(sb, 'doneExitBtn').hidden === false, 'T12-6 教室端末の完了画面に「利用終了・生徒切替」の案内を出す');
  }
  {
    // HOME-LINK-READ-ONLY (2026-11-29, spec change): the home link saves nothing (no test to enter is listed), so it never
    // reaches a done screen.
    const sb = loadSandbox(handlers(), { hash: '#hs=' + HS });
    await tick(12);
    check_(activeStep(sb) !== 'done' && writes(sb).length === 0 && el(sb, 'testList').children.length === 0, 'T12-7 家庭用リンクは保存できないため完了画面へ進まない（何も送らない）');
  }
  {
    // HOME-LINK-READ-ONLY: control. The normal URL keeps the rank entry on the result detail.
    const sb = loadSandbox(handlers(), { stored: KEY_A });
    await tick(6); await pick(sb, 0);
    sb.context.ScoreAppUi.showScoreHistory();
    await tick(8);
    el(sb, 'historyList').children[0].click();
    await tick(10);
    check_(el(sb, 'saveHistoryRankBtn').hidden === false && /入力・訂正/.test(el(sb, 'historyRankHint').textContent) && el(sb, 'homeReadOnlyNotice').hidden === true,
      'T12-8 （回帰）通常URLの結果詳細には順位の入力・保存をこれまでどおり出す');
  }

  // ---- T13: SCORE-HISTORY-ENROLLMENT (2026-12-01): 「テスト結果」タブの「入塾前の点数」（表示のみ）。区分はサーバーの is_enrollment と
  //      応答の enrollmentMarked だけが根拠（名前・順番からは推測しない）。
  {
    const ENR_A = { test_id: 'TE1', test_name: '2025年度 入塾前点数', english: 52, math: 0, science: 38, social: 41, japanese: 47, five_subject_total: 178,
      english_rank: null, math_rank: null, science_rank: null, social_rank: null, japanese_rank: null, total_rank: 120, is_enrollment: true, registered_grade: '中1' };
    const ENR_OLD = { test_id: 'TE0', test_name: '2024年度 入塾前点数', english: null, math: 30, science: null, social: null, japanese: null, five_subject_total: null,
      english_rank: null, math_rank: null, science_rank: null, social_rank: null, japanese_rank: null, total_rank: null, is_enrollment: true };
    const MIXED = HISTORY.concat([ENR_A, ENR_OLD]);
    const cards = (sb) => el(sb, 'enrollmentScores').children.filter((c) => /\bview-card\b/.test(c.className || ''));
    const open = async (sb) => { sb.context.ScoreAppUi.showScoreHistory(); await tick(10); };

    // T13-1..6: 教室端末・入塾前と通常の混在・複数件
    {
      const sb = loadSandbox(handlers({ getScoreHistory: () => ({ ok: true, history: MIXED, enrollmentMarked: true }) }), { stored: KEY_A });
      await tick(6); await pick(sb, 0); await open(sb);
      const c = cards(sb);
      // the fake DOM keeps no static text, so the heading is checked in index.html: inside the tests panel, in the section
      const html = fs.readFileSync(path.join(PUBLIC_DIR, 'index.html'), 'utf8');
      const panel = html.slice(html.indexOf('<div id="historyPanelTests">'), html.indexOf('<div id="historyPanelGrades"'));
      const section = panel.slice(panel.indexOf('<div id="enrollmentSection" hidden>'));
      check_(activeStep(sb) === 'score-history' && el(sb, 'historyTabTests').classList.contains('active') && el(sb, 'enrollmentSection').hidden === false &&
        /<div id="enrollmentSection" hidden>\s*<div class="relative-growth-heading">入塾前の点数<\/div>\s*<div id="enrollmentScores"><\/div>/.test(section) &&
        panel.indexOf('enrollmentSection') < panel.indexOf('id="historyList"'), 'T13-1 「テスト結果」タブの一覧の上に見出し「入塾前の点数」を出す');
      check_(c.length === 2 && /2025年度 入塾前点数/.test(flatten(c[0])) && /2024年度 入塾前点数/.test(flatten(c[1])), 'T13-2 入塾前の記録が複数あればすべて、サーバーの順で出す');
      check_(el(sb, 'historyList').children.length === 2 && !/入塾前/.test(flatten(el(sb, 'historyList'))) &&
        el(sb, 'historyList').children[0].textContent === '合成2学期中間（5教科合計：266点）', 'T13-3 同じ記録は1回だけ（入塾前は一覧に重ねて出さない）。通常のテストは従来どおりの一覧');
      const r0 = rows(c[0]);
      check_(r0.join('/') === '教科|点数|学年順位/英語|52点|—/数学|0点|—/理科|38点|—/社会|41点|—/国語|47点|—/5教科合計|178点|120位' &&
        !/登録時の学年|中1/.test(flatten(c[0])), 'T13-4 教科別の点数（0点は「0点」）・5教科合計・登録されている順位を表示。登録時の学年は記録にあっても出さない');
      const r1 = rows(c[1]);
      check_(r1.join('/') === '教科|点数/英語|—/数学|30点/理科|—/社会|—/国語|—/5教科合計|—' && /合計は表示していません/.test(flatten(c[1])) &&
        !/登録時の学年/.test(flatten(c[1])), 'T13-5 未入力は「—」、5教科がそろわなければ合計は出さない。順位が記録に無ければ出さない（補わない）');
      check_(!/\d{4}[\/\-]\d{1,2}[\/\-]\d{1,2}|月\d+日/.test(flatten(el(sb, 'enrollmentSection'))), 'T13-6 日付は表示しない（記録に無い日付を補わない）');
      el(sb, 'historyList').children[0].click();
      await tick(10);
      check_(activeStep(sb) === 'score-history-detail' && el(sb, 'hd_test').textContent === '合成2学期中間' && el(sb, 'saveHistoryRankBtn').hidden === false,
        'T13-7 （回帰）通常のテストは今までどおり選べて、詳細・順位入力も従来どおり');
      const inputs = [];
      (function walk(n) { if (!n) return; if (/^(INPUT|BUTTON|SELECT)$/.test(n.tagName)) inputs.push(n); (n.children || []).forEach(walk); })(el(sb, 'enrollmentScores'));
      check_(inputs.length === 0 && writes(sb).length === 0, 'T13-8 入塾前の欄に入力欄・ボタン（「詳細を見る」を含む）は無く、書込みは0件（旧詳細で読めた点数・合計・順位は欄にある。コメント・成長比較・学年平均の比較は入塾前の記録ではサーバーが出さない）');
    }
    // T13-9: 入塾前なし（印を付けるサーバーで0件）
    {
      const sb = loadSandbox(handlers({ getScoreHistory: () => ({ ok: true, history: HISTORY, enrollmentMarked: true }) }), { stored: KEY_A });
      await tick(6); await pick(sb, 0); await open(sb);
      check_(el(sb, 'enrollmentSection').hidden === false && cards(sb).length === 0 && /入塾前の点数はまだ登録されていません/.test(flatten(el(sb, 'enrollmentScores'))) &&
        el(sb, 'historyList').children.length === 2, 'T13-9 入塾前が未登録なら「入塾前の点数はまだ登録されていません」、通常の一覧はそのまま');
    }
    // T13-10: 入塾前だけ
    {
      const sb = loadSandbox(handlers({ getScoreHistory: () => ({ ok: true, history: [ENR_A], enrollmentMarked: true }) }), { stored: KEY_A });
      await tick(6); await pick(sb, 0); await open(sb);
      check_(cards(sb).length === 1 && el(sb, 'historyList').textContent === 'ほかのテストの結果はまだありません。', 'T13-10 入塾前だけの生徒は入塾前を表示し、一覧は「ほかのテストの結果はまだありません」');
    }
    // T13-11: 古いサーバー（enrollmentMarked なし）では従来の1つの一覧のまま（「未登録」と誤って出さない）
    {
      const OLD = MIXED.map((h) => { const o = Object.assign({}, h); delete o.is_enrollment; delete o.registered_grade; return o; });
      const sb = loadSandbox(handlers({ getScoreHistory: () => ({ ok: true, history: OLD }) }), { stored: KEY_A });
      await tick(6); await pick(sb, 0); await open(sb);
      check_(el(sb, 'enrollmentSection').hidden === true && cards(sb).length === 0 && el(sb, 'historyList').children.length === 4 &&
        !/まだ登録されていません/.test(flatten(el(sb, 'step-score-history'))), 'T13-11 印の無い古いサーバーの応答では欄を出さず、全件を従来どおり一覧に並べる');
      const HV = sb.context.ScoreHistoryView;
      const s = HV.splitEnrollmentHistory(MIXED, false);
      const s2 = HV.splitEnrollmentHistory(MIXED, true);
      check_(s.enrollment === null && s.others.length === 4 && s2.enrollment.length === 2 && s2.others.length === 2 &&
        HV.splitEnrollmentHistory([{ test_id: 'X', test_name: '入塾前テスト' }], true).enrollment.length === 0, 'T13-12 helper: 区分は is_enrollment だけ（名前に「入塾前」があっても通常扱い）');
    }
    // T13-13: 取得失敗（自動再試行の分も失敗）→ 再読み込みの案内。前に出ていた入塾前は残さない
    {
      let k = 0;
      const sb = loadSandbox(handlers({ getScoreHistory: () => { k++; return k === 1 ? { ok: true, history: MIXED, enrollmentMarked: true } : { __networkError: true }; } }), { stored: KEY_A });
      await tick(6); await pick(sb, 0); await open(sb);
      sb.context.ScoreAppUi.backToTestsFromHistory();
      await tick(4);
      await open(sb);
      check_(activeStep(sb) === 'tests' && /もう一度「これまでの結果を見る」/.test(el(sb, 'testsMessage').textContent) && cards(sb).length === 0 &&
        el(sb, 'enrollmentSection').hidden === true, 'T13-13 取得に失敗したら再読み込みを案内し、前回の入塾前の表示は残さない');
    }
    // T13-14..16: 共用端末の生徒切替・遅れて届いた応答
    {
      const dA = deferred();
      let first = true;
      const sb = loadSandbox(handlers({ getScoreHistory: (p) => {
        if (p.studentId === 'S9001' && first) { first = false; return dA.promise; }
        return p.studentId === 'S9001' ? { ok: true, history: MIXED, enrollmentMarked: true } : { ok: true, history: HISTORY, enrollmentMarked: true };
      } }), { stored: KEY_A });
      await tick(6); await pick(sb, 0);
      sb.context.ScoreAppUi.showScoreHistory(); // 生徒Aの要求（遅れて届く）
      await tick(4);
      sb.context.ScoreAppUi.backToSearch();
      await pick(sb, 1);
      await open(sb);
      dA.resolve({ ok: true, history: MIXED, enrollmentMarked: true });
      await tick(12);
      check_(el(sb, 'historyStudentLabel').textContent === '合成生徒B さん' && cards(sb).length === 0 && /まだ登録されていません/.test(flatten(el(sb, 'enrollmentScores'))) &&
        el(sb, 'historyList').children.length === 2, 'T13-14 生徒切替の後に届いた前の生徒の入塾前の点数は表示しない');
      sb.context.ScoreAppUi.backToTestsFromHistory();
      sb.context.ScoreAppUi.backToSearch();
      check_(cards(sb).length === 0 && el(sb, 'enrollmentScores').children.length === 0 && el(sb, 'enrollmentSection').hidden === true,
        'T13-15 生徒を選び直す画面へ戻った時点で、前の生徒の入塾前の点数は消えている');
      await pick(sb, 0); await open(sb);
      check_(el(sb, 'historyStudentLabel').textContent === '合成生徒A さん' && cards(sb).length === 2, 'T13-16 （対照）生徒Aを選び直せば生徒Aの入塾前の点数が出る');
    }
    {
      const d1 = deferred();
      let k = 0;
      const sb = loadSandbox(handlers({ getScoreHistory: () => { k++; return k === 1 ? d1.promise : { ok: true, history: HISTORY, enrollmentMarked: true }; } }), { stored: KEY_A });
      await tick(6); await pick(sb, 0);
      sb.context.ScoreAppUi.showScoreHistory();
      await tick(2);
      await open(sb); // 二重タップ: 2回目の応答が先に届く
      d1.resolve({ ok: true, history: MIXED, enrollmentMarked: true });
      await tick(12);
      check_(cards(sb).length === 0 && el(sb, 'historyList').children.length === 2, 'T13-17 同じ生徒でも、新しい要求の後に届いた古い応答は表示しない');
    }
    // T13-18..19: 生徒リンク（本人分だけ。閲覧のみ・入力可の両方）
    for (const access of ['view', 'entry']) {
      const sb = loadSandbox(handlers({
        verifyHomeAccess: (p) => (p.homeToken === HS ? { ok: true, student: STU_A, expiresAt: '2027-11-27T00:00:00.000Z', access: access } : { ok: false, error: 'x', errorCode: 'HOME_ACCESS_DENIED' }),
        getScoreHistory: (p) => (p.homeToken === HS ? { ok: true, history: MIXED, enrollmentMarked: true } : { ok: false, error: 'x', errorCode: 'HOME_ACCESS_DENIED' })
      }), { hash: '#hs=' + HS });
      await tick(12);
      await open(sb);
      const g = calls(sb, 'getScoreHistory');
      check_(activeStep(sb) === 'score-history' && cards(sb).length === 2 && g.length === 1 && g[0].payload.homeToken === HS && g[0].payload.studentId === 'S9001' &&
        calls(sb, 'searchScoreEntryStudents').length === 0 && writes(sb).length === 0,
        'T13-' + (access === 'view' ? '18 閲覧のみ' : '19 入力可') + 'のリンク: 本人分の入塾前の点数を表示（homeTokenで取得、名前検索なし、書込み0）');
    }
  }

  console.log('=== history_view_ui_test.js: PASS=' + pass + ' FAIL=' + fail + ' ===');
  process.exit(fail === 0 ? 0 : 1);
})().catch((e) => { console.error(e); process.exit(1); });
