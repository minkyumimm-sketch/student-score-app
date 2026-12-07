// CAREER-GRADES-3 (2026-11-30): Public UI of the 中3 仮評定 and the 中1・中2 都立志望校 / view.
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
  setAttribute(k, v) { (this._attrs = this._attrs || {})[k] = String(v); }
  getAttribute(k) { return this._attrs && k in this._attrs ? this._attrs[k] : null; }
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
  'career-targets', 'career-edit', 'career-confirm', 'provisional', 'provisional-confirm', 'moved', 'classroom-register'];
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

// ===================================================================================================================
// CAREER-GRADES-3 (2026-11-30): 中3の仮評定の画面と、中1・中2の都立志望校・「内申・必要当日点を見る」の表示。
// A small synthetic server answers getStudentProvisionalGrade / saveStudentProvisionalGrade like StudentProvisionalGrade.gs
// (revision, lock of saved values, 9 = 5 + 副4, per-field errors). Synthetic students only.
// ===================================================================================================================
const P_SUBJ = ['japanese', 'social', 'math', 'science', 'music', 'art', 'pe', 'tech_home', 'english'];
const P_TOT = [['total3', ['english', 'math', 'japanese']], ['total5', ['english', 'math', 'japanese', 'science', 'social']],
  ['totalSub4', ['music', 'art', 'pe', 'tech_home']], ['total9', ['english', 'math', 'japanese', 'science', 'social', 'music', 'art', 'pe', 'tech_home']]];
function makeProvServer(opt) {
  const o = Object.assign({ usesOptional: true }, opt || {}); // usesOptional false = the server before PROVISIONAL-UI (uses required)
  const db = { rev: 0, subjects: {}, totals: {}, uses: [], inputMode: '', grantedAt: null, tokyoImplied: false };
  P_SUBJ.forEach((k) => { db.subjects[k] = null; });
  P_TOT.forEach((t) => { db.totals[t[0]] = null; });
  const analyze = (subjects, totals) => {
    const v = {};
    P_TOT.forEach((t) => {
      const all = t[1].every((k) => subjects[k] !== null);
      v[t[0]] = all ? { value: t[1].reduce((s, k) => s + subjects[k], 0), source: 'subjects', entered: totals[t[0]] }
        : (totals[t[0]] !== null ? { value: totals[t[0]], source: 'entered', entered: totals[t[0]] } : { value: null, source: null, entered: null });
    });
    if (v.total5.value !== null && v.total9.value !== null && v.totalSub4.value === null) v.totalSub4 = { value: v.total9.value - v.total5.value, source: 'calculated', entered: null };
    if (v.total5.value !== null && v.totalSub4.value !== null && v.total9.value === null) v.total9 = { value: v.total5.value + v.totalSub4.value, source: 'calculated', entered: null };
    return v;
  };
  const entry = (sid, extra) => {
    const t = analyze(db.subjects, db.totals);
    const kansan = t.total5.value !== null && t.totalSub4.value !== null ? t.total5.value + 2 * t.totalSub4.value : null;
    const any = P_SUBJ.some((k) => db.subjects[k] !== null) || P_TOT.some((x) => db.totals[x[0]] !== null);
    return Object.assign({
      studentId: sid, displayName: '合成生徒B', schoolYear: 2026, grade: '中3', revision: db.rev, registered: db.rev > 0,
      useOptions: [{ code: 'tokyo', label: '都立（換算内申）' }, { code: 'private3', label: '私立（3科）' }, { code: 'private5', label: '私立（5科）' }, { code: 'private9', label: '私立（9科）' }],
      record: { subjects: Object.assign({}, db.subjects), hasSubjects: P_SUBJ.some((k) => db.subjects[k] !== null), totals: t, inputMode: db.inputMode, uses: db.uses.slice(), tokyoImplied: db.tokyoImplied,
        sonNaishin: t.total9.value, kansanNaishin: kansan, kansanMax: 65, referenceScore300: kansan === null ? null : Math.floor(kansan * 300 / 65),
        status: !any ? 'empty' : (!db.uses.length ? 'useUnknown' : (db.uses.indexOf('tokyo') !== -1 && kansan === null ? 'incomplete' : 'complete')),
        usesStatus: db.uses.map((c) => ({ code: c, label: c, ready: c !== 'tokyo' || kansan !== null })),
        basis: [{ code: 'total3', label: '3科', ready: t.total3.value !== null }, { code: 'total5', label: '5科', ready: t.total5.value !== null }, { code: 'total9', label: '9科', ready: t.total9.value !== null }, { code: 'kansan', label: '都立の換算内申', ready: kansan !== null }] },
      editGranted: !!db.grantedAt
    }, o.usesOptional ? { usesOptional: true } : {}, db.grantedAt ? { editGrantedAt: db.grantedAt } : {}, extra || {});
  };
  const sidOf = (p) => (p.homeToken ? 'S9002' : p.studentId);
  return {
    db,
    handlers: {
      getStudentProvisionalGrade: (p) => ({ ok: true, entry: entry(sidOf(p)) }),
      saveStudentProvisionalGrade: (p) => {
        const sid = sidOf(p);
        if (p.expectedRevision !== db.rev) return { ok: false, error: '別の操作で更新されています。', errorCode: 'CONFLICT' };
        if (!('uses' in p) && !o.usesOptional) return { ok: false, error: '仮評定の内容を読み取れませんでした。画面を開き直してください。', errorCode: 'PROVISIONAL_GRADE_REQUEST_INVALID' };
        const t = p.totals;
        if (t.total5 !== null && t.totalSub4 !== null && t.total9 !== null && t.total5 + t.totalSub4 !== t.total9) {
          return { ok: false, error: '入力した値どうしが合いません。理由を確認してください（保存していません）。', errorCode: 'PROVISIONAL_GRADE_INCONSISTENT',
            fieldErrors: [{ field: 'total9', message: '9科（' + t.total9 + '）が、5科（' + t.total5 + '）＋副教科4科（' + t.totalSub4 + '）＝' + (t.total5 + t.totalSub4) + 'と一致しません。' }] };
        }
        const locked = P_SUBJ.some((k) => db.subjects[k] !== null && p.subjects[k] !== db.subjects[k]) || P_TOT.some((x) => db.totals[x[0]] !== null && t[x[0]] !== db.totals[x[0]]);
        if (locked && !(db.grantedAt && p.editGrantedAt === db.grantedAt)) return { ok: false, error: '登録済みの内容は変更できません。修正が必要な場合は先生に伝えてください。', errorCode: 'EDIT_LOCKED' };
        if (locked) db.grantedAt = null;
        db.subjects = Object.assign({}, p.subjects); db.totals = Object.assign({}, t); db.uses = 'uses' in p ? p.uses.slice() : db.uses; db.inputMode = p.inputMode; db.rev++;
        return { ok: true, entry: entry(sid, { saved: true }) };
      }
    }
  };
}
const provCalls = (sb, a) => sb.fetchState.calls.filter((c) => c.action === a);
const provSel = (sb, key) => findIn(el(sb, 'provSubjects'), (n) => n.id === 'prov_' + key) || findIn(el(sb, 'provTotals'), (n) => n.id === 'prov_' + key);
const provErr = (sb, key) => {
  const box = /^total/.test(key) ? el(sb, 'provTotals') : el(sb, 'provSubjects');
  const wrap = box.children.find((w) => !!findIn(w, (n) => n.id === 'prov_' + key));
  return wrap ? findIn(wrap, (n) => /prov-field-error/.test(n.className || '')) : null;
};
const provModeOf = (sb) => (el(sb, 'provModeTotals').checked === true ? 'totals' : 'subjects');
function setMode(sb, mode) { el(sb, 'provModeTotals').checked = mode === 'totals'; el(sb, 'provModeSubjects').checked = mode !== 'totals'; sb.context.ScoreAppUi.provChangeMode(); }
const provBadge = (sb, key) => { const s = provSel(sb, key); return s ? findIn(sb.document.getElementById(/^total/.test(key) ? 'provTotals' : 'provSubjects'), (n) => n.id === 'prov_' + key + '_badge') : null; };
const provStatusText = (sb) => flatten(el(sb, 'provStatus'));
function lowerCareer(srv, grade, examYear) {
  const wrap = (fn) => (p, n) => { const r = fn(p, n); if (r && r.entry) Object.assign(r.entry, { grade: grade, examYear: examYear, completionRequired: false, canComplete: false }); return r; };
  return Object.assign({}, srv.handlers, {
    getStudentTargetSchoolsEntry: wrap(srv.handlers.getStudentTargetSchoolsEntry),
    saveStudentTargetSchools: wrap(srv.handlers.saveStudentTargetSchools)
  });
}

function addOptions(sb, id, values) { // the fake DOM does not parse <option> of index.html
  const sel = el(sb, id);
  if (sel.options.length) return;
  values.forEach((v) => { const o = sb.document.createElement('option'); o.value = v; sel.appendChild(o); });
  sel.value = values[0];
}
function loadWithSelects(h, opts) {
  const sb = loadSandbox(h, opts);
  addOptions(sb, 'gradeLevelSelect', ['中1', '中2', '中3']);
  addOptions(sb, 'gradeTermSelect', ['前期', '後期']);
  return sb;
}

(async () => {
  // ---- P: 中3の仮評定（教室端末）
  {
    const prov = makeProvServer();
    const sb = loadWithSelects(handlers(Object.assign({}, makeCareerServer().handlers, prov.handlers)));
    await tick(6);
    await pick(sb, 0); // 中2
    check_(el(sb, 'showProvisionalBtn').hidden === true, 'P1 中2には「仮評定を入力・確認する」を出さない（中1・中2は従来の前期／後期の正式評定）');
    sb.context.ScoreAppUi.backToSearch();
    await pick(sb, 1); // 中3
    check_(el(sb, 'showProvisionalBtn').hidden === false, 'P2 教室端末で中3を選ぶと「仮評定を入力・確認する」');
    sb.context.ScoreAppUi.showProvisional();
    await tick(10);
    const g = provCalls(sb, 'getStudentProvisionalGrade');
    check_(activeStep(sb) === 'provisional' && g.length === 1 && g[0].payload.studentId === 'S9002' && 'classroomSession' in g[0].payload && !('homeToken' in g[0].payload) && !('accessToken' in g[0].payload) &&
      provCalls(sb, 'saveStudentProvisionalGrade').length === 0, 'P3 開くと取得だけ（教室の署名付きセッション・書き込みなし）');
    check_(el(sb, 'provModeTotals').checked !== true && /is-selected/.test(el(sb, 'provModeSubjectsLabel').className) && !/is-selected/.test(el(sb, 'provModeTotalsLabel').className) &&
      el(sb, 'provSubjectsBlock').hidden === false && el(sb, 'provTotalsBlock').hidden === true &&
      P_SUBJ.every((k) => provSel(sb, k) && provSel(sb, k).value === '' && provSel(sb, k).options[0].textContent === '未入力' && provSel(sb, k).options.length === 6) &&
      provSel(sb, 'total9').options.length === 38 && provSel(sb, 'total3').options[1].value === '3' && provSel(sb, 'totalSub4').options[17].value === '20',
    'P4 上部は「入力方法」の2択（教科別が選択中）、各値は標準の選択欄（初期値は未入力・教科1〜5・3科3〜15・副4科4〜20・9科9〜45）');
    provSel(sb, 'english').value = '4';
    setMode(sb, 'totals');
    const shown = el(sb, 'provSubjectsBlock').hidden === true && el(sb, 'provTotalsBlock').hidden === false && /is-selected/.test(el(sb, 'provModeTotalsLabel').className) &&
      !/is-selected/.test(el(sb, 'provModeSubjectsLabel').className);
    provSel(sb, 'total3').value = '11';
    setMode(sb, 'subjects');
    const back = provSel(sb, 'english').value === '4';
    setMode(sb, 'totals');
    check_(shown && back && provSel(sb, 'total3').value === '11', 'P5 方式の切替（往復）は選んだ方式の項目だけを表示し、入力途中の値（教科・合計とも）を消さない。選択中が分かる');
    provSel(sb, 'total3').value = '';
    provSel(sb, 'english').value = '';
    setMode(sb, 'totals');
    provSel(sb, 'total5').value = '20';
    provSel(sb, 'total9').value = '36';
    sb.context.ScoreAppUi.provToConfirm();
    const cf = flatten(el(sb, 'provConfirmRows'));
    check_(activeStep(sb) === 'provisional-confirm' && /5科 +20/.test(cf) && /9科 +36/.test(cf) && /3科 +未入力/.test(cf) && !/使う予定|都立（換算内申）|私立/.test(cf) &&
      el(sb, 'provConfirmRows').children.every((r) => r.className === 'prov-confirm-row') && provCalls(sb, 'saveStudentProvisionalGrade').length === 0,
      'P6 確認画面：短い名前で入力した値だけ（使う予定は尋ねない）。まだ送らない');
    sb.context.ScoreAppUi.provSave();
    await tick(10);
    const sv = provCalls(sb, 'saveStudentProvisionalGrade');
    const pl = sv[0] && sv[0].payload;
    check_(sv.length === 1 && pl.expectedRevision === 0 && pl.inputMode === 'totals' && !('uses' in pl) &&
      P_SUBJ.every((k) => k in pl.subjects && pl.subjects[k] === null) && pl.totals.total5 === 20 && pl.totals.total9 === 36 && pl.totals.total3 === null && pl.totals.totalSub4 === null,
    'P7 保存は1回だけ：9教科と4つの合計をすべて（空欄はnull）＋読んだrevision。用途は送らない（対応したサーバー）');
    const st = provStatusText(sb);
    const msg8 = el(sb, 'careerMessage').textContent; // PROV-TO-TARGETS: the save result is shown on the 都立志望校 list it moved to
    check_(activeStep(sb) === 'career-targets' && /副教科4科合計 +16 +自動計算（9科＝5科＋副教科4科）/.test(st) && /換算内申 +都立・標準の5教科受検 +52 \/ 65/.test(st) && /240点/.test(st) &&
      !/登録完了|使う予定/.test(st) && /^仮評定を保存しました。/.test(msg8) && /5科合計 登録済み/.test(msg8) && /副教科4科合計 計算済み/.test(msg8) && /都立の換算内申 計算可/.test(msg8) && !/3科合計/.test(msg8),
      'P8 保存後（都立志望校の一覧へ進む）：副教科4科16（自動計算：9科＝5科＋副教科4科）・換算内申52/65（説明は別行）・調査書点240、保存結果に「5科合計 登録済み」「都立の換算内申 計算可」');
    check_(provSel(sb, 'total5').disabled === true && provSel(sb, 'total9').disabled === true && provSel(sb, 'total3').disabled === false && /出願基準を満たしたかどうかは別/.test(st),
      'P9 保存済みの値は固定（未入力の3科は追加できる）・「数値がそろった」と出願基準は別と表示');
    // contradiction: 副4科16 with 9科35 is impossible -> the reason under the field, the input stays, nothing saved
    provSel(sb, 'totalSub4').value = '16';
    sb.context.ScoreAppUi.provToConfirm();
    sb.context.ScoreAppUi.provSave();
    await tick(10);
    check_(prov.db.rev === 2, 'P10 （前提）同じ値の5科・9科に副4科16を追加入力して保存');
    prov.db.totals.total9 = null; prov.db.totals.total5 = null; prov.db.totals.totalSub4 = null; prov.db.rev = 2;
    sb.context.ScoreAppUi.provReload();
    await tick(10);
    setMode(sb, 'totals');
    provSel(sb, 'total5').value = '20'; provSel(sb, 'totalSub4').value = '16'; provSel(sb, 'total9').value = '35';
    sb.context.ScoreAppUi.provToConfirm();
    sb.context.ScoreAppUi.provSave();
    await tick(10);
    check_(activeStep(sb) === 'provisional' && /35/.test((provErr(sb, 'total9') || {}).textContent || '') && provSel(sb, 'total9').value === '35' &&
      /前に保存した内容はそのまま/.test(el(sb, 'provMessage').textContent) && prov.db.rev === 2, 'P11 5科20・副4科16・9科35：該当欄に理由・入力は残る・保存されない');
    // CONFLICT -> reload, no automatic resend
    prov.db.rev = 5;
    provSel(sb, 'total9').value = '36';
    sb.context.ScoreAppUi.provToConfirm();
    const before = provCalls(sb, 'saveStudentProvisionalGrade').length;
    sb.context.ScoreAppUi.provSave();
    await tick(12);
    check_(provCalls(sb, 'saveStudentProvisionalGrade').length === before + 1 && /別の画面で仮評定が変更されていました/.test(el(sb, 'provMessage').textContent) &&
      provCalls(sb, 'getStudentProvisionalGrade').slice(-1)[0] && activeStep(sb) === 'provisional', 'P12 競合（二重送信など）は書き込まず、再送せずに最新を読み直す');
    sb.context.ScoreAppUi.backToTestsFromProvisional();
    check_(activeStep(sb) === 'tests' && el(sb, 'provTotals').children.length === 0 && el(sb, 'showProvisionalBtn').hidden === false, 'P13 「メニューに戻る」で同じ生徒のメニュー（入力欄は残さない）');
  }
  // ---- P2: 教科別・自動計算・生徒切替
  {
    const prov = makeProvServer();
    const slow = deferred();
    let n = 0;
    const sb = loadWithSelects(handlers(Object.assign({}, prov.handlers, {
      getStudentProvisionalGrade: (p, k) => { n++; return n === 2 ? slow.promise : prov.handlers.getStudentProvisionalGrade(p); }
    })));
    await tick(6);
    await pick(sb, 1);
    sb.context.ScoreAppUi.showProvisional();
    await tick(10);
    P_SUBJ.forEach((k) => { provSel(sb, k).value = '4'; provSel(sb, k).onchange(); });
    check_(provSel(sb, 'total5').value === '20' && provSel(sb, 'total5').disabled === true && provSel(sb, 'totalSub4').value === '16' && provSel(sb, 'total9').value === '36',
      'P14 9教科を個別に入れると合計は自動計算して固定表示（二重に入力させない）');
    sb.context.ScoreAppUi.provToConfirm();
    sb.context.ScoreAppUi.provSave();
    await tick(10);
    const pl = provCalls(sb, 'saveStudentProvisionalGrade')[0].payload;
    check_(P_SUBJ.every((k) => pl.subjects[k] === 4) && P_TOT.every((t) => pl.totals[t[0]] === null) && pl.inputMode === 'subjects', 'P15 教科別で決まる合計は送らない（サーバーが計算）');
    check_(P_SUBJ.every((k) => provSel(sb, k).disabled === true), 'P16 保存後、登録済みの教科は変更できない');
    // shared tablet: switch student, a late response for the previous student is not shown
    sb.context.ScoreAppUi.backToTestsFromProvisional();
    sb.context.ScoreAppUi.showProvisional();
    await tick(4);
    sb.context.ScoreAppUi.backToSearch();
    await pick(sb, 0); // 中2
    slow.resolve({ ok: true, entry: { studentId: 'S9002', record: {} } });
    await tick(10);
    check_(el(sb, 'provSubjects').children.length === 0 && el(sb, 'provStatus').children.length === 0 && el(sb, 'provStudentLabel').textContent === '' && activeStep(sb) === 'tests' &&
      el(sb, 'showProvisionalBtn').hidden === true, 'P17 利用終了・生徒切替：前の生徒の仮評定・遅れて届いた応答は次の生徒に表示しない');
  }
  // ---- P3: 生徒専用リンク
  {
    const prov = makeProvServer();
    const HSE = 'hs1_' + '5f'.repeat(32);
    const verify = (features, access) => (p) => (p.homeToken === HSE ? Object.assign({ ok: true, student: { studentId: 'S9002', displayName: '合成生徒B', grade: '中3' }, expiresAt: '2027-11-27T00:00:00.000Z', access: access || 'entry' }, features ? { features: features } : {}) : { ok: false, error: 'x', errorCode: 'HOME_ACCESS_DENIED' });
    const sb = loadWithSelects(handlers(Object.assign({}, prov.handlers, { verifyHomeAccess: verify({ provisionalGradeEntry: true }) })), { hash: '#hs=' + HSE, classroomEnv: { page: 'link', classroom: false } });
    await tick(12);
    check_(el(sb, 'showProvisionalBtn').hidden === false, 'P18 入力可リンク（中3・対応したGAS）は「仮評定を入力・確認する」');
    sb.context.ScoreAppUi.showProvisional();
    await tick(10);
    const g = provCalls(sb, 'getStudentProvisionalGrade');
    check_(g.length === 1 && g[0].payload.homeToken === HSE && !('classroomSession' in g[0].payload) && !('signed' in g[0].payload), 'P19 入力可リンクでは生徒リンクだけを付けて送る');
    const sbOld = loadWithSelects(handlers(Object.assign({}, prov.handlers, { verifyHomeAccess: verify({ targetSchoolsEntry: true, privateExamsEntry: true }) })), { hash: '#hs=' + HSE, classroomEnv: { page: 'link', classroom: false } });
    await tick(12);
    const sbView = loadWithSelects(handlers(Object.assign({}, prov.handlers, { verifyHomeAccess: verify({ provisionalGradeEntry: true }, 'view') })), { hash: '#hs=' + HSE, classroomEnv: { page: 'link', classroom: false } });
    await tick(12);
    sbView.context.ScoreAppUi.showProvisional();
    await tick(6);
    check_(el(sbOld, 'showProvisionalBtn').hidden === true && el(sbView, 'showProvisionalBtn').hidden === true && provCalls(sbView, 'getStudentProvisionalGrade').length === 0,
      'P20 仮評定に対応していないGAS・閲覧のみリンクではボタンを出さず、取得も送らない');
  }
  // ---- P5: isolated QA findings (2026-12-01)
  {
    const prov = makeProvServer();
    prov.db.totals.total5 = 20; prov.db.totals.total9 = 36; prov.db.rev = 1; prov.db.uses = ['tokyo'];
    const sb = loadWithSelects(handlers(Object.assign({}, prov.handlers)));
    await tick(6);
    await pick(sb, 1);
    sb.context.ScoreAppUi.showProvisional();
    await tick(10);
    check_(provSel(sb, 'totalSub4').value === '16' && provSel(sb, 'totalSub4').disabled === true && provSel(sb, 'total5').disabled === true,
      'P23 保存済みの5科・9科から決まる副教科4科は計算値を固定表示（二重に入力させない。隔離QAで発見）');
    sb.context.ScoreAppUi.provToConfirm();
    sb.context.ScoreAppUi.provSave();
    await tick(10);
    const pl = provCalls(sb, 'saveStudentProvisionalGrade').slice(-1)[0];
    check_(!!pl && pl.payload.totals.totalSub4 === null && pl.payload.totals.total5 === 20, 'P24 計算で決まる副教科4科は送らない（サーバーが計算）');
    const prov2 = makeProvServer();
    prov2.db.totals.total3 = 12; prov2.db.rev = 1; prov2.db.grantedAt = '2026-12-01T01:02:03.000Z';
    const sb2 = loadWithSelects(handlers(Object.assign({}, prov2.handlers)));
    await tick(6);
    await pick(sb2, 1);
    sb2.context.ScoreAppUi.showProvisional();
    await tick(10);
    check_(/先生の許可で、登録済みの値も1回だけ修正できます/.test(el(sb2, 'provMessage').textContent) && provSel(sb2, 'total3').disabled === false,
      'P25 先生の再編集許可があるときは開いた時点で案内を表示（読み込み後に消さない。隔離QAで発見）');
  }
  // ---- P4: 内申点入力（中3の今年度の新規は仮評定へ）
  {
    const prov = makeProvServer();
    const sb = loadWithSelects(handlers(Object.assign({}, prov.handlers)));
    await tick(6);
    await pick(sb, 1); // 中3
    sb.context.ScoreAppUi.showGradeInput();
    const d = new Date();
    const sy = d.getMonth() + 1 >= 4 ? d.getFullYear() : d.getFullYear() - 1;
    el(sb, 'gradeYearSelect').value = String(sy);
    el(sb, 'gradeLevelSelect').value = '中3';
    el(sb, 'gradeTermSelect').value = '前期';
    sb.context.ScoreAppUi.goToGradeForm();
    await tick(10);
    check_(activeStep(sb) === 'grade-select' && /仮評定を入力・確認する/.test(el(sb, 'gradeSelectMessage').textContent), 'P21 中3の今年度の新規入力は「仮評定を入力・確認する」へ案内（前期／後期を選ばない）');
    el(sb, 'gradeYearSelect').value = String(sy - 1);
    el(sb, 'gradeLevelSelect').value = '中2';
    sb.context.ScoreAppUi.goToGradeForm();
    await tick(10);
    check_(activeStep(sb) === 'grade-form', 'P22 過年度（中2）の正式評定は従来どおり開ける');
  }
  // ---- N: PROV-TO-TARGETS（2026-12-08）：仮評定の保存が確定したら、同じ生徒の都立志望校の一覧へ進む
  {
    const NOTICE = '続けて都立志望校を確認してください。都立を受けない場合や後で入力する場合は「メニューに戻る」を押してください。';
    const careerReads = (sb) => calls(sb, 'getStudentTargetSchoolsEntry');
    const openProv = async (h, opts, index) => {
      const sb = loadWithSelects(handlers(h), opts);
      await tick(opts ? 12 : 6);
      if (!opts) await pick(sb, index === undefined ? 1 : index);
      sb.context.ScoreAppUi.showProvisional();
      await tick(10);
      return sb;
    };
    const saveTotals = async (sb, values) => {
      setMode(sb, 'totals');
      Object.keys(values).forEach((k) => { provSel(sb, k).value = String(values[k]); });
      sb.context.ScoreAppUi.provToConfirm();
      sb.context.ScoreAppUi.provSave();
      await tick(12);
    };
    // classroom: a partial save (5科・9科 only) -> the list of the same student, with the schools already saved
    {
      const prov = makeProvServer();
      const career = makeCareerServer({ S9002: { list: { 1: 'HP9001' }, ver: 2, status: 'editing' } });
      const sb = await openProv(Object.assign({}, career.handlers, prov.handlers));
      const before = careerReads(sb).length;
      await saveTotals(sb, { total5: 20, total9: 36 });
      const order = sb.fetchState.calls.map((c) => c.action).filter((a) => a === 'saveStudentProvisionalGrade' || a === 'getStudentTargetSchoolsEntry');
      const rd = careerReads(sb).slice(before);
      const msg = el(sb, 'careerMessage').textContent;
      check_(before === 0 && prov.db.rev === 1 && activeStep(sb) === 'career-targets' && rd.length === 1 && rd[0].payload.studentId === 'S9002' && 'classroomSession' in rd[0].payload &&
        order.join(',') === 'saveStudentProvisionalGrade,getStudentTargetSchoolsEntry',
      'N1 教室端末：仮評定の保存が確定してから、同じ生徒の都立志望校の一覧を読み込んで表示する（5科・9科だけの一部登録でも進む）');
      check_(listText(sb) === '第1志望=合成都立A高校 普通科 / 第2志望=（未選択） / 第3志望=（未選択）' && el(sb, 'careerStudentLabel').textContent === '合成生徒B さん' &&
        /^仮評定を保存しました。\n5科合計 登録済み/.test(msg) && msg.split('\n').slice(-1)[0] === NOTICE && /success/.test(el(sb, 'careerMessage').className),
      'N2 既存の志望校（第1志望）を表示し、仮評定の保存結果と「都立を受けない場合は『メニューに戻る』」の案内を出す');
      check_(el(sb, 'careerEditBtn').hidden === false && calls(sb, 'saveStudentTargetSchools').length === 0 && career.db.S9002.ver === 2,
        'N3 志望校の選択は強制しない（編集画面へは進まず、志望校の書き込みもしない）');
      sb.context.ScoreAppUi.backToTestsFromCareer();
      check_(activeStep(sb) === 'tests' && el(sb, 'showProvisionalBtn').hidden === false && el(sb, 'showCareerTargetsBtn').hidden === false,
        'N4 「メニューに戻る」で同じ生徒のメニュー（仮評定・都立志望校のボタンはそのまま）');
      const g0 = provCalls(sb, 'getStudentProvisionalGrade').length;
      sb.context.ScoreAppUi.showProvisional();
      await tick(10);
      check_(activeStep(sb) === 'provisional' && provCalls(sb, 'getStudentProvisionalGrade').length === g0 + 1 && provSel(sb, 'total5').value === '20' && provSel(sb, 'total5').disabled === true &&
        provSel(sb, 'total3').disabled === false && careerReads(sb).length === 1,
      'N5 仮評定を開き直すと保存済みの値をサーバーから読み直して固定表示（空欄の3科は追記できる）。開くだけでは志望校へ進まない');
    }
    // viewing / reloading only, and a save that changed nothing: stay
    {
      const prov = makeProvServer();
      prov.db.totals.total5 = 20; prov.db.rev = 1;
      const career = makeCareerServer();
      const h = Object.assign({}, career.handlers, prov.handlers, {
        saveStudentProvisionalGrade: (p) => { const r = prov.handlers.saveStudentProvisionalGrade(p); if (r.ok) { prov.db.rev--; r.entry.revision = prov.db.rev; r.entry.saved = false; } return r; }
      });
      const sb = await openProv(h);
      sb.context.ScoreAppUi.provReload();
      await tick(10);
      check_(activeStep(sb) === 'provisional' && careerReads(sb).length === 0 && provCalls(sb, 'saveStudentProvisionalGrade').length === 0, 'N6 仮評定を開く・読み込み直すだけでは志望校へ進まない');
      sb.context.ScoreAppUi.provToConfirm();
      sb.context.ScoreAppUi.provSave();
      await tick(12);
      check_(activeStep(sb) === 'provisional' && el(sb, 'provMessage').textContent === '変更はありませんでした。' && careerReads(sb).length === 0,
        'N7 変更がなく保存されなかったときは進まない（従来どおり「変更はありませんでした」）');
    }
    // failures: input error / lock / conflict / unknown result -> stay, nothing read for the 志望校
    {
      const prov = makeProvServer();
      prov.db.totals.total3 = 12; prov.db.rev = 1;
      const career = makeCareerServer();
      let mode = '';
      const h = Object.assign({}, career.handlers, prov.handlers, {
        saveStudentProvisionalGrade: (p) => (mode === 'net' ? { ok: false, error: '通信エラー: 合成' } : (mode === 'locked' ? { ok: false, error: '登録済みの内容は変更できません。修正が必要な場合は先生に伝えてください。', errorCode: 'EDIT_LOCKED' } : prov.handlers.saveStudentProvisionalGrade(p)))
      });
      const sb = await openProv(h);
      await saveTotals(sb, { total5: 20, totalSub4: 16, total9: 35 });
      const r1 = activeStep(sb) === 'provisional' && /35/.test((provErr(sb, 'total9') || {}).textContent || '') && prov.db.rev === 1;
      sb.context.ScoreAppUi.provReload();
      await tick(10);
      mode = 'locked';
      await saveTotals(sb, { total5: 20 });
      mode = '';
      const r2 = activeStep(sb) === 'provisional' && /登録済みの内容は変更できません/.test(el(sb, 'provMessage').textContent) && prov.db.totals.total3 === 12;
      prov.db.rev = 7;
      await saveTotals(sb, { total5: 20 });
      const r3 = activeStep(sb) === 'provisional' && /別の画面で仮評定が変更されていました/.test(el(sb, 'provMessage').textContent) && prov.db.totals.total5 === null;
      mode = 'net';
      sb.context.ScoreAppUi.provReload();
      await tick(10);
      await saveTotals(sb, { total5: 20 });
      const r4 = activeStep(sb) === 'provisional' && /保存の結果を確認できませんでした/.test(el(sb, 'provMessage').textContent);
      check_(r1 && r2 && r3 && r4 && careerReads(sb).length === 0,
        'N8 入力エラー（矛盾）・登録済みの値の変更（固定）・競合・結果不明の通信エラーでは進まず、志望校の読み込みも送らない');
    }
    // the teacher's one-time re-edit permission: the re-edit is saved, then on to the list
    {
      const prov = makeProvServer();
      prov.db.totals.total3 = 12; prov.db.rev = 1; prov.db.grantedAt = '2026-12-01T01:02:03.000Z';
      const sb = await openProv(Object.assign({}, makeCareerServer().handlers, prov.handlers));
      await saveTotals(sb, { total3: 11 });
      const pl = provCalls(sb, 'saveStudentProvisionalGrade').slice(-1)[0].payload;
      check_(pl.editGrantedAt === '2026-12-01T01:02:03.000Z' && prov.db.totals.total3 === 11 && prov.db.grantedAt === null && activeStep(sb) === 'career-targets',
        'N9 先生の再編集許可による修正も従来どおり保存され（許可は使い切り）、保存後に志望校の一覧へ進む');
    }
    // the 志望校 list cannot be read after the save: the save result stays visible with the reload guidance
    {
      const prov = makeProvServer();
      const sb = await openProv(Object.assign({}, makeCareerServer().handlers, prov.handlers, {
        getStudentTargetSchoolsEntry: () => ({ ok: false, error: '読み込めませんでした（合成）。' })
      }));
      await saveTotals(sb, { total5: 20 });
      const m = el(sb, 'careerMessage').textContent;
      check_(prov.db.rev === 1 && activeStep(sb) === 'career-targets' && /^仮評定を保存しました。/.test(m) && /読み込めませんでした（合成）。/.test(m) && /最新の内容を読み込み直す/.test(m),
        'N10 保存後に志望校を読み込めなくても、仮評定の保存結果と「読み込み直す」の案内を表示する');
    }
    // shared tablet: a late save response never moves another student's screen (or a screen that was left)
    {
      const prov = makeProvServer();
      const slow = deferred();
      const career = makeCareerServer();
      const h = Object.assign({}, career.handlers, prov.handlers, { saveStudentProvisionalGrade: () => slow.promise });
      const sb = await openProv(h);
      setMode(sb, 'totals');
      provSel(sb, 'total5').value = '20';
      sb.context.ScoreAppUi.provToConfirm();
      sb.context.ScoreAppUi.provSave();
      await tick(4);
      sb.context.ScoreAppUi.backToSearch();
      await pick(sb, 0); // 中2 S9001
      prov.db.totals.total5 = 20; prov.db.rev = 1;
      slow.resolve({ ok: true, entry: Object.assign(prov.handlers.getStudentProvisionalGrade({ studentId: 'S9002' }).entry, { saved: true }) });
      await tick(12);
      const r1 = activeStep(sb) === 'tests' && careerReads(sb).length === 0 && el(sb, 'careerStudentLabel').textContent === '' && el(sb, 'careerMessage').textContent === '';
      const slow2 = deferred();
      const prov2 = makeProvServer();
      const sb2 = await openProv(Object.assign({}, makeCareerServer().handlers, prov2.handlers, { saveStudentProvisionalGrade: () => slow2.promise }));
      setMode(sb2, 'totals');
      provSel(sb2, 'total5').value = '20';
      sb2.context.ScoreAppUi.provToConfirm();
      sb2.context.ScoreAppUi.provSave();
      await tick(4);
      sb2.context.ScoreAppUi.backToTestsFromProvisional();
      slow2.resolve({ ok: true, entry: Object.assign(prov2.handlers.getStudentProvisionalGrade({ studentId: 'S9002' }).entry, { saved: true }) });
      await tick(12);
      check_(r1 && activeStep(sb2) === 'tests' && careerReads(sb2).length === 0,
        'N11 遅れて届いた保存の応答では進まない（別の生徒に切り替えた後・仮評定の画面を離れた後）');
    }
    // the student's own 入力可 link
    {
      const HSE = 'hs1_' + '4e'.repeat(32);
      const verify = (features) => (p) => (p.homeToken === HSE ? { ok: true, student: { studentId: 'S9002', displayName: '合成生徒B', grade: '中3' }, expiresAt: '2027-11-27T00:00:00.000Z', access: 'entry', features: features } : { ok: false, error: 'x', errorCode: 'HOME_ACCESS_DENIED' });
      const link = { hash: '#hs=' + HSE, classroomEnv: { page: 'link', classroom: false } };
      const career = makeCareerServer({ S9002: { list: { 1: 'HP9002', 2: 'HP9004' }, ver: 3, status: 'editing' } });
      const prov = makeProvServer();
      const sb = await openProv(Object.assign({}, career.handlers, prov.handlers, { verifyHomeAccess: verify({ provisionalGradeEntry: true, targetSchoolsEntry: true }) }), link);
      await saveTotals(sb, { total5: 20, totalSub4: 16 });
      const rd = careerReads(sb);
      check_(prov.db.rev === 1 && activeStep(sb) === 'career-targets' && rd.length === 1 && rd[0].payload.homeToken === HSE && !('classroomSession' in rd[0].payload) &&
        listText(sb) === '第1志望=合成都立B高校 普通科 / 第2志望=合成都立C高校 普通科 / 第3志望=（未選択）',
      'N12 入力可リンク：保存後に本人の都立志望校の一覧へ進む（生徒リンクだけを付けて読み込み、登録済みの第1・第2志望を表示）');
      const prov2 = makeProvServer();
      const sb2 = await openProv(Object.assign({}, makeCareerServer().handlers, prov2.handlers, { verifyHomeAccess: verify({ provisionalGradeEntry: true }) }), link);
      await saveTotals(sb2, { total5: 20 });
      check_(prov2.db.rev === 1 && activeStep(sb2) === 'provisional' && /^保存しました。/.test(el(sb2, 'provMessage').textContent) && careerReads(sb2).length === 0,
        'N13 志望校の入力ができない入口（志望校の入力に対応していないリンク）では従来どおり仮評定の画面に留まる');
    }
  }
  // ---- L: 中1・中2の都立志望校
  {
    const srv = makeCareerServer();
    const sb = loadWithSelects(handlers(lowerCareer(srv, '中2', 2028)));
    await tick(6);
    await pick(sb, 0); // 中2
    check_(el(sb, 'showCareerTargetsBtn').hidden === false && el(sb, 'showTargetSchoolsBtn').hidden === true, 'L1 教室端末の中2に「都立志望校を入力・確認する」');
    sb.context.ScoreAppUi.showCareerTargets();
    await tick(10);
    check_(/未登録/.test(el(sb, 'careerStatus').textContent) && el(sb, 'careerCompleteBtn').hidden === true, 'L2 中2の一覧：入力完了のボタンは出さない');
    sb.context.ScoreAppUi.careerStartEdit();
    typeSchool(sb, 0, 'A高校'); pickCandidate(sb, 0);
    typeSchool(sb, 2, 'C高校'); pickCandidate(sb, 2);
    sb.context.ScoreAppUi.careerToConfirm();
    check_(el(sb, 'careerSaveBtn').textContent === '志望校を保存' && /何度でも変更できます/.test(el(sb, 'careerConfirmHint').textContent), 'L3 確認：「志望校を保存」（あとから何度でも変更できる）');
    sb.context.ScoreAppUi.careerSave();
    await tick(10);
    const sv = calls(sb, 'saveStudentTargetSchools');
    check_(sv.length === 1 && sv[0].payload.slots.map((x) => x.programId ? x.priority : '').join(',') === '1,,3' && /いつでも変更できます/.test(el(sb, 'careerMessage').textContent) &&
      /いつでも変更できます/.test(el(sb, 'careerStatus').textContent) && el(sb, 'careerCompleteBtn').hidden === true && el(sb, 'careerEditBtn').hidden === false,
    'L4 第1と第3だけを順位を保って保存し、次も変更できる（入力完了なし）');
    sb.context.ScoreAppUi.careerStartEdit();
    typeSchool(sb, 1, 'B高校'); pickCandidate(sb, 1); programsIn(slotCards(sb)[1]).children[1].click();
    sb.context.ScoreAppUi.careerToConfirm();
    sb.context.ScoreAppUi.careerSave();
    await tick(10);
    check_(calls(sb, 'saveStudentTargetSchools').length === 2 && /いつでも変更できます/.test(el(sb, 'careerMessage').textContent), 'L5 次の面談で志望を変えて保存し直せる');
    // links: 中2 needs features.targetSchoolsLowerGrades
    const HSE = 'hs1_' + '6a'.repeat(32);
    const v2 = (features, access) => (p) => (p.homeToken === HSE ? Object.assign({ ok: true, student: { studentId: 'S9001', displayName: '合成生徒A', grade: '中2' }, expiresAt: '2027-11-27T00:00:00.000Z', access: access || 'entry' }, { features: features }) : { ok: false, errorCode: 'HOME_ACCESS_DENIED' });
    const sbL = loadWithSelects(handlers(Object.assign({}, lowerCareer(srv, '中2', 2028), { verifyHomeAccess: v2({ targetSchoolsEntry: true, targetSchoolsLowerGrades: true }) })), { hash: '#hs=' + HSE, classroomEnv: { page: 'link', classroom: false } });
    await tick(12);
    const sbOld = loadWithSelects(handlers(Object.assign({}, lowerCareer(srv, '中2', 2028), { verifyHomeAccess: v2({ targetSchoolsEntry: true }) })), { hash: '#hs=' + HSE, classroomEnv: { page: 'link', classroom: false } });
    await tick(12);
    const sbView = loadWithSelects(handlers(Object.assign({}, lowerCareer(srv, '中2', 2028), { verifyHomeAccess: v2({ targetSchoolsEntry: true, targetSchoolsLowerGrades: true }, 'view') })), { hash: '#hs=' + HSE, classroomEnv: { page: 'link', classroom: false } });
    await tick(12);
    check_(el(sbL, 'showCareerTargetsBtn').hidden === false && el(sbOld, 'showCareerTargetsBtn').hidden === true && el(sbView, 'showCareerTargetsBtn').hidden === true &&
      el(sbView, 'showTargetSchoolsBtn').hidden === true && el(sbOld, 'showTargetSchoolsBtn').hidden === true,
    'L6 中2の入力可リンクは対応したGASだけ。閲覧のみリンクの中2は従来どおり志望校のボタンなし');
    sbView.context.ScoreAppUi.showTargetSchools();
    await tick(6);
    check_(calls(sbView, 'getStudentTargetSchoolsView').length === 0, 'L7 閲覧のみリンクの中2は表示の取得も送らない');
    check_(el(sb, 'showPrivateExamsBtn').hidden === true && el(sbL, 'showPrivateExamsBtn').hidden === true && el(sbL, 'showProvisionalBtn').hidden === true,
      'L8 中2には私立受験校・仮評定のボタンを出さない（私立の権限は変えない）');
  }
  // ---- V: 表示（history-view.js）
  {
    const sb = loadWithSelects(handlers({}));
    await tick(4);
    const HV = sb.context.ScoreHistoryView;
    const doc = sb.document;
    const req = (raw, max, extra) => Object.assign({ status: 'OK', requiredRawScore: raw, rawScoreMax: max, message: '60％合格目安まで、当日5科で最低' + raw + '点（' + max + '点満点）が必要です。', reasons: [], targetIncludesEsatj: false, esatjUsed: null }, extra || {});
    const lowerView = {
      examYear: 2028, today: '2026-11-30', studentGrade: '中2', lowerGrade: true, estimateTitle: '今の成績が中3まで続いた場合の目安', standardModel: '標準方式での試算（5教科・学力検査7：調査書3）',
      targetLabel: '60％合格目安', esatjUsed: null,
      grade: { year: 2026, grade: '中2', term: '前期', label: '中2・前期（2026年度）', isComplete: true, sonNaishin: 36, kansanNaishin: 52, referenceScore300: 240 },
      targetSchools: [
        { priority: 1, displayName: '合成都立A高校 普通科', requirement: req(329, 500), materialYear: 2027 },
        { priority: 2, displayName: '合成都立B高校 普通科', requirement: { status: 'NOT_COMPUTABLE', requiredRawScore: null, rawScoreMax: null, message: '', reasons: ['この学校・学科の入試方式がまだ登録されていません。'], targetIncludesEsatj: null, esatjUsed: null }, materialYear: null }
      ]
    };
    const t1 = flatten(HV.buildTargetSchoolsView(doc, lowerView));
    check_(/今の成績が中3まで続いた場合の目安/.test(t1) && /標準方式での試算/.test(t1) && /使用した内申：中2・前期/.test(t1) && /52点/.test(t1) && /240点/.test(t1) &&
      /調査書点の目安/.test(t1), 'V1 中1・中2：「今の成績が中3まで続いた場合の目安」「標準方式での試算」「使用した内申：中2・前期」・52/65・240/300');
    check_(/2028年度入試を予定／2027年度資料で試算/.test(t1) && /329点（500点満点）/.test(t1) && /算出できません/.test(t1) && /入試方式がまだ登録されていません/.test(t1),
      'V2 学校別：両年度を表示して過年度資料で329/500、資料がなければ理由');
    const noGrade = flatten(HV.buildTargetSchoolsView(doc, Object.assign({}, lowerView, { grade: null, targetSchools: [] })));
    check_(/内申点（9教科評定）を入力する/.test(noGrade) && /志望校はこのまま保存・変更できます/.test(noGrade), 'V3 評定がなければ既存の内申入力へ案内（志望校はそのまま使える）');
    const g3 = {
      examYear: 2027, today: '2026-11-30', studentGrade: '中3', targetLabel: '60％合格目安', esatjUsed: null, grade: null,
      provisional: { label: '中3 仮評定による参考値', schoolYear: 2026, subjects: null, totals: { total3: { value: null }, total5: { value: 20 }, totalSub4: { value: 16 }, total9: { value: 36 } }, sonNaishin: 36, kansanNaishin: 52, kansanMax: 65, referenceScore300: 240, status: 'complete' },
      targetSchools: [{ priority: 1, displayName: '合成都立A高校 普通科', requirement: { status: 'NOT_COMPUTABLE', reasons: ['中3の正式な評定（前期または後期）がまだ登録されていません。'] }, provisionalRequirement: req(329, 500) }]
    };
    const t3 = flatten(HV.buildTargetSchoolsView(doc, g3));
    check_(/中3 仮評定による参考値/.test(t3) && /合計だけで計算しています/.test(t3) && /そろっている数値：5科・副教科4科・9科・都立の換算内申/.test(t3) && !/登録完了|使う予定/.test(t3) && /必要当日点（正式な評定）/.test(t3) && /必要当日点（中3 仮評定による参考値）/.test(t3) && /329点（500点満点）/.test(t3),
      'V4 中3：「中3 仮評定による参考値」を正式な評定と分けて表示（合計方式は合計だけ・そろっている数値を表示し、用途の状態は出さない）・学校別の当日点も別の行');
    const old = flatten(HV.buildTargetSchoolsView(doc, { examYear: 2027, targetLabel: '60％合格目安', grade: null, targetSchools: [{ priority: 1, displayName: 'X', requirement: req(300, 500) }] }));
    check_(/必要当日点 300点（500点満点）/.test(old) && !/仮評定/.test(old) && !/標準方式/.test(old), 'V5 仮評定がない中3の表示は従来どおり');
    // TOKYO-R9-PROVISIONAL (2026-12-05): a server that returns provisionalOnly -> 中3 sees ONLY the 仮評定 estimate
    // (synthetic values; 398 = ceil((700 - 143) x 500 / 700) for a made-up 目安 700 / 1000).
    const NC = (groups) => ({ status: 'NOT_COMPUTABLE', requiredRawScore: null, rawScoreMax: null, message: '', reasons: [], label: '必要当日点（中3の仮評定による目安）', reasonGroups: groups });
    const g3new = {
      examYear: 2027, studentGrade: '中3', targetLabel: '60％合格目安', provisionalOnly: true, estimateLabel: '必要当日点（中3の仮評定による目安）',
      estimateNote: '中3の仮評定（学校から伝えられた値を自分で入力したもの）による目安です。実際の入試では、中学校が作成する調査書（正式な評定）が使われます。',
      grade: { label: '中3 前期（2026年度）', isComplete: true, sonNaishin: 36, kansanNaishin: 52, referenceScore300: 240 },
      provisional: { subjects: null, totals: { total3: { value: null }, total5: { value: 11 }, totalSub4: { value: 10 }, total9: { value: 21 } }, kansanNaishin: 31, kansanMax: 65, referenceScore300: 143 },
      provisionalGuide: { ready: true, missing: null, entryHint: null, canEnter: true },
      targetSchools: [
        { priority: 1, displayName: '合成都立A高校 普通科', requirement: req(250, 500), provisionalRequirement: req(398, 500), estimate: Object.assign(req(398, 500), { label: '必要当日点（中3の仮評定による目安）', reasonGroups: [] }) },
        { priority: 2, displayName: '合成都立B高校 普通科', requirement: req(250, 500), estimate: NC([{ kind: 'method', title: '選抜方式が計算未対応', messages: ['この学校・学科の選抜方式（7：3と10：0の選択型）は、まだ計算に対応していません。'] }]) },
        { priority: 3, displayName: '合成都立C高校 理数科', requirement: req(250, 500), estimate: NC([{ kind: 'school', title: '学校の方式・目安の不足', messages: ['この学校・学科の入試方式がまだ登録されていません。'] }]) }
      ]
    };
    const n1 = flatten(HV.buildTargetSchoolsView(doc, g3new));
    const count = (s, re) => (s.match(re) || []).length;
    check_(count(n1, /必要当日点（中3の仮評定による目安）/g) === 3 && /必要当日点（中3の仮評定による目安） 398点（500点満点）/.test(n1) && !/250点/.test(n1) &&
      !/正式な評定（前期または後期）|内申点（正式な評定）|使用した評定|必要当日点（正式な評定）|中3 前期/.test(n1),
      'R1 新サーバー：中3は仮評定の目安だけを各校1件（正式評定の結果行・未登録の警告・入力案内は出さない）');
    check_(/換算内申（65点満点） 31点/.test(n1) && /調査書点（300点満点換算） 143点/.test(n1) && /・選抜方式が計算未対応：この学校・学科の選抜方式（7：3と10：0の選択型）/.test(n1) &&
      /・学校の方式・目安の不足：この学校・学科の入試方式がまだ登録されていません/.test(n1) && !/仮評定の不足/.test(n1),
      'R2 仮評定の換算31・調査書点143、理由は分類つきで該当するものだけ');
    check_(/調査書（正式な評定）が使われます/.test(n1) && !/不要/.test(n1), 'R3 注記：実際の入試では調査書（正式な評定）が使われる（提出不要と読める表現なし）');
    const n2 = flatten(HV.buildTargetSchoolsView(doc, Object.assign({}, g3new, {
      provisional: { subjects: null, totals: { total3: { value: null }, total5: { value: 11 }, totalSub4: { value: null }, total9: { value: null } }, kansanNaishin: null, kansanMax: 65, referenceScore300: null },
      provisionalGuide: { ready: false, missing: '副教科4科の合計（または9科の合計）をもう一つ入力すると計算できます。', entryHint: 'このリンクでは入力できません。教室の端末か入力用のリンクで入力してください。', canEnter: false },
      targetSchools: [{ priority: 1, displayName: '合成都立A高校 普通科', requirement: req(250, 500), estimate: NC([{ kind: 'provisional', title: '仮評定の不足', messages: ['副教科4科の合計（または9科の合計）をもう一つ入力すると計算できます。'] }]) }]
    })));
    check_(/副教科4科の合計（または9科の合計）をもう一つ入力すると計算できます。/.test(n2) && /このリンクでは入力できません/.test(n2) && /・仮評定の不足：副教科4科の合計/.test(n2) &&
      /必要当日点（中3の仮評定による目安） 算出できません/.test(n2) && !/250点/.test(n2), 'R4 仮評定が足りない：不足する入力を示し、入口の案内はサーバーの値どおり（閲覧のみ）');
    const n3 = flatten(HV.buildTargetSchoolsView(doc, Object.assign({}, g3new, { provisional: null, provisionalGuide: { ready: false, missing: '中3の仮評定がまだ入力されていません。', entryHint: '「仮評定を入力・確認する」から入力できます。', canEnter: true }, targetSchools: [] })));
    check_(/中3の仮評定がまだ入力されていません。/.test(n3) && /「仮評定を入力・確認する」から入力できます。/.test(n3) && /志望校はまだ登録されていません/.test(n3) && !/内申点（正式な評定）/.test(n3),
      'R5 仮評定なし（正式評定のみ）：仮評定の入力へ案内し、正式評定の欄は出さない');
    const n4 = flatten(HV.buildTargetSchoolsView(doc, Object.assign({}, g3new, { targetSchools: [{ priority: 1, displayName: '合成都立C高校 理数科', estimate: NC([
      { kind: 'school', title: '学校の方式・目安の不足', messages: ['この学校・学科の入試方式がまだ登録されていません。', 'この学校・学科の60％合格目安がまだ登録されていません。'] }]) }] })));
    check_(count(n4, /学校の方式・目安の不足/g) === 1 && /・学校の方式・目安の不足：この学校・学科の入試方式がまだ登録されていません。この学校・学科の60％合格目安がまだ登録されていません。/.test(n4),
      'R7 同じ分類の理由が複数あっても見出しは1回（隔離QAのS0002で発見）');
    const stackedOf = (node) => { let n = 0; (function walk(x) { if (/\bstacked\b/.test(x.className || '')) n++; (x.children || []).forEach(walk); })(node); return n; };
    check_(stackedOf(HV.buildTargetSchoolsView(doc, g3new)) === 3 && stackedOf(HV.buildTargetSchoolsView(doc, lowerView)) === 0 && stackedOf(HV.buildTargetSchoolsView(doc, g3)) === 0,
      'R8 中3の目安の行は見出しと値を縦に並べる（360pxで横に詰めて折り返さない）・従来の表示はそのまま');
    const lowerNew = flatten(HV.buildTargetSchoolsView(doc, Object.assign({}, lowerView, { provisionalOnly: true })));
    check_(lowerNew === t1, 'R6 中1・中2の表示は従来のまま');
  }
  // ---- U: PROVISIONAL-UI（2026-12-03）：スマホで全文が読める表示・用途を尋ねない・保存結果と使える数値
  {
    const open = async (prov) => {
      const sb = loadWithSelects(handlers(Object.assign({}, makeCareerServer().handlers, prov.handlers)));
      await tick(6);
      await pick(sb, 1);
      sb.context.ScoreAppUi.showProvisional();
      await tick(10);
      return sb;
    };
    const save = async (sb) => { sb.context.ScoreAppUi.provToConfirm(); sb.context.ScoreAppUi.provSave(); await tick(10); };
    // empty record
    const prov0 = makeProvServer();
    const sb0 = await open(prov0);
    const card0 = el(sb0, 'provStatus').children[0];
    check_(!!card0 && card0.className === 'prov-status' && card0.children.length === 2 && /まだ入力されていません/.test(flatten(card0)) && !/換算内申|算出できません/.test(flatten(card0)),
      'U1 未入力：集計は「まだ入力されていません」の1行だけ（空の合計や「算出できません」を並べず、最初の入力欄を押し出さない）');
    setMode(sb0, 'totals');
    const s3 = provSel(sb0, 'total3');
    const row3 = el(sb0, 'provTotals').children[0];
    const lab3 = findIn(row3, (n) => n.tagName === 'LABEL');
    const sub3 = findIn(row3, (n) => n.className === 'prov-sub');
    const labSub = findIn(el(sb0, 'provTotals').children[2], (n) => n.tagName === 'LABEL');
    check_(lab3 && lab3.textContent === '3科' && lab3.htmlFor === 'prov_total3' && sub3 && flatten(sub3) === '英語・数学・国語 （3〜15）' && sub3.children[0].className === 'prov-range' &&
      row3.children[0].children.indexOf(sub3) === 2 &&
      labSub.textContent === '副教科4科' && /音楽・美術・保健体育・技術家庭 ?（4〜20）/.test(flatten(el(sb0, 'provTotals').children[2])) &&
      findIn(el(sb0, 'provTotals').children[3], (n) => n.tagName === 'LABEL').textContent === '9科' && /（9〜45）/.test(flatten(el(sb0, 'provTotals').children[3])) &&
      String(s3.getAttribute('aria-describedby')).split(' ').indexOf('prov_total3_sub') !== -1 && s3.options[0].textContent === '未入力',
    'U2 合計の行の見出しは「3科」「5科」「副教科4科」「9科」、内訳と範囲は行幅いっぱいの補足（範囲は1行に保つ。ラベルは各選択欄に関連付け）');
    const subjRow = findIn(el(sb0, 'provSubjects').children[0], (n) => n.tagName === 'LABEL');
    check_(subjRow.textContent === '英語' && subjRow.htmlFor === 'prov_english' && el(sb0, 'provSubjects').children.every((w) => w.className === 'prov-field' && w.children[0].className === 'prov-row'),
      'U3 教科別の行も専用の行（共有の .subject-row の幅設定は使わない）・ラベルを関連付け');
    // 3科 only
    provSel(sb0, 'total3').value = '12';
    await save(sb0);
    const st3 = flatten(el(sb0, 'provStatus'));
    const m3 = el(sb0, 'careerMessage').textContent;
    check_(prov0.db.totals.total3 === 12 && /✓ 3科合計 登録済み/.test(st3) && !/5科合計|9科合計|都立の換算内申 計算可/.test(st3) &&
      /計算には5科と副教科4科の合計が必要です/.test(st3) && !/都立の換算には追加の入力/.test(st3) && m3 === '仮評定を保存しました。\n3科合計 登録済み\n続けて都立志望校を確認してください。都立を受けない場合や後で入力する場合は「メニューに戻る」を押してください。' && activeStep(sb0) === 'career-targets',
    'U4 3科12だけ保存：「3科合計 登録済み」だけ（5科・9科・都立は完了扱いにしない）。換算内申の欄は足りない情報を短い文で示す');
    check_((provBadge(sb0, 'total3') || {}).textContent === '登録済み' && provSel(sb0, 'total3').disabled === true && provSel(sb0, 'total5').disabled === false,
      'U5 保存後：登録済みの3科は固定（「登録済み」）、空欄の5科は追記できる');
    // 都立志望校あり・換算できない
    const provT = makeProvServer();
    provT.db.totals.total5 = 20; provT.db.rev = 1; provT.db.tokyoImplied = true;
    const sbT = await open(provT);
    const stT = flatten(el(sbT, 'provStatus'));
    check_(/・都立の換算には追加の入力が必要です/.test(stT) && /計算には副教科4科の合計（または9科）が必要です/.test(stT) && /✓ 5科合計 登録済み/.test(stT),
      'U6 都立志望校があり換算できないときは「都立の換算には追加の入力が必要です」、足りないのは副教科4科（または9科）');
    // 9科 only: no breakdown
    const prov9 = makeProvServer();
    prov9.db.totals.total9 = 36; prov9.db.rev = 1;
    const sb9 = await open(prov9);
    const st9 = flatten(el(sb9, 'provStatus'));
    check_(/✓ 9科合計 登録済み/.test(st9) && !/5科合計|副教科4科合計/.test(st9) && provSel(sb9, 'total5').value === '' && provSel(sb9, 'totalSub4').value === '' &&
      /計算には5科と副教科4科の合計が必要です（片方と9科でも計算できます）/.test(st9), 'U7 9科だけ：内訳は推定しない（5科・副教科4科は空欄のまま）');
    // all 9 subjects 4: sums from the subjects are 「自動計算（教科別の合計）」, same 換算52/240
    const provS = makeProvServer();
    const sbS = await open(provS);
    P_SUBJ.forEach((k) => { provSel(sbS, k).value = '4'; provSel(sbS, k).onchange(); });
    check_((provBadge(sbS, 'total5') || {}).textContent === '自動計算' && /prov-badge-auto/.test((provBadge(sbS, 'total5') || {}).className) && (provBadge(sbS, 'total9') || {}).textContent === '自動計算',
      'U8 教科がそろって決まる合計には「自動計算」を付ける（入力欄）');
    sbS.context.ScoreAppUi.provToConfirm();
    const cfS = flatten(el(sbS, 'provConfirmRows'));
    check_(/5科 +20（自動計算）/.test(cfS) && /副教科4科 +16（自動計算）/.test(cfS) && !/教科別から計算/.test(cfS), 'U9 確認画面：自動計算の値は「（自動計算）」');
    sbS.context.ScoreAppUi.provSave();
    await tick(10);
    const stS = flatten(el(sbS, 'provStatus'));
    check_(/5科合計 +20 +自動計算（教科別の合計）/.test(stS) && /52 \/ 65/.test(stS) && /240点/.test(stS) && /都立の換算内申 計算可/.test(el(sbS, 'careerMessage').textContent),
      'U10 全9科4：合計は「自動計算（教科別の合計）」・換算52/65・調査書点240（5科20・9科36と同じ結果）');
    // saved 5科・9科 -> 副教科4科 from the totals: never 「教科別から計算」
    const provC = makeProvServer();
    provC.db.totals.total5 = 20; provC.db.totals.total9 = 36; provC.db.rev = 1;
    const sbC = await open(provC);
    sbC.context.ScoreAppUi.provToConfirm();
    const cfC = flatten(el(sbC, 'provConfirmRows'));
    check_((provBadge(sbC, 'totalSub4') || {}).textContent === '自動計算' && /副教科4科 +16（自動計算）/.test(cfC) && !/教科別/.test(cfC) &&
      /自動計算（9科＝5科＋副教科4科）/.test(flatten(el(sbC, 'provStatus'))) && !/教科別の合計/.test(flatten(el(sbC, 'provStatus'))),
    'U11 合計同士（5科・9科）から求めた副教科4科は「自動計算（9科＝5科＋副教科4科）」で、「教科別」とは表示しない');
    // the previous server (uses required): the saved uses are sent back unchanged, never cleared
    const provOld = makeProvServer({ usesOptional: false });
    provOld.db.totals.total3 = 12; provOld.db.rev = 1; provOld.db.uses = ['private3', 'private5'];
    const sbO = await open(provOld);
    setMode(sbO, 'totals');
    provSel(sbO, 'total5').value = '20';
    await save(sbO);
    const plO = provCalls(sbO, 'saveStudentProvisionalGrade')[0].payload;
    check_(JSON.stringify(plO.uses) === '["private3","private5"]' && provOld.db.uses.join() === 'private3,private5' && provOld.db.totals.total5 === 20,
      'U12 用途の項目が必要な以前のサーバーには、保存済みの用途をそのまま送り返す（空配列で消さない）');
    // the current server: uses left out, the saved ones stay
    const provNew = makeProvServer();
    provNew.db.totals.total3 = 12; provNew.db.rev = 1; provNew.db.uses = ['tokyo'];
    const sbN = await open(provNew);
    setMode(sbN, 'totals');
    provSel(sbN, 'total5').value = '20';
    await save(sbN);
    check_(!('uses' in provCalls(sbN, 'saveStudentProvisionalGrade')[0].payload) && provNew.db.uses.join() === 'tokyo', 'U13 対応したサーバーには用途を送らない（保存済みの用途はサーバーが保持）');
    // contradiction / teacher permission
    const provX = makeProvServer();
    const sbX = await open(provX);
    setMode(sbX, 'subjects');
    setMode(sbX, 'totals');
    provSel(sbX, 'total5').value = '20'; provSel(sbX, 'totalSub4').value = '16'; provSel(sbX, 'total9').value = '35';
    setMode(sbX, 'subjects');
    await save(sbX);
    check_(provModeOf(sbX) === 'totals' && /35/.test((provErr(sbX, 'total9') || {}).textContent || '') && provX.db.rev === 0, 'U14 矛盾は該当の合計欄に理由を出し、その入力方法を表示（保存しない）');
    const provG = makeProvServer();
    provG.db.totals.total3 = 12; provG.db.rev = 1; provG.db.grantedAt = '2026-12-03T01:02:03.000Z';
    const sbG = await open(provG);
    check_((provBadge(sbG, 'total3') || {}).textContent === '' && provSel(sbG, 'total3').disabled === false, 'U15 先生の許可中は登録済みの値も選び直せる（「登録済み」の印を外す）');
    provSel(sbG, 'total3').value = '13';
    await save(sbG);
    const plG = provCalls(sbG, 'saveStudentProvisionalGrade')[0].payload;
    check_(plG.editGrantedAt === '2026-12-03T01:02:03.000Z' && provG.db.totals.total3 === 13 && provG.db.grantedAt === null && provSel(sbG, 'total3').disabled === true &&
      (provBadge(sbG, 'total3') || {}).textContent === '登録済み', 'U16 許可による1回の修正を保存すると、再び固定（「登録済み」）');
  }
  // ---- 静的確認
  {
    const html = fs.readFileSync(path.join(PUBLIC_DIR, 'index.html'), 'utf8');
    check_(['step-provisional', 'step-provisional-confirm', 'showProvisionalBtn', 'provModeGroup', 'provSubjectsBlock', 'provTotalsBlock'].every((id) => html.indexOf('id="' + id + '"') !== -1) &&
      /<legend class="prov-mode-legend">入力方法<\/legend>/.test(html) && /type="radio" name="provModeChoice" id="provModeSubjects" value="subjects"/.test(html) &&
      /type="radio" name="provModeChoice" id="provModeTotals" value="totals"/.test(html) && /<span>教科別<\/span>/.test(html) && /<span>合計<\/span>/.test(html) &&
      /学校で分かった分だけ入力できます/.test(html) && !/id="provMode"|id="provUses"|この内申を使う予定/.test(html), 'S1 index.html：仮評定の画面・「入力方法」の2択（教科別／合計）・使う予定の欄はない・メニューのボタン');
    const app = fs.readFileSync(path.join(PUBLIC_DIR, 'app.js'), 'utf8');
    const blk = app.slice(app.indexOf('// ===== CAREER-GRADES-3 (2026-11-30): 中3の仮評定'), app.indexOf('// ===== 戻る操作 ====='));
    check_(!/localStorage|sessionStorage|console\.log/.test(blk) && /ScoreApi\.post\('saveStudentProvisionalGrade'/.test(blk) && /ScoreApi\.read\('getStudentProvisionalGrade'/.test(blk),
      'S2 仮評定の値を端末に保存しない・ログに出さない');
  }
  // ---- 公開時のキャッシュ（2026-12-01）: 第1段の公開版（?v=20261130c）と別の版番号にし、新しいHTMLが古いJSを読まないようにする
  {
    const html = fs.readFileSync(path.join(PUBLIC_DIR, 'index.html'), 'utf8');
    const vs = (html.match(/\.(?:js|css)\?v=([0-9a-z]+)/g) || []).map((m) => m.split('?v=')[1]);
    check_(vs.length === 6 && vs.every((v) => v === vs[0]) && ['20261130c', '20261201a', '20261201b', '20261201c', '20261203a', '20261205a'].indexOf(vs[0]) === -1,
      'S3 index.htmlのCSS・JS 6件は同じ版番号で、第1段の公開版（20261130c）・第2/3段（20261201a）・入塾前点数の候補（20261201b）・623d02c（20261201c）・0eaa36d（20261203a）・公開中のd0f0900（20261205a）とは別');
  }
  console.log('=== career_grades_ui_test.js: PASS=' + pass + ' FAIL=' + fail + ' ===');
  if (fail) process.exitCode = 1;
})();
