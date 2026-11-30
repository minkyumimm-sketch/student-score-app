// CAREER-TARGET-SCHOOLS-1 (2026-11-30): Public UI of the 中3 都立志望校 entry (classroom browser / 入力可 link / 閲覧のみ link).
// Harness copied from tests/public_open_access_ui_test.js (fake DOM from the real index.html, the real config.js /
// device-auth.js / classroom-auth.js / api.js / history-view.js / app.js in node:vm, a fetch mock whose handlers may answer
// later). Synthetic students, schools and links only; no network, no real data.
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
// CAREER-TARGET-SCHOOLS-1 (2026-11-30): 中3の都立志望校の入力画面（教室端末・入力可リンク・閲覧のみリンク）。
// A small synthetic server (version / status / gap rules like CareerTargetSchools.gs) answers the entry actions.
// ===================================================================================================================
const SCHOOLS = [
  { schoolId: 'HS9001', schoolName: '合成都立A高校', active: true, programs: [{ programId: 'HP9001', departmentName: '普通科', courseName: '', label: '普通科', active: true }] },
  { schoolId: 'HS9002', schoolName: '合成都立B高校', active: true, programs: [
    { programId: 'HP9002', departmentName: '普通科', courseName: '', label: '普通科', active: true },
    { programId: 'HP9003', departmentName: '理数科', courseName: '', label: '理数科', active: true }] },
  { schoolId: 'HS9003', schoolName: '合成都立C高校', active: true, programs: [{ programId: 'HP9004', departmentName: '普通科', courseName: '', label: '普通科', active: true }] }
];
const NAME_OF = { HP9001: '合成都立A高校 普通科', HP9002: '合成都立B高校 普通科', HP9003: '合成都立B高校 理数科', HP9004: '合成都立C高校 普通科' };
const SCHOOL_OF = { HP9001: 'HS9001', HP9002: 'HS9002', HP9003: 'HS9002', HP9004: 'HS9003' };
function makeCareerServer(init) {
  const db = {}; // studentId -> { list: {priority: programId}, ver, status, grantedAt }
  const get = (sid) => (db[sid] = db[sid] || Object.assign({ list: {}, ver: 1, status: 'empty', grantedAt: null }, (init || {})[sid] || {}));
  const entry = (sid, extra) => {
    const d = get(sid);
    const ps = Object.keys(d.list).map(Number).sort();
    const contiguous = ps.length > 0 && ps.every((p, i) => p === i + 1);
    const e = { studentId: sid, displayName: sid === 'S9002' ? '合成生徒B' : '合成生徒' + sid, examYear: 2027, maxPriority: 3, status: d.status,
      editable: d.status === 'empty' || d.status === 'editing' || d.status === 'granted', canComplete: d.status === 'editing' && contiguous, version: 'tsv1-' + sid + '-' + d.ver,
      targetSchools: ps.map((p) => ({ priority: p, programId: d.list[p], schoolId: SCHOOL_OF[d.list[p]], schoolName: NAME_OF[d.list[p]].split(' ')[0], programLabel: NAME_OF[d.list[p]].split(' ')[1], displayName: NAME_OF[d.list[p]], active: true })),
      schools: SCHOOLS };
    if (d.status === 'granted') e.editGrantedAt = d.grantedAt;
    return Object.assign(e, extra || {});
  };
  const sidOf = (p) => (p.homeToken ? 'S9002' : p.studentId);
  return {
    db, get,
    handlers: {
      getStudentTargetSchoolsEntry: (p) => ({ ok: true, entry: entry(sidOf(p)) }),
      saveStudentTargetSchools: (p) => {
        const sid = sidOf(p); const d = get(sid);
        if (p.expectedVersion !== 'tsv1-' + sid + '-' + d.ver) return { ok: false, error: '志望校の内容が別の画面から更新されています。最新の内容を読み込み直してください。', errorCode: 'CONFLICT' };
        if (d.status === 'done') return { ok: false, error: '登録済みの内容は変更できません。修正が必要な場合は先生に伝えてください。', errorCode: 'EDIT_LOCKED' };
        const list = {}; p.slots.forEach((s) => { if (s.programId) list[s.priority] = s.programId; });
        const changed = JSON.stringify(list) !== JSON.stringify(d.list);
        let reedited = false;
        if (changed) { d.list = list; d.ver++; if (d.status === 'granted') { d.status = 'done'; d.grantedAt = null; reedited = true; } else d.status = 'editing'; }
        return { ok: true, entry: entry(sid, { saved: changed, reedited: reedited }) };
      },
      completeStudentTargetSchools: (p) => {
        const sid = sidOf(p); const d = get(sid);
        if (p.expectedVersion !== 'tsv1-' + sid + '-' + d.ver) return { ok: false, error: 'conflict', errorCode: 'CONFLICT' };
        d.status = 'done';
        return { ok: true, entry: entry(sid) };
      },
      getStudentTargetSchoolsView: () => ({ ok: true, view: { examYear: 2027, today: '2026-11-30', targetLabel: '60％合格目安', esatjUsed: null, grade: null, targetSchools: [] } })
    }
  };
}
const careerCalls = (sb) => sb.fetchState.calls.filter((c) => /TargetSchools/.test(c.action || ''));
const slotCards = (sb) => el(sb, 'careerSlots').children.filter((c) => /career-slot/.test(c.className));
const findIn = (node, pred) => { let r = null; (function w(n) { if (!n || r) return; if (pred(n)) { r = n; return; } (n.children || []).forEach(w); })(node); return r; };
const searchIn = (card) => findIn(card, (n) => /career-search/.test(n.className || ''));
const candidatesIn = (card) => findIn(card, (n) => /career-candidates/.test(n.className || ''));
const programsIn = (card) => findIn(card, (n) => /career-programs/.test(n.className || ''));
const buttonIn = (card, text) => findIn(card, (n) => n.tagName === 'BUTTON' && n.textContent === text);
function typeSchool(sb, slotIndex, text) {
  const input = searchIn(slotCards(sb)[slotIndex]);
  input.value = text;
  input.oninput();
}
function pickCandidate(sb, slotIndex, n) { candidatesIn(slotCards(sb)[slotIndex]).children[n || 0].click(); }
const listText = (sb) => el(sb, 'careerList').children.map((r) => r.children.map((c) => c.textContent).join('=')).join(' / ');

(async () => {
  // ---- C: 教室端末（登録済み）
  {
    const srv = makeCareerServer();
    const sb = loadSandbox(handlers(srv.handlers));
    await tick(6);
    await pick(sb, 0); // 中2
    // CAREER-GRADES-3 (2026-11-30, spec change): 中1・中2 also get the entry on a registered classroom browser.
    check_(el(sb, 'showCareerTargetsBtn').hidden === false && el(sb, 'showTargetSchoolsBtn').hidden === true, 'C1 中2にも教室では「都立志望校を入力・確認する」（CAREER-GRADES-3）・読み取り専用の「志望校を見る」は出さない');
    sb.context.ScoreAppUi.backToSearch();
    await pick(sb, 1); // 中3
    check_(el(sb, 'showCareerTargetsBtn').hidden === false && el(sb, 'showTargetSchoolsBtn').hidden === true,
      'C2 教室端末で中3を選ぶと「都立志望校を入力・確認する」（読み取り専用の「志望校を見る」は出さない）');
    sb.context.ScoreAppUi.showCareerTargets();
    await tick(10);
    const g = careerCalls(sb).filter((c) => c.action === 'getStudentTargetSchoolsEntry');
    check_(activeStep(sb) === 'career-targets' && g.length === 1 && g[0].payload.studentId === 'S9002' && require('./classroom_test_env').verifySession(g[0].payload, 'getStudentTargetSchoolsEntry') && !('homeToken' in g[0].payload),
      'C3 一覧は教室の署名付きセッションで選んだ生徒の分を取得');
    check_(el(sb, 'careerStudentLabel').textContent === '合成生徒B さん' && listText(sb) === '第1志望=（未選択） / 第2志望=（未選択） / 第3志望=（未選択）' && /未登録/.test(el(sb, 'careerStatus').textContent) &&
      el(sb, 'careerEditBtn').hidden === false && el(sb, 'careerCompleteBtn').hidden === true && el(sb, 'careerViewBtn').hidden === false,
      'C4 一覧：生徒名・第1〜第3志望（未選択）・状態（未登録）・「選ぶ・変更する」・「内申・必要当日点を見る」（保存前でも）');
    sb.context.ScoreAppUi.careerStartEdit();
    check_(activeStep(sb) === 'career-edit' && slotCards(sb).length === 3, 'C5 選ぶ画面は第1〜第3の3欄');
    typeSchool(sb, 0, '合成都立Ａ'); // full-width letter: normalized
    check_(candidatesIn(slotCards(sb)[0]).children.map((c) => c.textContent).join(',') === '合成都立A高校', 'C6 学校名の一部（全角も可）で既存の都立マスタから検索');
    pickCandidate(sb, 0);
    check_(/選択中：合成都立A高校 普通科/.test(findIn(slotCards(sb)[0], (n) => /career-current/.test(n.className || '')).textContent) && !programsIn(slotCards(sb)[0]),
      'C7 学科・コースが1件の学校は自動で選ばれる');
    typeSchool(sb, 2, 'B高校');
    pickCandidate(sb, 2);
    check_(/学科・コースを選んでください/.test(findIn(slotCards(sb)[2], (n) => /career-current/.test(n.className || '')).textContent) && programsIn(slotCards(sb)[2]).children.length === 2,
      'C8 複数の学科がある学校は本人が選ぶ（2件表示）');
    sb.context.ScoreAppUi.careerToConfirm();
    check_(activeStep(sb) === 'career-edit' && /第3志望の学科・コースを選んでください/.test(el(sb, 'careerEditMessage').textContent), 'C9 学科を選ばずに確認へは進めない');
    programsIn(slotCards(sb)[2]).children[1].click();
    typeSchool(sb, 2, 'B高校');
    pickCandidate(sb, 2); // the same school again -> department cleared
    check_(/学科・コースを選んでください/.test(findIn(slotCards(sb)[2], (n) => /career-current/.test(n.className || '')).textContent), 'C10 高校を選び直すと学科も選び直し');
    programsIn(slotCards(sb)[2]).children[1].click();
    typeSchool(sb, 1, '存在しない学校');
    check_(/候補がありません。一覧にない学校・学科は先生に伝えてください。この欄は空けたまま保存できます。/.test(flatten(candidatesIn(slotCards(sb)[1]))), 'C11 候補がないときは先生に伝える案内（空けたまま保存できる）');
    sb.context.ScoreAppUi.careerToConfirm();
    const conf = el(sb, 'careerConfirmRows').children.map((r) => r.children.map((c) => c.textContent).join('=')).join(' / ');
    check_(activeStep(sb) === 'career-confirm' && el(sb, 'careerConfirmStudent').textContent === '合成生徒B さん' && conf === '第1志望=合成都立A高校 普通科 / 第2志望=（空欄） / 第3志望=合成都立B高校 理数科' &&
      el(sb, 'careerSaveBtn').textContent === '保存する', 'C12 確認：生徒名を大きく・第1〜第3（第2は空欄のまま、詰めない）');
    sb.context.ScoreAppUi.careerSave();
    await tick(10);
    const sv = careerCalls(sb).filter((c) => c.action === 'saveStudentTargetSchools');
    check_(sv.length === 1 && JSON.stringify(sv[0].payload.slots) === JSON.stringify([{ priority: 1, programId: 'HP9001' }, { priority: 2, programId: '' }, { priority: 3, programId: 'HP9003' }]) &&
      sv[0].payload.expectedVersion === 'tsv1-S9002-1' && !('editGrantedAt' in sv[0].payload) && require('./classroom_test_env').verifySession(sv[0].payload, 'saveStudentTargetSchools'),
      'C13 保存は3欄すべて（空欄は明示）＋一覧の版を1回だけ送る');
    check_(activeStep(sb) === 'career-targets' && listText(sb) === '第1志望=合成都立A高校 普通科 / 第2志望=（未選択） / 第3志望=合成都立B高校 理数科' && /保存しました/.test(el(sb, 'careerMessage').textContent) &&
      /入力中/.test(el(sb, 'careerStatus').textContent) && el(sb, 'careerCompleteBtn').hidden === false, 'C14 保存後は同じ生徒の一覧（入力中・「入力を完了する」）');
    sb.context.ScoreAppUi.careerComplete();
    await tick(6);
    check_(careerCalls(sb).filter((c) => c.action === 'completeStudentTargetSchools').length === 0 && /第2志望が空いています/.test(el(sb, 'careerMessage').textContent) && /下書きはそのまま/.test(el(sb, 'careerMessage').textContent),
      'C15 欠番があると入力完了しない（該当欄を示す・送信しない・下書きは保持）');
    // duplicate
    sb.context.ScoreAppUi.careerStartEdit();
    typeSchool(sb, 1, 'A高校'); pickCandidate(sb, 1);
    sb.context.ScoreAppUi.careerToConfirm();
    check_(activeStep(sb) === 'career-edit' && /同じ学校・学科が第1志望と第2志望/.test(el(sb, 'careerEditMessage').textContent), 'C16 同じ学科の重複は確認へ進めない');
    typeSchool(sb, 1, 'C高校'); pickCandidate(sb, 1);
    sb.context.ScoreAppUi.careerToConfirm();
    // someone else changed the list meanwhile -> CONFLICT -> reload
    srv.get('S9002').ver++;
    sb.context.ScoreAppUi.careerSave();
    await tick(12);
    check_(activeStep(sb) === 'career-targets' && /別の画面/.test(el(sb, 'careerMessage').textContent) && careerCalls(sb).filter((c) => c.action === 'getStudentTargetSchoolsEntry').length === 2,
      'C17 競合（CONFLICT）は書き込まず、最新の一覧を開き直す');
    sb.context.ScoreAppUi.careerStartEdit();
    typeSchool(sb, 1, 'C高校'); pickCandidate(sb, 1);
    sb.context.ScoreAppUi.careerToConfirm();
    sb.context.ScoreAppUi.careerSave();
    await tick(10);
    check_(el(sb, 'careerCompleteBtn').hidden === false, 'C18 （前提）第1〜第3がそろった下書き');
    sb.context.ScoreAppUi.careerComplete();
    await tick(10);
    check_(/入力完了/.test(el(sb, 'careerStatus').textContent) && el(sb, 'careerEditBtn').hidden === true && el(sb, 'careerCompleteBtn').hidden === true && /入力を完了しました/.test(el(sb, 'careerMessage').textContent),
      'C19 入力完了後は「選ぶ・変更する」を出さない（変更は先生へ）');
    // view
    sb.context.ScoreAppUi.careerShowView();
    await tick(8);
    check_(activeStep(sb) === 'target-schools' && calls(sb, 'getStudentTargetSchoolsView').length === 1, 'C20 「内申・必要当日点を見る」で既存の生徒向け表示を開く（押したときだけ）');
    sb.context.ScoreAppUi.backToTestsFromTargetSchools();
    check_(activeStep(sb) === 'career-targets' && /入力完了/.test(el(sb, 'careerStatus').textContent), 'C21 表示から戻ると同じ生徒の志望校一覧');
    sb.context.ScoreAppUi.backToTestsFromCareer();
    check_(activeStep(sb) === 'tests' && el(sb, 'testsStudentLabel').textContent === '合成生徒B さん' && el(sb, 'showCareerTargetsBtn').hidden === false, 'C22 「メニューに戻る」で同じ生徒の個別メニュー');
    sb.context.ScoreAppUi.backToSearch();
    check_(el(sb, 'careerList').children.length === 0 && el(sb, 'careerStudentLabel').textContent === '' && el(sb, 'careerSlots').children.length === 0 && el(sb, 'careerConfirmRows').children.length === 0,
      'C23 「利用終了・生徒切替」で前の生徒の志望校・選択途中の内容を残さない');
    check_(sb.storageLog.every((x) => x.indexOf('set:') !== 0), 'C24 志望校の内容をブラウザに保存しない');
  }
  // ---- C2x: 共用端末で生徒を切り替えたとき、遅れて届いた応答を表示しない
  {
    const srv = makeCareerServer({ S9002: { list: { 1: 'HP9001' }, status: 'editing' } });
    const slow = deferred();
    const h = Object.assign({}, srv.handlers, { getStudentTargetSchoolsEntry: (p) => slow.promise.then(() => srv.handlers.getStudentTargetSchoolsEntry(p)) });
    const sb = loadSandbox(handlers(h));
    await tick(6);
    await pick(sb, 1);
    sb.context.ScoreAppUi.showCareerTargets();
    await tick(4);
    sb.context.ScoreAppUi.backToSearch();
    await pick(sb, 0);
    slow.resolve();
    await tick(12);
    check_(activeStep(sb) === 'tests' && el(sb, 'testsStudentLabel').textContent === '合成生徒A さん' && el(sb, 'careerList').children.length === 0 && el(sb, 'careerStudentLabel').textContent === '',
      'C25 生徒を切り替えた後に届いた前の生徒の一覧は表示しない');
  }
  // ---- C3x: 通信結果が不明な保存は再送しない／読み込み失敗では入力の導線を出さない
  {
    const srv = makeCareerServer();
    const h = Object.assign({}, srv.handlers, { saveStudentTargetSchools: () => ({ __networkError: true }) });
    const sb = loadSandbox(handlers(h));
    await tick(6);
    await pick(sb, 1);
    sb.context.ScoreAppUi.showCareerTargets();
    await tick(10);
    sb.context.ScoreAppUi.careerStartEdit();
    typeSchool(sb, 0, 'A高校'); pickCandidate(sb, 0);
    sb.context.ScoreAppUi.careerToConfirm();
    sb.context.ScoreAppUi.careerSave();
    await tick(14);
    check_(careerCalls(sb).filter((c) => c.action === 'saveStudentTargetSchools').length === 1 && activeStep(sb) === 'career-targets' && /保存の結果を確認できませんでした/.test(el(sb, 'careerMessage').textContent),
      'C26 通信結果が不明な保存は自動で再送せず、最新の一覧を読み直す');
    const sb2 = loadSandbox(handlers({ getStudentTargetSchoolsEntry: () => ({ ok: false, error: '読み込めませんでした（合成）' }) }));
    await tick(6);
    await pick(sb2, 1);
    sb2.context.ScoreAppUi.showCareerTargets();
    await tick(10);
    check_(el(sb2, 'careerEditBtn').hidden === true && el(sb2, 'careerCompleteBtn').hidden === true && listText(sb2) === '' && /最新の内容を読み込み直す/.test(el(sb2, 'careerMessage').textContent),
      'C27 読み込みに失敗したときは0件とみなさず、選ぶ・完了の導線を出さない');
    sb2.context.ScoreAppUi.careerStartEdit();
    sb2.context.ScoreAppUi.careerSave();
    await tick(6);
    check_(calls(sb2, 'saveStudentTargetSchools').length === 0, 'C28 読み込み前は保存を送らない（版なしの保存をしない）');
  }
  // ---- C4x: 先生の再編集許可
  {
    const srv = makeCareerServer({ S9002: { list: { 1: 'HP9001', 2: 'HP9002' }, status: 'granted', grantedAt: '2026-11-30T01:02:03.000Z' } });
    const sb = loadSandbox(handlers(srv.handlers));
    await tick(6);
    await pick(sb, 1);
    sb.context.ScoreAppUi.showCareerTargets();
    await tick(10);
    check_(/1回だけ修正を許可/.test(el(sb, 'careerStatus').textContent) && el(sb, 'careerEditBtn').hidden === false && el(sb, 'careerCompleteBtn').hidden === true, 'C29 許可中は「選ぶ・変更する」だけ（完了ボタンは出さない）');
    sb.context.ScoreAppUi.careerStartEdit();
    buttonIn(slotCards(sb)[0], 'この欄を空ける').click();
    sb.context.ScoreAppUi.careerToConfirm();
    check_(activeStep(sb) === 'career-edit' && /第1志望/.test(el(sb, 'careerEditMessage').textContent), 'C30 許可による修正は第1から連続が必要（確認へ進めない）');
    typeSchool(sb, 0, 'C高校'); pickCandidate(sb, 0);
    sb.context.ScoreAppUi.careerToConfirm();
    check_(el(sb, 'careerSaveBtn').textContent === '変更を確定する（保存後は再び変更できません）' && /再び変更できません/.test(el(sb, 'careerConfirmHint').textContent), 'C31 確定前に「保存後は再び変更できません」と伝える');
    sb.context.ScoreAppUi.careerSave();
    await tick(10);
    const sv = calls(sb, 'saveStudentTargetSchools');
    check_(sv.length === 1 && sv[0].payload.editGrantedAt === '2026-11-30T01:02:03.000Z' && /変更を確定しました/.test(el(sb, 'careerMessage').textContent) && /入力完了/.test(el(sb, 'careerStatus').textContent) && el(sb, 'careerEditBtn').hidden === true,
      'C32 許可の日時を添えて1回保存し、確定後は再びロック');
  }
  // ---- H: 生徒専用リンク
  {
    const srv = makeCareerServer();
    const HSE = 'hs1_' + '4e'.repeat(32);
    const verify = (features) => (p) => (p.homeToken === HSE ? Object.assign({ ok: true, student: { studentId: 'S9002', displayName: '合成生徒B', grade: '中3' }, expiresAt: '2027-11-27T00:00:00.000Z', access: 'entry' }, features ? { features: features } : {}) : { ok: false, error: 'x', errorCode: 'HOME_ACCESS_DENIED' });
    const sb = loadSandbox(handlers(Object.assign({}, srv.handlers, { verifyHomeAccess: verify({ targetSchoolsEntry: true }) })), { hash: '#hs=' + HSE, classroomEnv: { page: 'link', classroom: false } });
    await tick(12);
    check_(activeStep(sb) === 'tests' && el(sb, 'showCareerTargetsBtn').hidden === false && el(sb, 'showTargetSchoolsBtn').hidden === true, 'H1 入力可リンク（中3）は「都立志望校を入力・確認する」');
    sb.context.ScoreAppUi.showCareerTargets();
    await tick(10);
    const g = calls(sb, 'getStudentTargetSchoolsEntry');
    check_(g.length === 1 && g[0].payload.homeToken === HSE && !('classroomSession' in g[0].payload) && !('signed' in g[0].payload) && listText(sb) === '第1志望=（未選択） / 第2志望=（未選択） / 第3志望=（未選択）',
      'H2 入力可リンクでは生徒リンクだけを付けて送る（教室の登録は使わない）');
    sb.context.ScoreAppUi.careerStartEdit();
    typeSchool(sb, 0, 'A高校'); pickCandidate(sb, 0);
    sb.context.ScoreAppUi.careerToConfirm();
    sb.context.ScoreAppUi.careerSave();
    await tick(10);
    check_(calls(sb, 'saveStudentTargetSchools').length === 1 && calls(sb, 'saveStudentTargetSchools')[0].payload.homeToken === HSE && /保存しました/.test(el(sb, 'careerMessage').textContent), 'H3 入力可リンクから保存できる');
    const sbOld = loadSandbox(handlers(Object.assign({}, srv.handlers, { verifyHomeAccess: verify(null) })), { hash: '#hs=' + HSE, classroomEnv: { page: 'link', classroom: false } });
    await tick(12);
    check_(el(sbOld, 'showCareerTargetsBtn').hidden === true && el(sbOld, 'showTargetSchoolsBtn').hidden === false, 'H4 入力に対応していないGAS（features無し）では入力可リンクでも今の「志望校を見る」だけ（リンクを終了させない）');
    const viewVerify = (p) => (p.homeToken === HSE ? { ok: true, student: { studentId: 'S9002', displayName: '合成生徒B', grade: '中3' }, expiresAt: '2027-11-27T00:00:00.000Z', access: 'view', features: { targetSchoolsEntry: true } } : { ok: false, errorCode: 'HOME_ACCESS_DENIED' });
    const sbView = loadSandbox(handlers(Object.assign({}, srv.handlers, { verifyHomeAccess: viewVerify })), { hash: '#hs=' + HSE, classroomEnv: { page: 'link', classroom: false } });
    await tick(12);
    check_(el(sbView, 'showCareerTargetsBtn').hidden === true && el(sbView, 'showTargetSchoolsBtn').hidden === false, 'H5 閲覧のみリンクは今の「志望校を見る」を継続（入力は出さない）');
    sbView.context.ScoreAppUi.showCareerTargets();
    await tick(6);
    check_(calls(sbView, 'getStudentTargetSchoolsEntry').length === 0, 'H6 閲覧のみリンクでは入力の取得も送らない');
  }
  // ---- 静的確認
  {
    const api = fs.readFileSync(path.join(PUBLIC_DIR, 'api.js'), 'utf8');
    check_(/'getStudentTargetSchoolsEntry', 'saveStudentTargetSchools', 'completeStudentTargetSchools',/.test(api) && /^  var HOME_ACTIONS_ = \[[^\]]*\];/m.test(api) && !/^  var HOME_ACTIONS_ = \[[^\]]*TargetSchoolsEntry/m.test(api) && /'checkClassroom', 'getStudentTargetSchoolsView'\]\.concat\(HOME_ENTRY_ACTIONS_\)/.test(api),
      'S1 api.js：入力は入力可リンク・教室だけ、表示は教室とすべてのリンク');
    const html = fs.readFileSync(path.join(PUBLIC_DIR, 'index.html'), 'utf8');
    check_(['step-career-targets', 'step-career-edit', 'step-career-confirm', 'showCareerTargetsBtn'].every((id) => html.indexOf('id="' + id + '"') !== -1) && html.indexOf('>都立志望校を入力・確認する</button>') !== -1 && html.indexOf('>内申・必要当日点を見る</button>') !== -1,'S2 index.htmlに一覧・選ぶ・確認の画面とメニューのボタン');
  }
  console.log('=== career_targets_ui_test.js: PASS=' + pass + ' FAIL=' + fail + ' ===');
  if (fail) process.exitCode = 1;
})();
