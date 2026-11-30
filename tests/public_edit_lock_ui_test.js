// SCORE-EDIT-LOCK-S2: lock after registration + teacher re-edit permission in the Public score app.
//
// Same method as tests/public_device_access_ui_test.js (fake DOM from the real index.html; real config.js / device-auth.js /
// api.js / app.js in node:vm). The harness below is copied from that file so the existing test files stay unchanged.
// The server is the source of truth for the lock; these checks cover what the screen shows and what it sends.
// Synthetic data only; no network.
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
  return { context, document: document_, fetchState, consoleLog, store, storageLog };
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


// ===== SCORE-EDIT-LOCK-S2 UI checks =====
const PE_TOKEN_S2 = PE_TOKEN;
const HIST_PARTIAL = { test_id: 'T1', test_name: '合成テスト', japanese: 65, math: 62, english: 61, science: 63, social: 64, five_subject_total: 315,
  japanese_rank: null, math_rank: null, english_rank: 21, science_rank: null, social_rank: null, total_rank: 20 };
const HIST_FULL = Object.assign({}, HIST_PARTIAL, { test_id: 'T2', test_name: '合成テスト2', japanese_rank: 1, math_rank: 2, science_rank: 3, social_rank: 4 });
const HIST_GRANTED = Object.assign({}, HIST_FULL, { test_id: 'T3', test_name: '合成テスト3', edit_granted: true });
function s2Handlers(extra) {
  return baseHandlers(Object.assign({
    getScoreHistory: () => ({ ok: true, history: [HIST_PARTIAL, HIST_FULL, HIST_GRANTED] }),
    getScoreFeedback: () => ({ ok: true, feedback: [] }),
    getRelativeGrowth: () => ({ ok: true, relativeGrowth: null })
  }, extra || {}));
}
async function toTests(sb) {
  await search(sb, '合成');
  sb.document.getElementById('studentList').children[0].click();
  await tick(10);
}
async function openHistory(sb, idx) {
  sb.context.ScoreAppUi.showScoreHistory();
  await tick(8);
  sb.document.getElementById('historyList').children[idx].click();
  await tick(8);
}
const RANK_IDS = ['hdr_english', 'hdr_math', 'hdr_science', 'hdr_social', 'hdr_japanese', 'hdr_total'];
const G_KEYS = ['japanese', 'social', 'math', 'science', 'music', 'art', 'pe', 'tech_home', 'english'];
function peRow(id, name) { return { privateExamId: id, schoolName: name, courseName: '', examDate: '2027-02-10', daysRemaining: 76 }; }
function peList(state, rows, granted) { return { ok: true, displayName: '合成生徒', examYear: 2027, today: '2026-11-26', maxPrivateExams: 10, privateExams: rows, entryState: state, editGranted: !!granted }; }

(async () => {
  // ---- L1: test list shows a teacher-allowed re-entry
  {
    const sb = loadSandbox(s2Handlers({ listAvailableTests: () => ({ ok: true, tests: [{ testId: 'T1', testName: '合成テスト' }, { testId: 'T9', testName: '再入力テスト', resubmit: true }] }) }), { stored: KEY_A });
    await tick(8);
    await toTests(sb);
    const items = sb.document.getElementById('testList').children.map((c) => c.textContent);
    check_(items[0] === '合成テスト' && items[1] === '再入力テスト（先生の許可で修正）', 'L1 先生が許可した再入力テストは一覧に「先生の許可で修正」と表示（通常テストは従来どおり）');
  }
  // ---- L2: history ranks
  {
    const sb = loadSandbox(s2Handlers(), { stored: KEY_A });
    await tick(8);
    await toTests(sb);
    await openHistory(sb, 0);
    const dis = RANK_IDS.map((id) => sb.document.getElementById(id).disabled);
    check_(dis[0] === true && dis[5] === true && dis[1] === false && dis[2] === false, 'L2-1 登録済みの順位（英語・合計）は入力不可、空欄の順位は入力できる');
    check_(sb.document.getElementById('saveHistoryRankBtn').hidden === false && /空欄の教科だけ/.test(sb.document.getElementById('hdRankMessage').textContent), 'L2-2 一部登録済みなら保存ボタンを出し、変更できない理由と先生への相談を案内');
    sb.context.ScoreAppUi.backToScoreHistory();
    sb.document.getElementById('historyList').children[1].click();
    await tick(8);
    check_(RANK_IDS.every((id) => sb.document.getElementById(id).disabled) && sb.document.getElementById('saveHistoryRankBtn').hidden === true && /先生に伝えて/.test(sb.document.getElementById('hdRankMessage').textContent), 'L2-3 全項目登録済みなら閲覧のみ（保存ボタンなし・先生に伝える案内）');
    sb.context.ScoreAppUi.backToScoreHistory();
    sb.document.getElementById('historyList').children[2].click();
    await tick(8);
    check_(RANK_IDS.every((id) => !sb.document.getElementById(id).disabled) && sb.document.getElementById('saveHistoryRankBtn').hidden === false && /先生の許可/.test(sb.document.getElementById('hdRankMessage').textContent), 'L2-4 許可中（edit_granted）は登録済みの順位も修正できる');
  }
  // ---- L3: rank save re-locks with the saved values (the permission is used up)
  {
    const saved = Object.assign({}, HIST_FULL, { test_id: 'T3', test_name: '合成テスト3' }); // server returns no edit_granted after the save
    const sb = loadSandbox(s2Handlers({ saveScoreRank: () => ({ ok: true, history: saved }) }), { stored: KEY_A });
    await tick(8);
    await toTests(sb);
    await openHistory(sb, 2);
    sb.context.ScoreAppUi.saveHistoryRank();
    await tick(8);
    const calls = sb.fetchState.calls.filter((c) => c.action === 'saveScoreRank');
    check_(calls.length === 1 && RANK_IDS.every((id) => sb.document.getElementById(id).disabled) && /保存しました/.test(sb.document.getElementById('hdRankMessage').textContent), 'L3 許可中の保存は1回だけ送り、保存後は再びロック表示（再取得した値が正本）');
  }
  // ---- L4: EDIT_LOCKED from the server is shown (no resend)
  {
    const sb = loadSandbox(s2Handlers({ saveScoreRank: () => ({ ok: false, errorCode: 'EDIT_LOCKED', error: '登録済みの内容は変更できません。修正が必要な場合は先生に伝えてください。' }) }), { stored: KEY_A });
    await tick(8);
    await toTests(sb);
    await openHistory(sb, 0);
    sb.context.ScoreAppUi.saveHistoryRank();
    await tick(8);
    check_(sb.fetchState.calls.filter((c) => c.action === 'saveScoreRank').length === 1 && /先生に伝えて/.test(sb.document.getElementById('hdRankMessage').textContent), 'L4 サーバーのEDIT_LOCKEDは案内を表示し、自動再送しない');
  }
  // ---- L5: grades
  async function gradeForm(record, granted) {
    const sb = loadSandbox(s2Handlers({ getGradeHistory: () => Object.assign({ ok: true, record: record }, granted ? { editGranted: true } : {}) }), { stored: KEY_A });
    await tick(8);
    await toTests(sb);
    sb.context.ScoreAppUi.showGradeInput();
    sb.context.ScoreAppUi.goToGradeForm();
    await tick(8);
    return sb;
  }
  const partialRec = { studentId: 'S0001', year: 2026, grade: '中2', term: '前期', revision: 1, subjects: { japanese: 4, social: null, math: 3, science: null, music: null, art: null, pe: null, tech_home: null, english: null }, confirmationStatus: 'unconfirmed' };
  const fullRec = Object.assign({}, partialRec, { subjects: { japanese: 4, social: 3, math: 3, science: 4, music: 3, art: 3, pe: 4, tech_home: 3, english: 5 } });
  {
    const sb = await gradeForm(null, false);
    check_(G_KEYS.every((k) => !sb.document.getElementById('g_' + k).disabled) && sb.document.getElementById('gradeFormConfirmBtn').hidden === false, 'L5-1 未登録の評定は全教科入力できる（従来どおり）');
    const sb2 = await gradeForm(partialRec, false);
    check_(sb2.document.getElementById('g_japanese').disabled && sb2.document.getElementById('g_math').disabled && !sb2.document.getElementById('g_english').disabled && sb2.document.getElementById('gradeFormConfirmBtn').hidden === false && /空欄の教科だけ/.test(sb2.document.getElementById('gradeFormMessage').textContent), 'L5-2 登録済み教科は入力不可・空欄の教科は入力できる・案内表示');
    const sb3 = await gradeForm(fullRec, false);
    check_(G_KEYS.every((k) => sb3.document.getElementById('g_' + k).disabled) && sb3.document.getElementById('gradeFormConfirmBtn').hidden === true && /先生に伝えて/.test(sb3.document.getElementById('gradeFormMessage').textContent), 'L5-3 全教科登録済みは閲覧のみ（確認ボタンなし・先生に伝える案内）');
    const sb4 = await gradeForm(fullRec, true);
    check_(G_KEYS.every((k) => !sb4.document.getElementById('g_' + k).disabled) && sb4.document.getElementById('gradeFormConfirmBtn').hidden === false && /先生の許可/.test(sb4.document.getElementById('gradeFormMessage').textContent), 'L5-4 許可中（editGranted）は登録済み教科も修正できる');
  }
  // ---- L6: private exams (B3 link)
  async function peOpen(handlers, opts) {
    const sb = loadSandbox(baseHandlers(handlers), Object.assign({ hash: '#pe=' + PE_TOKEN_S2 }, opts || {}));
    await tick(10);
    return sb;
  }
  {
    const sb = await peOpen({ listStudentPrivateExams: () => peList('locked', [peRow('PE1', '合成私立A')]) });
    const card = sb.document.getElementById('privateExamList').children[0];
    const inputs = card.children.filter((c) => c.tagName === 'INPUT');
    const buttons = card.children.filter((c) => c.tagName === 'BUTTON');
    check_(inputs.length === 3 && inputs.every((i) => i.disabled) && buttons.every((b) => b.hidden), 'L6-1 入力完了済み（locked）の一覧は閲覧のみ（入力欄無効・保存/削除ボタンなし）');
    check_(sb.document.getElementById('addPrivateExamBtn').hidden && sb.document.getElementById('completePrivateExamsBtn').hidden && /先生に伝えて/.test(sb.document.getElementById('privateExamsMessage').textContent), 'L6-2 locked: 追加・入力完了ボタンなし、先生に伝える案内');
    check_(sb.document.getElementById('privateExamList').children.length === 1, 'L6-3 locked: 空の入力欄（下書き）を追加しない');
  }
  {
    const sb = await peOpen({ listStudentPrivateExams: () => peList('open', []) });
    check_(sb.document.getElementById('completePrivateExamsBtn').hidden === true && sb.document.getElementById('addPrivateExamBtn').hidden === false, 'L6-4 入力中で保存済みの受験校が無いときは入力完了ボタンを出さない');
  }
  {
    const sb = await peOpen({
      listStudentPrivateExams: () => peList('open', [peRow('PE1', '合成私立A')]),
      completeStudentPrivateExams: () => peList('locked', [peRow('PE1', '合成私立A')])
    });
    check_(sb.document.getElementById('completePrivateExamsBtn').hidden === false, 'L6-5 入力中で保存済みの受験校があれば入力完了ボタンを出す');
    sb.context.ScoreAppUi.completePrivateExams();
    await tick(8);
    const calls = sb.fetchState.calls.filter((c) => c.action === 'completeStudentPrivateExams');
    check_(calls.length === 1 && calls[0].method === 'POST' && JSON.stringify(Object.keys(calls[0].payload).sort()) === JSON.stringify(['accessToken', 'action']) && calls[0].url.indexOf('pe1_') === -1, 'L6-6 入力完了はPOST 1回・本文はaccessTokenとactionだけ（端末キー・studentIdを送らない、URLにトークンなし）');
    check_(sb.document.getElementById('completePrivateExamsBtn').hidden && sb.document.getElementById('addPrivateExamBtn').hidden && /入力を完了しました/.test(sb.document.getElementById('privateExamsMessage').textContent), 'L6-7 完了後はロック表示（追加・完了ボタンなし）');
  }
  {
    const sb = await peOpen({ listStudentPrivateExams: () => peList('open', [peRow('PE1', '合成私立A')]), completeStudentPrivateExams: () => peList('locked', []) }, { confirm: false });
    sb.context.ScoreAppUi.completePrivateExams();
    await tick(8);
    check_(sb.fetchState.calls.filter((c) => c.action === 'completeStudentPrivateExams').length === 0, 'L6-8 確認ダイアログでキャンセルすれば送らない');
  }
  {
    const sb = await peOpen({ listStudentPrivateExams: () => peList('open', [peRow('PE1', '合成私立A')]), completeStudentPrivateExams: () => peList('locked', []) });
    sb.context.ScoreAppUi.addPrivateExamRow();
    const cards = sb.document.getElementById('privateExamList').children;
    cards[cards.length - 1].children.filter((c) => c.tagName === 'INPUT')[0].value = '保存していない私立';
    sb.context.ScoreAppUi.completePrivateExams();
    await tick(8);
    check_(sb.fetchState.calls.filter((c) => c.action === 'completeStudentPrivateExams').length === 0 && /保存していない受験校/.test(sb.document.getElementById('privateExamsMessage').textContent), 'L6-9 未保存の受験校があるときは入力完了を送らず案内する');
  }
  {
    let n = 0;
    const sb = await peOpen({
      listStudentPrivateExams: () => (++n === 1 ? peList('open', [peRow('PE1', '合成私立A')]) : peList('locked', [peRow('PE1', '合成私立A')])),
      completeStudentPrivateExams: () => ({ __networkError: true })
    });
    sb.context.ScoreAppUi.completePrivateExams();
    await tick(12);
    check_(sb.fetchState.calls.filter((c) => c.action === 'completeStudentPrivateExams').length === 1 && sb.fetchState.calls.filter((c) => c.action === 'listStudentPrivateExams').length === 2 && sb.document.getElementById('completePrivateExamsBtn').hidden, 'L6-10 通信結果不明なら再送せず一覧を読み直して状態を表示');
  }
  {
    let n = 0;
    const sb = await peOpen({
      listStudentPrivateExams: () => (++n === 1 ? peList('open', [peRow('PE1', '合成私立A')], true) : peList('locked', [peRow('PE1', '合成私立A')])),
      saveStudentPrivateExam: () => ({ ok: false, errorCode: 'EDIT_LOCKED', error: '登録済みの内容は変更できません。修正が必要な場合は先生に伝えてください。' })
    });
    check_(/先生の許可/.test(sb.document.getElementById('privateExamsMessage').textContent), 'L6-11 許可中（editGranted）は修正できる旨と入力完了の案内を表示');
    const card = sb.document.getElementById('privateExamList').children[0];
    card.children.filter((c) => c.tagName === 'BUTTON')[0].click();
    await tick(12);
    check_(sb.fetchState.calls.filter((c) => c.action === 'saveStudentPrivateExam').length === 1 && sb.fetchState.calls.filter((c) => c.action === 'listStudentPrivateExams').length === 2 && /先生に伝えて/.test(sb.document.getElementById('privateExamsMessage').textContent) && sb.document.getElementById('addPrivateExamBtn').hidden, 'L6-12 保存がEDIT_LOCKEDなら再送せず一覧を読み直してロック表示');
  }
  // ---- L7: static
  {
    const app = fs.readFileSync(path.join(PUBLIC_DIR, 'app.js'), 'utf8');
    const html = fs.readFileSync(path.join(PUBLIC_DIR, 'index.html'), 'utf8');
    check_(/id="completePrivateExamsBtn"[^>]*hidden/.test(html) && /privateExamPost_\(access, 'complete'\)/.test(app) && /complete: 'completeStudentPrivateExams' \}/.test(app) && /isLink \? \{ accessToken: access\.token \} : \{ studentId: access\.studentId \}/.test(app),
      'L7-1 入力完了ボタンは初期非表示・B3のPOSTはaccessTokenだけ（CAREER-PRIVATE-EXAMS-2: 教室・入力可リンクはstudentIdで別action）');
    check_(!/ScoreApi\.(get|read)\('completeStudentPrivateExams'/.test(app), 'L7-2 入力完了をGET/readで送らない');
  }
  console.log('=== edit_lock_ui_test.js: PASS=' + pass + ' FAIL=' + fail + ' ===');
  process.exit(fail === 0 ? 0 : 1);
})().catch((e) => { console.error(e); process.exit(1); });
