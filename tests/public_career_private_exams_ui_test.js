// CAREER-PRIVATE-EXAMS-2 (2026-11-30): Public UI of the 中3 私立受験校・受験日 entry from a registered classroom browser and the
// student's own 入力可 link, beside the unchanged B3 link (same list). Harness copied from tests/public_career_targets_ui_test.js
// (fake DOM from the real index.html, the real scripts in node:vm, a fetch mock whose handlers may answer later).
// Synthetic students, schools and links only; no network, no real data.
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
  'avg-tests', 'avg-form', 'avg-confirm', 'avg-done', 'grade-select', 'grade-form', 'grade-confirm', 'grade-done', 'private-exams', 'target-schools',
  'career-targets', 'career-edit', 'career-confirm', 'moved', 'classroom-register'];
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


// ===================================================================================================================
// CAREER-PRIVATE-EXAMS-2 (2026-11-30): 中3の私立受験校・受験日を、教室端末・入力可リンクからも入力する（B3は従来どおり）。
// A small synthetic server shares ONE list per student between the 3 entrances (like student_private_exams + el_pe_state +
// the teacher permission 'privateExams': open until 入力完了, a permission keeps the list open for several saves and the
// next 入力完了 consumes it).
// ===================================================================================================================
const { verifySession } = require('./classroom_test_env');
const STU_C = { studentId: 'S9003', displayName: '合成生徒C', grade: '中3' };
const HSE = 'hs1_' + '4e'.repeat(32);
function makePeServer(init) {
  const db = {}; // sid -> { rows: [{privateExamId, schoolName, courseName, examDate}], phase: 'new'|'editing'|'done'|'legacy', granted }
  let nextId = 1;
  const get = (sid) => (db[sid] = db[sid] || Object.assign({ rows: [], phase: 'new', granted: false }, (init || {})[sid] || {}));
  const open = (d) => d.granted || d.phase === 'new' || d.phase === 'editing';
  const sidOf = (p) => (p.homeToken === HSE ? 'S9002' : (p.accessToken === PE_TOKEN ? 'S9002' : p.studentId));
  const nameOf = (sid) => (sid === 'S9002' ? '合成生徒B' : sid === 'S9003' ? '合成生徒C' : '合成生徒' + sid);
  const out = (sid, extra) => {
    const d = get(sid);
    return Object.assign({ ok: true, studentId: sid, displayName: nameOf(sid), examYear: 2027, today: '2026-11-30', maxPrivateExams: 10,
      privateExams: d.rows.map((r) => Object.assign({}, r)), entryState: open(d) ? 'open' : 'locked', editGranted: d.granted }, extra || {});
  };
  const save = (p) => {
    const sid = sidOf(p); const d = get(sid);
    if (!open(d)) return { ok: false, error: '登録済みの内容は変更できません。修正が必要な場合は先生に伝えてください。', errorCode: 'EDIT_LOCKED' };
    let id = p.privateExamId;
    if (id) { const r = d.rows.filter((x) => x.privateExamId === id)[0]; Object.assign(r, { schoolName: p.schoolName, courseName: p.courseName, examDate: p.examDate }); }
    else { id = 'PE' + (9000 + nextId++); d.rows.push({ privateExamId: id, schoolName: p.schoolName, courseName: p.courseName, examDate: p.examDate }); }
    if (d.phase === 'new') d.phase = 'editing';
    return out(sid, { savedPrivateExamId: id });
  };
  const del = (p) => {
    const sid = sidOf(p); const d = get(sid);
    if (!open(d)) return { ok: false, error: 'locked', errorCode: 'EDIT_LOCKED' };
    d.rows = d.rows.filter((x) => x.privateExamId !== p.privateExamId);
    return out(sid);
  };
  const complete = (p) => {
    const sid = sidOf(p); const d = get(sid);
    if (open(d)) { d.granted = false; d.phase = 'done'; }
    return out(sid);
  };
  const b3 = (fn) => (p) => (p.accessToken === PE_TOKEN ? fn(p) : { ok: false, error: 'この専用リンクは使えません。', errorCode: 'PRIVATE_EXAM_ACCESS_DENIED' });
  return {
    db, get,
    handlers: {
      getStudentPrivateExamsEntry: (p) => out(sidOf(p)),
      saveStudentPrivateExamEntry: save,
      deleteStudentPrivateExamEntry: del,
      completeStudentPrivateExamsEntry: complete,
      listStudentPrivateExams: b3((p) => out(sidOf(p))),
      saveStudentPrivateExam: b3(save),
      deleteStudentPrivateExam: b3(del),
      completeStudentPrivateExams: b3(complete)
    }
  };
}
const ENTRY_ACTIONS = ['getStudentPrivateExamsEntry', 'saveStudentPrivateExamEntry', 'deleteStudentPrivateExamEntry', 'completeStudentPrivateExamsEntry'];
const B3_ACTIONS = ['listStudentPrivateExams', 'saveStudentPrivateExam', 'deleteStudentPrivateExam', 'completeStudentPrivateExams'];
const peCalls = (sb, list) => sb.fetchState.calls.filter((c) => list.indexOf(c.action) !== -1);
const peCards = (sb) => el(sb, 'privateExamList').children;
const peCard = (sb, i) => { const c = peCards(sb)[i].children; return { title: c[0], school: c[2], course: c[4], date: c[6], message: c[8], saveBtn: c[9], deleteBtn: c[10] }; };
function fillRow(sb, i, school, course, date) { const c = peCard(sb, i); c.school.value = school; c.course.value = course; c.date.value = date; }
const peMsg = (sb) => el(sb, 'privateExamsMessage').textContent;
const withC = (h) => Object.assign({}, h, { searchScoreEntryStudents: () => ({ ok: true, students: [STU_A, STU_B, STU_C] }) });
const entryVerify = (features, access) => (p) => (p.homeToken === HSE ? Object.assign({ ok: true, student: { studentId: 'S9002', displayName: '合成生徒B', grade: '中3' }, expiresAt: '2027-11-27T00:00:00.000Z', access: access || 'entry' }, features ? { features: features } : {}) : { ok: false, error: 'x', errorCode: 'HOME_ACCESS_DENIED' });

(async () => {
  // ---- P: 教室端末（登録済み）
  {
    const srv = makePeServer();
    const sb = loadSandbox(withC(handlers(srv.handlers)));
    await tick(6);
    await pick(sb, 0); // 中2
    check_(el(sb, 'showPrivateExamsBtn').hidden === true, 'P1 中2には「私立受験校・受験日を入力する」を出さない');
    sb.context.ScoreAppUi.backToSearch();
    await pick(sb, 1); // 中3 (B)
    check_(el(sb, 'showPrivateExamsBtn').hidden === false && fs.readFileSync(path.join(PUBLIC_DIR, 'index.html'), 'utf8').indexOf('onclick="ScoreAppUi.showPrivateExams()">私立受験校・受験日を入力する</button>') !== -1, 'P2 教室端末で中3を選ぶと「私立受験校・受験日を入力する」');
    sb.context.ScoreAppUi.showPrivateExams();
    await tick(10);
    const g = calls(sb, 'getStudentPrivateExamsEntry');
    const inner = g.length ? JSON.parse(g[0].payload.signed) : {};
    check_(activeStep(sb) === 'private-exams' && g.length === 1 && verifySession(g[0].payload, 'getStudentPrivateExamsEntry') && inner.studentId === 'S9002' && !('accessToken' in inner) && !('homeToken' in g[0].payload),
      'P3 教室の署名付きセッションで、選んだ生徒の一覧を取得（B3トークン・生徒リンクは付けない）');
    check_(peCalls(sb, B3_ACTIONS).length === 0 && el(sb, 'privateExamsStudentLabel').textContent === '合成生徒B さん' && peCards(sb).length === 1 && el(sb, 'addPrivateExamBtn').hidden === false,
      'P4 B3のactionは使わない。生徒名を表示し、空の一覧に入力欄1つと「受験校を追加」');
    check_(el(sb, 'privateExamsBackBtn').textContent === 'メニューに戻る' && /1校ずつ/.test(el(sb, 'privateExamsHint').textContent) && !/専用リンク/.test(el(sb, 'privateExamsHint').textContent),
      'P5 教室用の案内（専用リンクの注意は出さない）と「メニューに戻る」');
    // 1校目を保存
    fillRow(sb, 0, '合成私立甲高校', '特進コース', '2027-02-10');
    peCard(sb, 0).saveBtn.click();
    await tick(10);
    const sv = calls(sb, 'saveStudentPrivateExamEntry');
    const svInner = sv.length ? JSON.parse(sv[0].payload.signed) : {};
    check_(sv.length === 1 && verifySession(sv[0].payload, 'saveStudentPrivateExamEntry') && svInner.studentId === 'S9002' && svInner.schoolName === '合成私立甲高校' && svInner.courseName === '特進コース' && svInner.examDate === '2027-02-10' && !('privateExamId' in svInner) && !('accessToken' in svInner),
      'P6 1校ずつ保存（学校名・学科コース・受験日、新規はidなし）');
    check_(/保存しました/.test(peMsg(sb)) && peCard(sb, 0).saveBtn.textContent === 'この内容で更新する' && el(sb, 'completePrivateExamsBtn').hidden === false, 'P7 保存後は更新ボタンと「入力を完了する」');
    // 必須の確認（送らない）
    sb.context.ScoreAppUi.addPrivateExamRow();
    fillRow(sb, 1, '', '', '2027-02-11');
    peCard(sb, 1).saveBtn.click();
    await tick(4);
    check_(calls(sb, 'saveStudentPrivateExamEntry').length === 1 && /学校名を入力/.test(peCard(sb, 1).message.textContent), 'P8 学校名が空なら送らない');
    peCard(sb, 1).deleteBtn.click(); // 未保存の欄を取り消す
    sb.context.ScoreAppUi.backToTestsFromPrivateExams();
    check_(activeStep(sb) === 'tests' && el(sb, 'testsStudentLabel').textContent === '合成生徒B さん' && peCards(sb).length === 0 && el(sb, 'showPrivateExamsBtn').hidden === false,
      'P9 「メニューに戻る」で同じ生徒のメニューへ（一覧の表示は残さない）');
    sb.context.ScoreAppUi.showPrivateExams();
    await tick(10);
    check_(peCards(sb).length === 1 && peCard(sb, 0).school.value === '合成私立甲高校', 'P10 開き直すとサーバーの一覧（保存済みの1校）');
    sb.context.ScoreAppUi.completePrivateExams();
    await tick(10);
    const cp = calls(sb, 'completeStudentPrivateExamsEntry');
    check_(cp.length === 1 && verifySession(cp[0].payload, 'completeStudentPrivateExamsEntry') && JSON.parse(cp[0].payload.signed).studentId === 'S9002' && /入力を完了しました/.test(peMsg(sb)) &&
      peCard(sb, 0).school.disabled === true && peCard(sb, 0).saveBtn.hidden === true && el(sb, 'addPrivateExamBtn').hidden === true && el(sb, 'completePrivateExamsBtn').hidden === true,
      'P11 入力完了で一覧全体がロック（入力欄・追加・完了を出さない）');
    // 共用端末: 生徒切替と遅れて届いた一覧
    const late = deferred();
    sb.fetchState.handlers.getStudentPrivateExamsEntry = (p) => (p.studentId === 'S9003' ? { ok: true, studentId: 'S9003', displayName: '合成生徒C', examYear: 2027, today: '2026-11-30', maxPrivateExams: 10, privateExams: [], entryState: 'open', editGranted: false } : late.promise);
    sb.context.ScoreAppUi.backToTestsFromPrivateExams();
    sb.context.ScoreAppUi.showPrivateExams(); // B again: the reply is held back
    await tick(4);
    sb.context.ScoreAppUi.backToSearch(); // 利用終了・生徒切替
    check_(peCards(sb).length === 0 && el(sb, 'privateExamsStudentLabel').textContent === '' && activeStep(sb) === 'search', 'P12 「利用終了・生徒切替」で前の生徒の一覧と名前を消す');
    await pick(sb, 2); // 中3 (C)
    sb.context.ScoreAppUi.showPrivateExams();
    await tick(10);
    late.resolve({ ok: true, studentId: 'S9002', displayName: '合成生徒B', examYear: 2027, today: '2026-11-30', maxPrivateExams: 10, privateExams: [{ privateExamId: 'PE9001', schoolName: '合成私立甲高校', courseName: '', examDate: '2027-02-10' }], entryState: 'locked', editGranted: false });
    await tick(10);
    check_(el(sb, 'privateExamsStudentLabel').textContent === '合成生徒C さん' && peCards(sb).length === 1 && peCard(sb, 0).school.value === '' && peCard(sb, 0).school.disabled === false,
      'P13 前の生徒の遅れた一覧は次の生徒に表示しない');
    // 未保存の入力は次の生徒に残らない
    fillRow(sb, 0, '合成私立乙高校', '', '2027-02-12');
    sb.context.ScoreAppUi.backToSearch();
    await pick(sb, 1);
    sb.fetchState.handlers.getStudentPrivateExamsEntry = (p) => ({ ok: true, studentId: p.studentId === 'S9002' ? 'S9003' : p.studentId, displayName: 'x', examYear: 2027, today: '2026-11-30', maxPrivateExams: 10, privateExams: [], entryState: 'open', editGranted: false });
    sb.context.ScoreAppUi.showPrivateExams();
    await tick(10);
    check_(peCards(sb).length === 0 && el(sb, 'addPrivateExamBtn').hidden === true && /読み込めませんでした/.test(peMsg(sb)), 'P14 別の生徒の一覧が返っても表示しない（追加・保存の導線も出さない）');
  }
  // ---- R: 講師の再編集許可（同じ一覧を複数校直し、次の入力完了で再ロック）
  {
    const srv = makePeServer({ S9002: { rows: [{ privateExamId: 'PE8001', schoolName: '合成私立甲高校', courseName: '', examDate: '2027-02-10' }, { privateExamId: 'PE8002', schoolName: '合成私立乙高校', courseName: '', examDate: '2027-02-11' }], phase: 'done', granted: true } });
    const sb = loadSandbox(handlers(srv.handlers));
    await tick(6);
    await pick(sb, 1);
    sb.context.ScoreAppUi.showPrivateExams();
    await tick(10);
    check_(/先生の許可で修正できます/.test(peMsg(sb)) && peCard(sb, 0).school.disabled === false && el(sb, 'completePrivateExamsBtn').hidden === false, 'R1 許可中は修正できる旨を表示し、入力欄を開く');
    fillRow(sb, 0, '合成私立甲高校', '特進', '2027-02-10');
    peCard(sb, 0).saveBtn.click();
    await tick(10);
    check_(srv.get('S9002').granted === true && peCard(sb, 1).school.disabled === false && /保存しました/.test(peMsg(sb)), 'R2 1校目を直しても許可は残り、2校目も直せる');
    fillRow(sb, 1, '合成私立乙高校', '', '2027-02-12');
    peCard(sb, 1).saveBtn.click();
    await tick(10);
    sb.context.ScoreAppUi.completePrivateExams();
    await tick(10);
    check_(calls(sb, 'saveStudentPrivateExamEntry').length === 2 && srv.get('S9002').granted === false && srv.get('S9002').phase === 'done' && peCard(sb, 0).school.disabled === true,
      'R3 2校を順に直し、次の入力完了で再ロック');
    // ロック中の保存（他の画面で完了済み）は再送せず読み直す
    srv.get('S9002').phase = 'editing';
    sb.context.ScoreAppUi.backToTestsFromPrivateExams();
    sb.context.ScoreAppUi.showPrivateExams();
    await tick(10);
    srv.get('S9002').phase = 'done';
    fillRow(sb, 0, '合成私立丙高校', '', '2027-02-13');
    peCard(sb, 0).saveBtn.click();
    await tick(12);
    check_(calls(sb, 'saveStudentPrivateExamEntry').length === 3 && /先生に伝えて/.test(peMsg(sb)) && peCard(sb, 0).school.disabled === true && srv.get('S9002').rows[0].schoolName === '合成私立甲高校',
      'R4 別の入口で入力完了された後の保存はEDIT_LOCKED（再送せず読み直してロック表示、上書きなし）');
  }
  // ---- H: 生徒専用リンク
  {
    const srv = makePeServer();
    const sb = loadSandbox(handlers(Object.assign({}, srv.handlers, { verifyHomeAccess: entryVerify({ targetSchoolsEntry: true, privateExamsEntry: true }) })), { hash: '#hs=' + HSE, classroomEnv: { page: 'link', classroom: false } });
    await tick(12);
    check_(activeStep(sb) === 'tests' && el(sb, 'showPrivateExamsBtn').hidden === false, 'H1 入力可リンク（中3、入力に対応したGAS）は「私立受験校・受験日を入力する」');
    sb.context.ScoreAppUi.showPrivateExams();
    await tick(10);
    const g = calls(sb, 'getStudentPrivateExamsEntry');
    check_(g.length === 1 && g[0].payload.homeToken === HSE && !('classroomSession' in g[0].payload) && !('signed' in g[0].payload) && !('accessToken' in g[0].payload) && el(sb, 'privateExamsStudentLabel').textContent === '合成生徒B さん',
      'H2 入力可リンクでは生徒リンクだけを付けて送る（教室の登録・B3トークンは使わない）');
    fillRow(sb, 0, '合成私立甲高校', '', '2027-02-10');
    peCard(sb, 0).saveBtn.click();
    await tick(10);
    check_(calls(sb, 'saveStudentPrivateExamEntry').length === 1 && calls(sb, 'saveStudentPrivateExamEntry')[0].payload.homeToken === HSE && /保存しました/.test(peMsg(sb)), 'H3 入力可リンクから保存できる');
    sb.context.ScoreAppUi.backToTestsFromPrivateExams();
    check_(activeStep(sb) === 'tests' && el(sb, 'testsStudentLabel').textContent === '合成生徒B さん' && el(sb, 'showPrivateExamsBtn').hidden === false, 'H4 「メニューに戻る」で同じ生徒のメニュー（リンクは終了しない）');
    // the link is revoked meanwhile: the page ends (HomeAuth), nothing else shown
    sb.fetchState.handlers.getStudentPrivateExamsEntry = () => ({ ok: false, error: 'このリンクは使えません。', errorCode: 'HOME_ACCESS_DENIED' });
    sb.context.ScoreAppUi.showPrivateExams();
    await tick(10);
    check_(activeStep(sb) === 'home' && peCards(sb).length === 0, 'H5 失効済みのリンクでは終了画面（一覧は出さない）');

    const sbOld = loadSandbox(handlers(Object.assign({}, srv.handlers, { verifyHomeAccess: entryVerify({ targetSchoolsEntry: true }) })), { hash: '#hs=' + HSE, classroomEnv: { page: 'link', classroom: false } });
    await tick(12);
    check_(el(sbOld, 'showPrivateExamsBtn').hidden === true, 'H6 私立の入力に対応していないGAS（featuresにprivateExamsEntryなし）では出さない');
    const sbView = loadSandbox(handlers(Object.assign({}, srv.handlers, { verifyHomeAccess: entryVerify({ targetSchoolsEntry: true, privateExamsEntry: true }, 'view') })), { hash: '#hs=' + HSE, classroomEnv: { page: 'link', classroom: false } });
    await tick(12);
    check_(el(sbView, 'showPrivateExamsBtn').hidden === true, 'H7 閲覧のみリンクには私立の閲覧・入力を出さない');
    sbView.context.ScoreAppUi.showPrivateExams();
    await tick(6);
    check_(peCalls(sbView, ENTRY_ACTIONS.concat(B3_ACTIONS)).length === 0, 'H8 閲覧のみリンクでは私立の通信を送らない');
    check_(sbView.context.ScoreApi && typeof sbView.context.ScoreApi.post === 'function', 'H9 (sandbox) ScoreApi');
    const refused = await sbView.context.ScoreApi.post('saveStudentPrivateExamEntry', { studentId: 'S9002', schoolName: 'x', examDate: '2027-02-10' });
    check_(refused.ok === false && peCalls(sbView, ENTRY_ACTIONS).length === 0, 'H10 閲覧のみリンクでは入口用の保存も送信前に止める');
  }
  // ---- B: 従来のB3リンク
  {
    const srv = makePeServer();
    const sb = loadSandbox(handlers(srv.handlers), { hash: '#pe=' + PE_TOKEN, classroomEnv: { page: 'link', classroom: false } });
    await tick(12);
    const l = calls(sb, 'listStudentPrivateExams');
    check_(activeStep(sb) === 'private-exams' && l.length === 1 && l[0].payload.accessToken === PE_TOKEN && !('studentId' in l[0].payload) && peCalls(sb, ENTRY_ACTIONS).length === 0,
      'B1 B3リンクは従来のactionとaccessTokenだけ（入口用actionは使わない）');
    check_(el(sb, 'privateExamsBackBtn').textContent === '戻る' && /専用リンクは自分だけで使い/.test(el(sb, 'privateExamsHint').textContent), 'B2 B3リンクの案内と「戻る」は従来どおり');
    fillRow(sb, 0, '合成私立甲高校', '', '2027-02-10');
    peCard(sb, 0).saveBtn.click();
    await tick(10);
    const s3 = calls(sb, 'saveStudentPrivateExam');
    check_(s3.length === 1 && s3[0].payload.accessToken === PE_TOKEN && srv.get('S9002').rows.length === 1, 'B3 B3リンクから保存（同じ一覧に入る）');
    sb.context.ScoreAppUi.backToTestsFromPrivateExams();
    check_(activeStep(sb) === 'home' && peCards(sb).length === 0, 'B4 B3リンクの「戻る」は今までどおり終了');
    // 同じ一覧を教室から見る
    const sbC = loadSandbox(handlers(srv.handlers));
    await tick(6);
    await pick(sbC, 1);
    sbC.context.ScoreAppUi.showPrivateExams();
    await tick(10);
    check_(peCards(sbC).length === 1 && peCard(sbC, 0).school.value === '合成私立甲高校', 'B5 B3で入れた1校が教室の一覧にも出る（同じ一覧）');
    // 失効済みB3
    const sbX = loadSandbox(handlers(srv.handlers), { hash: '#pe=pe1_' + '00'.repeat(32), classroomEnv: { page: 'link', classroom: false } });
    await tick(12);
    check_(/この専用リンクは使えません/.test(peMsg(sbX)) && peCards(sbX).length === 0 && el(sbX, 'addPrivateExamBtn').hidden === true, 'B6 失効済みB3リンクは入力欄を出さない');
  }
  // ---- L: 遅れて届いたテスト一覧で、開いた画面からメニューへ戻されない（隔離QAで発見: 入力可リンクは先にメニューを出す）
  {
    const srv = makePeServer();
    const slow = deferred();
    const sb = loadSandbox(handlers(Object.assign({}, srv.handlers, { verifyHomeAccess: entryVerify({ targetSchoolsEntry: true, privateExamsEntry: true }), listAvailableTests: () => slow.promise })),
      { hash: '#hs=' + HSE, classroomEnv: { page: 'link', classroom: false } });
    await tick(12);
    check_(activeStep(sb) === 'tests', 'L1 入力可リンクはテスト一覧の応答前にメニューを出す');
    sb.context.ScoreAppUi.showPrivateExams();
    await tick(10);
    fillRow(sb, 0, '合成私立甲高校', '', '2027-02-10');
    slow.resolve({ ok: true, tests: [{ testId: 'T3', testName: '合成期末' }] });
    await tick(10);
    check_(activeStep(sb) === 'private-exams' && peCard(sb, 0).school.value === '合成私立甲高校' && el(sb, 'testList').children.length === 1,
      'L2 後から届いたテスト一覧で私立の画面からメニューへ戻されない（入力途中の内容もそのまま、一覧は裏で更新）');
    sb.context.ScoreAppUi.backToTestsFromPrivateExams();
    check_(activeStep(sb) === 'tests' && el(sb, 'testList').children.length === 1, 'L3 「メニューに戻る」で届いていたテスト一覧を表示');
    // classroom: the name search still moves on to the menu when the list arrives
    const slow2 = deferred();
    const sbC = loadSandbox(handlers(Object.assign({}, srv.handlers, { listAvailableTests: () => slow2.promise })));
    await tick(6);
    el(sbC, 'studentSearch').value = '合成';
    sbC.context.ScoreAppUi.onStudentSearchInput();
    await tick(10);
    el(sbC, 'studentList').children[1].click();
    await tick(6);
    const waiting = activeStep(sbC);
    slow2.resolve({ ok: true, tests: [{ testId: 'T3', testName: '合成期末' }] });
    await tick(10);
    check_(waiting === 'search' && activeStep(sbC) === 'tests', 'L4 教室の名前選択は従来どおり、テスト一覧が届いたらメニューへ進む');
  }
  // ---- 静的確認
  {
    const api = fs.readFileSync(path.join(PUBLIC_DIR, 'api.js'), 'utf8');
    const homeActions = /var HOME_ACTIONS_ = \[([^\]]*)\]/.exec(api)[1];
    // CAREER-GRADES-3: the 中3 仮評定 actions follow in the same 入力可 / classroom list
    check_(/'getStudentPrivateExamsEntry', 'saveStudentPrivateExamEntry', 'deleteStudentPrivateExamEntry', 'completeStudentPrivateExamsEntry',[^\]]*'saveStudentProvisionalGrade'\];\n?\s*var CLASSROOM_ACTIONS_/.test(api.replace(/\r/g, '')) && homeActions.indexOf('PrivateExam') === -1,
      'S1 api.js：入口用の4 actionは入力可リンクと教室だけ（閲覧のみリンクの一覧には入れない）');
    check_(/var PRIVATE_EXAM_ACTIONS_ = \['listStudentPrivateExams', 'saveStudentPrivateExam', 'deleteStudentPrivateExam', 'completeStudentPrivateExams'\]/.test(api), 'S2 B3の4 actionは従来どおり');
  }
  console.log('=== career_private_exams_ui_test.js: PASS=' + pass + ' FAIL=' + fail + ' ===');
  if (fail) process.exitCode = 1;
})();
