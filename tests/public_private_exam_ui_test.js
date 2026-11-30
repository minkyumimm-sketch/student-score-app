// EXAM-GUIDANCE-PHASE3C: 生徒本人による私立受験校・受験日入力（Public UI）専用テスト。
// EXAM-GUIDANCE-PHASE3C-2 (B3): spec change. The screen now opens only via the per-student link (index.html#pe=<token>);
// the old "open by name selection and GET with studentId" expectations (PE-4/9/10b/12b/20/21/22a) were moved to the
// "open via link and POST with accessToken" expectations. Name-search -> 中3 selection shows guidance only (no API calls).
//
// 既存tests/public_grade_input_ui_test.jsと同じ方式（実際のindex.htmlから最小限のfake DOMを作り、実際の
// config.js/api.js/app.jsをnode:vmでそのまま実行する）。下の「fake DOM・fetchモック・sandbox」部分は
// public_grade_input_ui_test.jsと同じ内容で、既存テストファイルを変更しないためにここへ写している
// （B3でlocation/history/window event/storage spyだけを追加）。
//
// 合成fixture（合成生徒・合成私立校名・合成日付・合成トークン）とモックfetchのみを使用する。実生徒データ・本番Spreadsheet・
// 実際のネットワークには一切アクセスしない。
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const PUBLIC_DIR = path.join(__dirname, '..');

let pass = 0;
let fail = 0;
const failures = [];

function assert(cond, message) {
  if (cond) {
    pass++;
  } else {
    fail++;
    failures.push(message);
    console.error('FAIL: ' + message);
  }
}

function assertEqual(actual, expected, message) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  assert(ok, message + ' (actual=' + JSON.stringify(actual) + ', expected=' + JSON.stringify(expected) + ')');
}

// ===== 最小限のfake DOM（実際のindex.htmlをパースして構築する） =====

function parseAttrs(attrString) {
  const attrs = {};
  const re = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)(?:\s*=\s*"([^"]*)")?/g;
  let m;
  while ((m = re.exec(attrString))) {
    attrs[m[1]] = m[2] === undefined ? true : m[2];
  }
  return attrs;
}

class FakeElement {
  constructor(tag, id) {
    this.tagName = (tag || 'div').toUpperCase();
    this.id = id || '';
    this.children = [];
    this.hidden = false;
    this.disabled = false;
    this.className = '';
    this.textContent = '';
    this._innerHTML = '';
    this._value = '';
    this._listeners = {};
    this.style = {};
    this.onclick = null;
    this.oninput = null;
    if (this.tagName === 'SELECT') this.options = [];
  }
  get classList() {
    const self = this;
    return {
      add: function (c) {
        if (self.className.split(/\s+/).indexOf(c) === -1) self.className = (self.className + ' ' + c).trim();
      },
      remove: function (c) {
        self.className = self.className.split(/\s+/).filter(function (x) { return x !== c; }).join(' ');
      },
      contains: function (c) {
        return self.className.split(/\s+/).indexOf(c) !== -1;
      }
    };
  }
  get value() {
    if (this.tagName === 'SELECT') {
      const opt = this.options[this.selectedIndex];
      return opt ? opt.value : '';
    }
    return this._value;
  }
  set value(v) {
    if (this.tagName === 'SELECT') {
      const target = String(v);
      const idx = this.options.findIndex(function (o) { return o.value === target; });
      this.selectedIndex = idx === -1 ? -1 : idx;
      return;
    }
    this._value = v;
  }
  get innerHTML() { return this._innerHTML; }
  set innerHTML(html) {
    this._innerHTML = html;
    if (html === '') this.children = []; // app.jsはクリア目的以外でinnerHTMLへ値を設定しない
  }
  appendChild(child) {
    this.children.push(child);
    if (this.tagName === 'SELECT' && child.tagName === 'OPTION') {
      this.options.push(child);
    }
    return child;
  }
  addEventListener(type, handler) {
    this._listeners[type] = this._listeners[type] || [];
    this._listeners[type].push(handler);
  }
  click() {
    if (typeof this.onclick === 'function') this.onclick();
  }
  focus() { this._focused = true; }
}

function buildDocumentStub(html) {
  const elementsById = new Map();

  // 第1パス: <select id="...">...</select>ブロックのoption一覧を取得する。
  const selectOptionsById = new Map();
  const selectRe = /<select\b([^>]*)>([\s\S]*?)<\/select>/g;
  let sm;
  while ((sm = selectRe.exec(html))) {
    const attrs = parseAttrs(sm[1]);
    if (!attrs.id) continue;
    const options = [];
    const optRe = /<option\b([^>]*)>/g;
    let om;
    while ((om = optRe.exec(sm[2]))) {
      const oAttrs = parseAttrs(om[1]);
      options.push(typeof oAttrs.value === 'string' ? oAttrs.value : '');
    }
    selectOptionsById.set(attrs.id, options);
  }

  // 第2パス: id属性を持つ全タグを汎用生成する。
  const tagRe = /<(\w+)\b([^>]*)>/g;
  let tm;
  while ((tm = tagRe.exec(html))) {
    const tag = tm[1];
    const attrs = parseAttrs(tm[2]);
    if (!attrs.id) continue;
    if (elementsById.has(attrs.id)) continue; // 同じidの再出現(閉じタグ誤検知等)を無視
    const el = new FakeElement(tag, attrs.id);
    if (typeof attrs.class === 'string') el.className = attrs.class;
    if (attrs.hidden === true) el.hidden = true;
    if (tag.toLowerCase() === 'select') {
      const opts = selectOptionsById.get(attrs.id) || [];
      opts.forEach(function (v) {
        const opt = new FakeElement('option');
        opt.value = v;
        el.options.push(opt);
      });
      el.selectedIndex = el.options.length ? 0 : -1;
    }
    elementsById.set(attrs.id, el);
  }

  const document_ = {
    getElementById: function (id) { return elementsById.get(id) || null; },
    createElement: function (tag) { return new FakeElement(tag); },
    querySelectorAll: function (selector) {
      if (selector !== '.step') throw new Error('test stub: unsupported selector ' + selector);
      const result = [];
      elementsById.forEach(function (el) {
        if (el.classList.contains('step')) result.push(el);
      });
      return result;
    },
    _elementsById: elementsById
  };
  return document_;
}

// ===== fetchモック =====

function makeJsonResponse_(obj) {
  const text = JSON.stringify(obj);
  return {
    status: 200, ok: true, redirected: false, url: 'https://script.google.com/macros/s/fake/exec',
    headers: { get: function () { return 'application/json'; } },
    text: function () { return Promise.resolve(text); }
  };
}

function parseQueryString_(url) {
  const qIndex = url.indexOf('?');
  const qs = qIndex === -1 ? '' : url.slice(qIndex + 1);
  const params = {};
  qs.split('&').filter(Boolean).forEach(function (pair) {
    const idx = pair.indexOf('=');
    const k = decodeURIComponent(pair.slice(0, idx));
    const v = decodeURIComponent(pair.slice(idx + 1));
    params[k] = v;
  });
  return params;
}

function makeFetchMock(state) {
  return function fakeFetch(url, opts) {
    try {
      const method = (opts && opts.method) || 'GET';
      let action, paramsOrBody;
      if (method === 'POST') {
        const bodyObj = JSON.parse(opts.body);
        action = bodyObj.action;
        paramsOrBody = bodyObj;
      } else {
        const params = parseQueryString_(url);
        action = params.action;
        paramsOrBody = params;
      }
      state.calls.push({ method: method, action: action, payload: paramsOrBody, url: url });
      const handler = state.handlers[action];
      if (!handler) {
        return Promise.resolve(makeJsonResponse_({ ok: false, error: 'mock: action not registered: ' + action }));
      }
      const outcome = handler(paramsOrBody, method);
      if (outcome && outcome.__networkError) {
        return Promise.reject(new Error(outcome.message || 'network error'));
      }
      return Promise.resolve(makeJsonResponse_(outcome));
    } catch (e) {
      return Promise.reject(e);
    }
  };
}

// ===== 高速fakeタイマー(debounce/retry待ちで実時間を消費しないようにする) =====

function makeFastTimers() {
  let nextId = 1;
  const handles = new Map();
  function fakeSetTimeout(fn) {
    const id = nextId++;
    const handle = setImmediate(function () {
      if (handles.has(id)) { handles.delete(id); fn(); }
    });
    handles.set(id, handle);
    return id;
  }
  function fakeClearTimeout(id) {
    const handle = handles.get(id);
    if (handle) { clearImmediate(handle); handles.delete(id); }
  }
  return { setTimeout: fakeSetTimeout, clearTimeout: fakeClearTimeout };
}

function tick(n) {
  let p = Promise.resolve();
  for (let i = 0; i < (n || 5); i++) {
    p = p.then(function () { return new Promise(function (r) { setImmediate(r); }); });
  }
  return p;
}

// ===== sandbox構築（実ファイルをそのままロードする） =====

// B3: storage spies that record any write (app.js must never call them; they also count reads).
const S1_TEST_DEVICE_KEY = 'dv1_' + 'ef'.repeat(32); // synthetic registered device key (S1)
function makeStorageSpy(log, name) {
  const data = {};
  return {
    getItem: (k) => { log.push(name + '.getItem:' + k); return Object.prototype.hasOwnProperty.call(data, k) ? data[k] : null; },
    setItem: (k, v) => { log.push(name + '.setItem:' + k + '=' + v); data[k] = String(v); },
    removeItem: (k) => { log.push(name + '.removeItem:' + k); delete data[k]; },
    clear: () => { log.push(name + '.clear'); },
    _data: data
  };
}

function loadSandbox(fetchHandlers, opts) {
  const o = opts || {};
  const html = fs.readFileSync(path.join(PUBLIC_DIR, 'index.html'), 'utf8');
  const document_ = buildDocumentStub(html);
  const fetchState = { handlers: fetchHandlers || {}, calls: [] };
  const timers = makeFastTimers();
  const storageLog = [];
  const consoleLog = [];
  const windowListeners = {};
  const location = { hash: o.hash || '', pathname: '/student-score-app/index.html', search: '' };
  const historyLog = [];
  let cookie = '';
  document_.__defineGetter__('cookie', () => { storageLog.push('cookie.get'); return cookie; });
  document_.__defineSetter__('cookie', (v) => { storageLog.push('cookie.set:' + v); cookie = v; });
  const recordConsole = (kind) => function () {
    consoleLog.push(kind + ':' + Array.prototype.map.call(arguments, (a) => { try { return typeof a === 'string' ? a : JSON.stringify(a); } catch (e) { return String(a); } }).join(' '));
  };

  const sandbox = {
    document: document_,
    fetch: makeFetchMock(fetchState),
    AbortController: global.AbortController,
    console: { log: recordConsole('log'), warn: recordConsole('warn'), error: recordConsole('error'), info: recordConsole('info') },
    setTimeout: timers.setTimeout,
    clearTimeout: timers.clearTimeout,
    location: location,
    history: {
      replaceState: (stateObj, title, url) => {
        historyLog.push(String(url));
        const s = String(url);
        const hashIdx = s.indexOf('#');
        location.hash = hashIdx === -1 ? '' : s.slice(hashIdx);
      }
    },
    addEventListener: (type, fn) => { (windowListeners[type] = windowListeners[type] || []).push(fn); },
    localStorage: makeStorageSpy(storageLog, 'localStorage'),
    sessionStorage: makeStorageSpy(storageLog, 'sessionStorage')
  };
  // CLASSROOM-KEY (2026-11-29): classroom page of a registered browser by default (tests/classroom_test_env.js).
  require('./classroom_test_env').install(sandbox, (typeof opts !== 'undefined' && opts) ? opts.classroomEnv : undefined);
  sandbox.window = sandbox;
  // SCORE-API-DEVICE-ACCESS-S1: start as a registered classroom tablet unless the case says otherwise (seeded directly into
  // the spy's backing data, so it is not logged as an app.js storage access). opts.unregisteredDevice tests the B3 link on an
  // unregistered device.
  if (!o.unregisteredDevice) sandbox.localStorage._data['scoreApp.deviceKey.v1'] = S1_TEST_DEVICE_KEY; // window===globalThis(このvmコンテキスト内)という実ブラウザの性質を再現する

  const context = vm.createContext(sandbox);
  // SCORE-API-DEVICE-ACCESS-S1: device-auth.js is loaded like index.html does (before api.js).
  ['config.js', 'device-auth.js', 'classroom-auth.js', 'api.js', 'app.js'].forEach(function (file) {
    const code = fs.readFileSync(path.join(PUBLIC_DIR, file), 'utf8');
    vm.runInContext(code, context, { filename: file });
  });

  return {
    context: context, document: document_, fetchState: fetchState, storageLog, consoleLog, historyLog, location,
    fire: (type) => (windowListeners[type] || []).forEach((fn) => fn({ type: type }))
  };
}

// 実DOMのtextContentは子要素を再帰的に連結するが、FakeElementは平坦なプロパティのため、
// テスト側でこの集約だけを再現する（app.js側の挙動を変えるものではない）。
function flattenText_(el) {
  if (!el.children || !el.children.length) return el.textContent || '';
  return el.children.map(flattenText_).join('');
}

async function selectFirstSearchResult_(sb, keyword) {
  sb.document.getElementById('studentSearch').value = keyword;
  sb.context.ScoreAppUi.onStudentSearchInput();
  await tick();
  const items = sb.document.getElementById('studentList').children;
  if (!items.length) throw new Error('no search result rendered for keyword=' + keyword);
  items[0].click();
  await tick();
}

const STUDENT = { studentId: 'S0001', displayName: 'テスト生徒', grade: '中2' };

function defaultHandlers(overrides) {
  const base = {
    ping: function () { return { ok: true }; },
    searchScoreEntryStudents: function () { return { ok: true, students: [STUDENT] }; },
    listAvailableTests: function () { return { ok: true, tests: [] }; },
    isAverageInputMember: function () { return { ok: true, isMember: false }; }
  };
  return Object.assign(base, overrides || {});
}

// ===== EXAM-GUIDANCE-PHASE3C: 私立受験校・受験日UI =====

const TODAY = '2026-11-19';
const G3 = { studentId: 'S0001', displayName: '合成中3一', grade: '中3' };
const G3B = { studentId: 'S0002', displayName: '合成中3二', grade: '中3' };
const G2 = { studentId: 'S0003', displayName: '合成中2', grade: '中2' };
const G1 = { studentId: 'S0004', displayName: '合成中1', grade: '中1' };
const ALL = [G3, G3B, G2, G1];
// Synthetic per-student tokens (correct format, only valid inside this test).
const TOKENS = { S0001: 'pe1_' + '1a'.repeat(32), S0002: 'pe1_' + '2b'.repeat(32) };
const DENIED = { ok: false, error: 'この専用リンクは使えません。先生から渡された最新の専用リンクで開いてください。', errorCode: 'PRIVATE_EXAM_ACCESS_DENIED' };

function daysBetween(from, to) {
  const a = from.split('-').map(Number);
  const b = to.split('-').map(Number);
  return Math.round((Date.UTC(b[0], b[1] - 1, b[2]) - Date.UTC(a[0], a[1] - 1, a[2])) / 86400000);
}

// server(PublicApi＋Service＋PrivateExamAccess)の振る舞いを模した合成backend。実データ・実ネットワークは使わない。
// B3: the 3 actions accept POST only, and the student is identified from accessToken (a studentId-only request is denied).
function makeBackend(opts) {
  const o = opts || {};
  const store = {}; // studentId -> [{privateExamId, schoolName, courseName, examDate}]
  const valid = Object.assign({}, TOKENS); // sid -> token
  let nextId = 1;
  const max = o.max || 10;
  function sidOf(p, method) {
    if (method !== 'POST') return null;
    const sid = Object.keys(valid).find((k) => valid[k] === p.accessToken);
    if (!sid) return null;
    if (p.studentId && p.studentId !== sid) return null;
    return sid;
  }
  function list(sid) {
    return (store[sid] || []).map((r) => Object.assign({}, r, { daysRemaining: r.examDate ? daysBetween(o.today || TODAY, r.examDate) : null }));
  }
  function result(sid, extra) {
    return Object.assign({ ok: true, examYear: 2027, today: o.today || TODAY, maxPrivateExams: max, privateExams: list(sid) }, extra || {});
  }
  return {
    store,
    revoke: (sid) => { delete valid[sid]; },
    seed: (sid, rows) => { store[sid] = rows.map((r) => Object.assign({ privateExamId: 'PE' + String(nextId++).padStart(4, '0'), courseName: '' }, r)); },
    handlers: {
      listStudentPrivateExams: (p, method) => {
        const sid = sidOf(p, method);
        if (!sid) return DENIED;
        return result(sid, { displayName: ALL.find((s) => s.studentId === sid).displayName });
      },
      saveStudentPrivateExam: (p, method) => {
        const sid = sidOf(p, method);
        if (!sid) return DENIED;
        store[sid] = store[sid] || [];
        const rows = store[sid];
        if (!p.schoolName) return { ok: false, error: '私立高校名を入力してください。', errorCode: 'REQUIRED_TEXT' };
        if (!p.examDate) return { ok: false, error: '受験日を入力してください。', errorCode: 'PRIVATE_EXAM_DATE_REQUIRED' };
        if (p.privateExamId) {
          const r = rows.find((x) => x.privateExamId === p.privateExamId);
          if (!r) return { ok: false, error: '指定された私立受験校の記録が見つかりません。', errorCode: 'PRIVATE_EXAM_NOT_FOUND' };
          Object.assign(r, { schoolName: p.schoolName, courseName: p.courseName || '', examDate: p.examDate });
          return result(sid, { savedPrivateExamId: r.privateExamId });
        }
        if (rows.length >= max) return { ok: false, error: '私立受験校は' + max + '校までです。', errorCode: 'TOO_MANY_PRIVATE_EXAMS' };
        const id = 'PE' + String(nextId++).padStart(4, '0');
        rows.push({ privateExamId: id, schoolName: p.schoolName, courseName: p.courseName || '', examDate: p.examDate });
        return result(sid, { savedPrivateExamId: id });
      },
      deleteStudentPrivateExam: (p, method) => {
        const sid = sidOf(p, method);
        if (!sid) return DENIED;
        const rows = store[sid] || [];
        const idx = rows.findIndex((x) => x.privateExamId === p.privateExamId);
        if (idx === -1) return { ok: false, error: '指定された私立受験校の記録が見つかりません。', errorCode: 'PRIVATE_EXAM_NOT_FOUND' };
        rows.splice(idx, 1);
        return result(sid);
      }
    }
  };
}

function peHandlers(backend, overrides) {
  return defaultHandlers(Object.assign({
    searchScoreEntryStudents: (p) => ({ ok: true, students: ALL.filter((s) => s.displayName === p.keyword) }),
    listAvailableTests: () => ({ ok: true, tests: [{ testId: 'T1', testName: '合成テスト' }] })
  }, backend.handlers, overrides || {}));
}

const el = (sb, id) => sb.document.getElementById(id);
const cards = (sb) => el(sb, 'privateExamList').children;
// 1校分のカードの子要素: [title, label, school, label, course, label, date, countdown, message, saveBtn, deleteBtn]
const card = (sb, i) => {
  const c = cards(sb)[i].children;
  return { title: c[0], school: c[2], course: c[4], date: c[6], countdown: c[7], message: c[8], saveBtn: c[9], deleteBtn: c[10] };
};
const calls = (sb, action) => sb.fetchState.calls.filter((c) => c.action === action);
const active = (sb, step) => sb.document.getElementById('step-' + step).classList.contains('active');

// Open the per-student link in the same tab (hash change). Same flow as opening the link initially.
async function openPrivateExams(sb, student) {
  sb.location.hash = '#pe=' + TOKENS[student.studentId];
  sb.fire('hashchange');
  await tick(8);
}

async function runPrivateExamTests() {
  // 0-3 Entry point (name search -> student selection)
  {
    const be = makeBackend();
    // CAREER-PRIVATE-EXAMS-2 (2026-11-30, spec change): a registered classroom browser now opens the chosen 中3's list with
    // the entry action (studentId; no B3 token). The former "guidance only" checks PE-1b/1c/1d were moved to this spec.
    const sb = loadSandbox(peHandlers(be, {
      getStudentPrivateExamsEntry: (p) => ({ ok: true, studentId: p.studentId, displayName: G3.displayName, examYear: 2027, today: '2026-11-28', maxPrivateExams: 10, privateExams: [], entryState: 'open', editGranted: false })
    }));
    check_(el(sb, 'showPrivateExamsBtn').hidden === true, 'PE-0 初期表示では導線を出さない');
    await selectFirstSearchResult_(sb, G3.displayName);
    check_(el(sb, 'showPrivateExamsBtn').hidden === false, 'PE-1 中3を選ぶと「私立受験校・受験日を入力する」を表示');
    sb.context.ScoreAppUi.showPrivateExams();
    await tick(8);
    const entryCalls = calls(sb, 'getStudentPrivateExamsEntry');
    check_(active(sb, 'private-exams') && entryCalls.length === 1 && entryCalls[0].payload.studentId === G3.studentId && !('accessToken' in entryCalls[0].payload),
      'PE-1b 教室端末で氏名選択から開くと、選んだ生徒の一覧を入口用actionで取得（B3トークンは送らない）');
    check_(calls(sb, 'listStudentPrivateExams').length === 0 && cards(sb).length === 1 && el(sb, 'addPrivateExamBtn').hidden === false && el(sb, 'privateExamsBackBtn').textContent === 'メニューに戻る',
      'PE-1c B3のactionは使わず、空の一覧に入力欄1つと「メニューに戻る」');
    sb.context.ScoreAppUi.backToTestsFromPrivateExams();
    check_(active(sb, 'tests') && el(sb, 'showPrivateExamsBtn').hidden === false && cards(sb).length === 0, 'PE-1d 「メニューに戻る」で同じ生徒のメニューへ（入力欄は残さない）');
    sb.context.ScoreAppUi.backToSearch();
    await selectFirstSearchResult_(sb, G1.displayName);
    check_(el(sb, 'showPrivateExamsBtn').hidden === true, 'PE-2 中1では表示しない');
    sb.context.ScoreAppUi.backToSearch();
    await selectFirstSearchResult_(sb, G2.displayName);
    check_(el(sb, 'showPrivateExamsBtn').hidden === true, 'PE-3 中2では表示しない');
    sb.context.ScoreAppUi.showPrivateExams();
    await tick();
    check_(calls(sb, 'listStudentPrivateExams').length === 0 && active(sb, 'tests'), 'PE-3b 中2が関数を直接呼んでも画面遷移・通信しない');
  }

  // L. Opening via per-student link (on initial load)
  {
    const be = makeBackend();
    const sb = loadSandbox(peHandlers(be), { hash: '#pe=' + TOKENS.S0001 });
    await tick(8);
    const get = calls(sb, 'listStudentPrivateExams');
    check_(get.length === 1 && get[0].method === 'POST' && JSON.stringify(Object.keys(get[0].payload).sort()) === JSON.stringify(['accessToken', 'action']) && get[0].payload.accessToken === TOKENS.S0001,
      'PE-4 リンクで開くと一覧をPOST（本文はaction・accessTokenだけ。studentId・exam_yearは送らない）');
    check_(get[0].url.indexOf('pe1_') === -1 && sb.fetchState.calls.every((c) => c.method === 'POST' || String(c.url).indexOf('pe1_') === -1), 'PE-L1 トークンをURL queryに載せない（GET通信にトークンが一度も出ない）');
    check_(sb.location.hash === '' && sb.historyLog.length === 1 && sb.historyLog[0] === '/student-score-app/index.html', 'PE-L2 開いた直後にURLからfragment（#pe=…）を除去（history.replaceState）');
    check_(active(sb, 'private-exams') && el(sb, 'privateExamsStudentLabel').textContent === '合成中3一 さん', 'PE-4b step-private-examsへ遷移・serverの表示名を表示');
    check_(cards(sb).length === 1 && card(sb, 0).title.textContent === '私立受験校 1（未保存）' && card(sb, 0).school.value === '', 'PE-5 0件なら空の「私立受験校 1」を1つ表示');
    check_(el(sb, 'addPrivateExamBtn').hidden === false && el(sb, 'reloadPrivateExamsBtn').hidden === false, 'PE-5b 0件でも「受験校を追加」「再取得」を表示');
    check_(/学校HP・募集要項を確認して/.test(fs.readFileSync(path.join(PUBLIC_DIR, 'index.html'), 'utf8')), 'PE-5c 学校HP・募集要項を確認する案内文がある');
  }
  {
    const be = makeBackend();
    const sb = loadSandbox(peHandlers(be), { hash: '#pe=not-a-valid-token' });
    await tick(8);
    check_(calls(sb, 'listStudentPrivateExams').length === 0 && sb.location.hash === '' && active(sb, 'private-exams') && /この専用リンクは使えません/.test(el(sb, 'privateExamsMessage').textContent),
      'PE-L3 形式不正のリンク: 通信せず・URLから除去・「使えません」を表示');
    check_(cards(sb).length === 0 && el(sb, 'addPrivateExamBtn').hidden === true, 'PE-L3b 形式不正のリンクでは入力欄を出さない');
  }
  {
    const be = makeBackend();
    be.revoke('S0001');
    const sb = loadSandbox(peHandlers(be), { hash: '#pe=' + TOKENS.S0001 });
    await tick(8);
    check_(calls(sb, 'listStudentPrivateExams').length === 1 && /この専用リンクは使えません/.test(el(sb, 'privateExamsMessage').textContent) && cards(sb).length === 0 && el(sb, 'addPrivateExamBtn').hidden === true && el(sb, 'reloadPrivateExamsBtn').hidden === true,
      'PE-L4 失効・再発行前のリンク（serverが拒否）: 入力欄・追加・再取得を出さない');
    sb.context.ScoreAppUi.reloadPrivateExams();
    sb.context.ScoreAppUi.addPrivateExamRow();
    await tick(8);
    check_(calls(sb, 'listStudentPrivateExams').length === 1 && cards(sb).length === 0, 'PE-L4b 拒否後はトークンを破棄（再取得・追加しても通信しない）');
  }

  // 6-7 Existing one / several rows
  {
    const be = makeBackend();
    be.seed('S0001', [{ schoolName: '合成私立A高校', courseName: '特進', examDate: '2027-02-10' }]);
    const sb = loadSandbox(peHandlers(be));
    await openPrivateExams(sb, G3);
    const c0 = card(sb, 0);
    check_(cards(sb).length === 1 && c0.school.value === '合成私立A高校' && c0.course.value === '特進' && c0.date.value === '2027-02-10', 'PE-6 既存1件を学校名・コース・受験日つきで表示');
    check_(c0.title.textContent === '私立受験校 1' && c0.saveBtn.textContent === 'この内容で更新する', 'PE-6b 既存行は「更新」ボタン');
    be.seed('S0002', [{ schoolName: '合成私立B', examDate: '2027-02-10' }, { schoolName: '合成私立C', examDate: '2027-02-12' }, { schoolName: '合成私立D', examDate: '2027-01-22' }]);
    sb.context.ScoreAppUi.backToTestsFromPrivateExams();
    await openPrivateExams(sb, G3B);
    check_(cards(sb).length === 3 && card(sb, 2).school.value === '合成私立D' && el(sb, 'privateExamsStudentLabel').textContent === '合成中3二 さん', 'PE-7 既存複数件をserverの順で表示');
  }

  // 8-11 New entry, save, reload, edit
  {
    const be = makeBackend();
    const sb = loadSandbox(peHandlers(be));
    await openPrivateExams(sb, G3);
    let c0 = card(sb, 0);
    c0.school.value = ' 合成私立A高校 ';
    c0.course.value = '特進';
    c0.date.value = '2027-02-10';
    c0.date.oninput();
    check_(c0.countdown.textContent === '受験まであと83日', 'PE-8 保存前でも受験日を入れると「受験まであと○日」（serverの今日基準）');
    c0.saveBtn.click();
    check_(c0.saveBtn.disabled === true || card(sb, 0).saveBtn.disabled === true, 'PE-9a 保存中はボタンを無効化（二度押し防止）');
    await tick(8);
    const post = calls(sb, 'saveStudentPrivateExam');
    check_(post.length === 1 && JSON.stringify(Object.keys(post[0].payload).sort()) === JSON.stringify(['accessToken', 'action', 'courseName', 'examDate', 'schoolName']),
      'PE-9 新規保存のPOSTは学校名・コース・受験日・accessTokenだけ（studentId・privateExamId・exam_yearなし）');
    check_(post[0].payload.schoolName === '合成私立A高校', 'PE-9b 学校名の前後空白を除いて送る');
    c0 = card(sb, 0);
    check_(c0.title.textContent === '私立受験校 1' && c0.saveBtn.textContent === 'この内容で更新する' && /保存しました/.test(el(sb, 'privateExamsMessage').textContent), 'PE-9c 保存後は保存済み行として表示');
    check_(c0.countdown.textContent === '受験まであと' + be.store.S0001.map((r) => daysBetween(TODAY, r.examDate))[0] + '日', 'PE-9d 表示の残り日数はserverのdaysRemainingと一致');
    sb.context.ScoreAppUi.reloadPrivateExams();
    await tick(8);
    check_(calls(sb, 'listStudentPrivateExams').length === 2 && cards(sb).length === 1 && card(sb, 0).school.value === '合成私立A高校', 'PE-10 再取得で同じ内容');
    sb.context.ScoreAppUi.backToTestsFromPrivateExams();
    await openPrivateExams(sb, G3);
    check_(card(sb, 0).date.value === '2027-02-10', 'PE-10b リンクを開き直しても同じ内容');
    c0 = card(sb, 0);
    c0.course.value = '進学';
    c0.saveBtn.click();
    await tick(8);
    const upd = calls(sb, 'saveStudentPrivateExam')[1];
    check_(upd.payload.privateExamId === be.store.S0001[0].privateExamId && be.store.S0001.length === 1 && be.store.S0001[0].courseName === '進学', 'PE-11 編集は既存privateExamIdで更新（重複作成しない）');
  }

  // 12 Delete (with confirm), 13 limit
  {
    const be = makeBackend({ max: 3 });
    be.seed('S0001', [{ schoolName: '合成私立A', examDate: '2027-02-10' }, { schoolName: '合成私立B', examDate: '2027-02-11' }]);
    const sb = loadSandbox(peHandlers(be));
    await openPrivateExams(sb, G3);
    let confirmText = null;
    sb.context.confirm = (t) => { confirmText = t; return false; };
    card(sb, 0).deleteBtn.click();
    await tick(8);
    check_(confirmText === 'この受験校の登録を削除しますか？' && calls(sb, 'deleteStudentPrivateExam').length === 0 && be.store.S0001.length === 2, 'PE-12a 削除は確認を出し、キャンセルなら送信しない');
    sb.context.confirm = () => true;
    card(sb, 1).school.value = '合成私立B（入力途中）';
    card(sb, 0).deleteBtn.click();
    await tick(8);
    const del = calls(sb, 'deleteStudentPrivateExam');
    check_(del.length === 1 && Object.keys(del[0].payload).sort().join(',') === 'accessToken,action,privateExamId', 'PE-12b 削除は1件のIDとaccessTokenだけを送る（一覧全体・studentIdは送らない）');
    check_(be.store.S0001.length === 1 && be.store.S0001[0].schoolName === '合成私立B' && cards(sb).length === 1, 'PE-12c 対象だけ削除し、他の受験校は変更しない');
    check_(card(sb, 0).school.value === '合成私立B（入力途中）', 'PE-12d 他の行の入力途中の値は残す');
    sb.context.ScoreAppUi.addPrivateExamRow();
    sb.context.ScoreAppUi.addPrivateExamRow();
    check_(cards(sb).length === 3 && el(sb, 'addPrivateExamBtn').hidden === true, 'PE-13 上限（serverのmaxPrivateExams）に達したら「受験校を追加」を隠す');
    sb.context.ScoreAppUi.addPrivateExamRow();
    check_(cards(sb).length === 3, 'PE-13b 上限を超えて追加できない');
    card(sb, 2).deleteBtn.click();
    check_(cards(sb).length === 2 && calls(sb, 'deleteStudentPrivateExam').length === 1 && el(sb, 'addPrivateExamBtn').hidden === false, 'PE-13c 未保存の行の取り消しは通信なしで画面から消すだけ');
  }

  // 14-16 countdown (exam day, after the exam)
  {
    const be = makeBackend({ today: '2027-02-10' });
    be.seed('S0001', [{ schoolName: '合成私立A', examDate: '2027-02-10' }, { schoolName: '合成私立B', examDate: '2027-02-08' }, { schoolName: '合成私立C', examDate: '2027-02-11' }]);
    const sb = loadSandbox(peHandlers(be));
    await openPrivateExams(sb, G3);
    check_(card(sb, 2).countdown.textContent === '受験まであと1日', 'PE-14 受験前日は「受験まであと1日」');
    check_(card(sb, 0).countdown.textContent === '本日が受験日です', 'PE-15 受験当日は「本日が受験日です」');
    check_(card(sb, 1).countdown.textContent === '受験日を過ぎています', 'PE-16 受験後は「受験日を過ぎています」');
  }

  // 17 validation
  {
    const be = makeBackend();
    const sb = loadSandbox(peHandlers(be));
    await openPrivateExams(sb, G3);
    card(sb, 0).date.value = '2027-02-10';
    card(sb, 0).saveBtn.click();
    await tick(4);
    check_(calls(sb, 'saveStudentPrivateExam').length === 0 && card(sb, 0).message.textContent === '学校名を入力してください。', 'PE-17a 学校名空欄は送信しない');
    card(sb, 0).school.value = '合成私立A';
    card(sb, 0).date.value = '';
    card(sb, 0).saveBtn.click();
    await tick(4);
    check_(calls(sb, 'saveStudentPrivateExam').length === 0 && card(sb, 0).message.textContent === '受験日を入力してください。' && card(sb, 0).school.value === '合成私立A', 'PE-17b 受験日空欄は送信しない（入力値は残す）');
    sb.fetchState.handlers.saveStudentPrivateExam = () => ({ ok: false, error: '受験日が対象の入試年度（2026-04-01〜2027-03-31）から外れています。', errorCode: 'PRIVATE_EXAM_DATE_OUT_OF_RANGE' });
    card(sb, 0).date.value = '2030-02-10';
    card(sb, 0).saveBtn.click();
    await tick(8);
    check_(/入試年度/.test(card(sb, 0).message.textContent) && card(sb, 0).saveBtn.disabled === false && card(sb, 0).date.value === '2030-02-10', 'PE-17c serverの拒否理由を行に表示し、再入力できる');
  }

  // 18-19 ambiguous POST, no automatic retry
  {
    const be = makeBackend();
    const sb = loadSandbox(peHandlers(be, { saveStudentPrivateExam: (p, m) => { be.handlers.saveStudentPrivateExam(p, m); return { __networkError: true, message: 'Failed to fetch' }; } }));
    await openPrivateExams(sb, G3);
    card(sb, 0).school.value = '合成私立A';
    card(sb, 0).date.value = '2027-02-10';
    card(sb, 0).saveBtn.click();
    await tick(12);
    check_(calls(sb, 'saveStudentPrivateExam').length === 1, 'PE-19 通信結果不明でもPOSTを自動再送しない（1回だけ）');
    check_(/保存結果を確認できませんでした。登録内容をもう一度確認してください。/.test(el(sb, 'privateExamsMessage').textContent), 'PE-18 通信結果不明の案内を表示');
    check_(calls(sb, 'listStudentPrivateExams').length === 2 && cards(sb).length === 1 && card(sb, 0).title.textContent === '私立受験校 1' && card(sb, 0).school.value === '合成私立A', 'PE-18b 一覧を読み直し、serverに保存済みならそれを表示');
    check_(!/保存しました/.test(el(sb, 'privateExamsMessage').textContent), 'PE-18c 結果不明を保存成功として表示しない');
  }
  {
    const be = makeBackend();
    be.seed('S0001', [{ schoolName: '合成私立A', examDate: '2027-02-10' }]);
    const sb = loadSandbox(peHandlers(be, { deleteStudentPrivateExam: () => ({ __networkError: true, message: 'Failed to fetch' }) }));
    await openPrivateExams(sb, G3);
    sb.context.confirm = () => true;
    card(sb, 0).deleteBtn.click();
    await tick(12);
    check_(calls(sb, 'deleteStudentPrivateExam').length === 1 && calls(sb, 'listStudentPrivateExams').length === 2, 'PE-19b 削除の通信結果不明も自動再送せず一覧を読み直す');
  }

  // 20-21 stale responses, student switch, back, reset
  {
    const be = makeBackend();
    be.seed('S0001', [{ schoolName: '前の生徒の私立', courseName: '特進', examDate: '2027-02-10' }]);
    const sb = loadSandbox(peHandlers(be));
    await openPrivateExams(sb, G3);
    check_(card(sb, 0).school.value === '前の生徒の私立', 'PE-21a（前提）前の生徒の登録を表示中');
    let release;
    const gate = new Promise((r) => { release = r; });
    const realFetch = sb.context.fetch;
    sb.context.fetch = (url, opts) => gate.then(() => realFetch(url, opts));
    sb.context.ScoreAppUi.reloadPrivateExams();
    await tick(2);
    sb.context.ScoreAppUi.backToTestsFromPrivateExams();
    // SCORE-OPEN-NAME-SELECT (2026-11-28): a page opened from a link ends on its own screen (step-home「終了しました」) and never
    // falls back to the name search of the normal URL (spec change; previously it went back to the first screen).
    check_(active(sb, 'home') && !active(sb, 'search') && /終了しました/.test(el(sb, 'homeMessage').textContent) && cards(sb).length === 0 && el(sb, 'privateExamsMessage').textContent === '' && el(sb, 'showPrivateExamsBtn').hidden === true,
      'PE-21 リンクで開いた画面の「戻る」は終了画面（名前検索へは切り替えない）・前生徒の学校・日付・IDを画面から消す');
    sb.context.ScoreAppUi.reloadPrivateExams();
    await tick(4);
    check_(sb.fetchState.calls.filter((c) => c.action === 'listStudentPrivateExams').length === 1, 'PE-21c 「戻る」でトークンを破棄（その後の再取得は通信しない）');
    sb.context.fetch = realFetch;
    await openPrivateExams(sb, G3B);
    release();
    await tick(12);
    check_(cards(sb).length === 1 && card(sb, 0).school.value === '' && el(sb, 'privateExamsStudentLabel').textContent === '合成中3二 さん', 'PE-20 遅れて届いた前生徒の一覧結果を新しい生徒の画面へ反映しない');
    sb.context.ScoreAppUi.resetAll();
    // SCORE-OPEN-NAME-SELECT (2026-11-28): a page opened from a link ends on its own screen (step-home「終了しました」) and never
    // falls back to the name search of the normal URL (spec change; previously it went back to the first screen).
    check_(cards(sb).length === 0 && el(sb, 'showPrivateExamsBtn').hidden === true && active(sb, 'home') && !active(sb, 'search'), 'PE-21b resetAllでも私立受験校の表示を消す（リンクのページは終了画面のまま）');
    const listCallsBefore = calls(sb, 'listStudentPrivateExams').length;
    sb.context.ScoreAppUi.reloadPrivateExams();
    await tick(4);
    check_(calls(sb, 'listStudentPrivateExams').length === listCallsBefore && el(sb, 'privateExamsStudentLabel').textContent === '', 'PE-21d resetAll後はトークンなし（再取得しても通信しない・氏名ラベルも消す）');
  }

  // 20b student switched while saving
  {
    const be = makeBackend();
    const sb = loadSandbox(peHandlers(be));
    await openPrivateExams(sb, G3);
    let release;
    const gate = new Promise((r) => { release = r; });
    const realFetch = sb.context.fetch;
    card(sb, 0).school.value = '合成私立A';
    card(sb, 0).date.value = '2027-02-10';
    sb.context.fetch = (url, opts) => gate.then(() => realFetch(url, opts));
    card(sb, 0).saveBtn.click();
    await tick(2);
    sb.context.fetch = realFetch;
    sb.context.ScoreAppUi.backToTestsFromPrivateExams();
    await openPrivateExams(sb, G3B);
    release();
    await tick(12);
    check_(cards(sb).length === 1 && card(sb, 0).school.value === '' && !/保存しました/.test(el(sb, 'privateExamsMessage').textContent), 'PE-20b 保存中に生徒を切り替えたら、前生徒の保存応答を反映しない');
  }

  // L. Token disposal on name selection, pagehide
  {
    const be = makeBackend();
    be.seed('S0001', [{ schoolName: '合成私立A', examDate: '2027-02-10' }]);
    const sb = loadSandbox(peHandlers(be));
    await openPrivateExams(sb, G3);
    sb.context.ScoreAppUi.resetAll();
    // CLASSROOM-KEY (2026-11-29, spec change): a tab that opened a link uses only that link. Even on the classroom page of a
    // registered browser it does not fall back to the name search (nor sends one), and the link's right does not remain.
    const searchBefore = calls(sb, 'searchScoreEntryStudents').length;
    const refusedSearch = await sb.context.ScoreApi.read('searchScoreEntryStudents', { keyword: '合成' });
    sb.context.ScoreAppUi.showPrivateExams();
    await tick(8);
    check_(calls(sb, 'listStudentPrivateExams').length === 1 && cards(sb).length === 0 && active(sb, 'home') && !active(sb, 'search') &&
      refusedSearch.ok === false && refusedSearch.errorCode === 'LINK_REQUIRED' && calls(sb, 'searchScoreEntryStudents').length === searchBefore,
      'PE-L5 リンクで使った後は、このタブで氏名検索に切り替わらず（教室の登録も使わない）、前のリンクの権限も残らない');
  }
  {
    const be = makeBackend();
    be.seed('S0001', [{ schoolName: '合成私立A', examDate: '2027-02-10' }]);
    const sb = loadSandbox(peHandlers(be));
    await openPrivateExams(sb, G3);
    sb.fire('pagehide');
    // SCORE-OPEN-NAME-SELECT (2026-11-28): a page opened from a link ends on its own screen (step-home「終了しました」) and never
    // falls back to the name search of the normal URL (spec change; previously it went back to the first screen).
    check_(cards(sb).length === 0 && active(sb, 'home') && !active(sb, 'search') && el(sb, 'privateExamsStudentLabel').textContent === '', 'PE-L6 pagehideで画面の私立受験校情報を消す（終了画面・名前検索へは切り替えない）');
    sb.context.ScoreAppUi.reloadPrivateExams();
    await tick(4);
    check_(calls(sb, 'listStudentPrivateExams').length === 1, 'PE-L6b pagehideでトークンを破棄（復帰後に再取得しても通信しない）');
  }
  {
    const be = makeBackend();
    const sb = loadSandbox(peHandlers(be, { saveStudentPrivateExam: () => ({ __networkError: true, message: 'Failed to fetch' }) }), { hash: '#pe=' + TOKENS.S0001 });
    await tick(8);
    card(sb, 0).school.value = '合成私立A';
    card(sb, 0).date.value = '2027-02-10';
    card(sb, 0).saveBtn.click();
    await tick(12);
    sb.fire('pagehide');
    const tok = TOKENS.S0001;
    const leaked = sb.storageLog.concat(sb.consoleLog).filter((m) => m.indexOf(tok) !== -1 || m.indexOf(tok.slice(4, 20)) !== -1);
    // CLASSROOM-KEY (2026-11-29): the only item written is the per-tab flag "this tab opened a link" (sessionStorage, value 1,
    // no credential), so a reload does not silently return to the classroom screen.
    check_(leaked.length === 0 && sb.storageLog.filter((m) => /setItem|cookie\.set/.test(m)).every((m) => m === 'sessionStorage.setItem:scoreApp.linkTab.v1=1'),
      'PE-L7 トークンをlocalStorage・sessionStorage・Cookie・consoleへ出さない（診断ログ発生時も。書くのはタブの「リンクを開いた」印だけ）');
    check_(sb.consoleLog.length > 0, 'PE-L7b（前提）通信エラー時の診断ログは出ている（その中にもトークンなし）');
    const code = fs.readFileSync(path.join(PUBLIC_DIR, 'app.js'), 'utf8').replace(/\/\/.*$/gm, '');
    const ssKeys = Array.from(new Set((code.match(/sessionStorage\.\w+\(([A-Z_]+)/g) || []).map((m) => m.replace(/.*\(/, ''))));
    check_(!/localStorage|document\.cookie/.test(code) && JSON.stringify(ssKeys) === JSON.stringify(['LINK_TAB_FLAG_']) && /var LINK_TAB_FLAG_ = 'scoreApp\.linkTab\.v1';/.test(code) &&
      /sessionStorage\.setItem\(LINK_TAB_FLAG_, '1'\)/.test(code),
      'PE-L8 app.jsはlocalStorage・Cookieを使わず、sessionStorageはタブの「リンクを開いた」印（値1）だけ（静的確認）');
    const apiCode = fs.readFileSync(path.join(PUBLIC_DIR, 'api.js'), 'utf8');
    check_(/var ctx = \{ requestId: generateRequestId_\(\), action: action, method: 'POST' \};/.test(apiCode), 'PE-L9 api.jsのPOST診断ログはaction名だけ（本文＝トークンを含めない）');
  }

  // 22-23 Existing features unchanged
  {
    const be = makeBackend();
    const sb = loadSandbox(peHandlers(be, {
      getGradeHistory: () => ({ ok: true, record: null })
    }));
    await selectFirstSearchResult_(sb, G3.displayName);
    sb.context.ScoreAppUi.showPrivateExams();
    await tick(4);
    sb.context.ScoreAppUi.backToTestsFromPrivateExams();
    check_(active(sb, 'tests') && el(sb, 'testList').children.length === 1 && el(sb, 'showPrivateExamsBtn').hidden === false, 'PE-22a 氏名選択からの案内画面の「戻る」でテスト一覧へ（導線は中3のまま表示）');
    sb.context.ScoreAppUi.showGradeInput();
    check_(active(sb, 'grade-select') && el(sb, 'showGradeInputBtn').hidden === false, 'PE-22 内申点（9教科評定）の導線は無変更');
    sb.context.ScoreAppUi.backToTestsFromGrade();
    el(sb, 'testList').children[0].click();
    await tick();
    check_(active(sb, 'score'), 'PE-23 点数入力（テスト選択→点数入力）は無変更');
    check_(calls(sb, 'saveStudentPrivateExam').length === 0 && calls(sb, 'deleteStudentPrivateExam').length === 0 && calls(sb, 'listStudentPrivateExams').length === 0, 'PE-23b 私立受験校の画面を開くだけでは保存・削除を送らない');
  }
}

function check_(cond, message) { assert(cond, message); }

runPrivateExamTests().then(function () {
  console.log('\n=== private_exam_ui_test.js: PASS=' + pass + ' FAIL=' + fail + ' ===');
  if (fail > 0) {
    console.log('Failures:\n - ' + failures.join('\n - '));
    process.exitCode = 1;
  }
}).catch(function (e) {
  console.error('RUNNER ERROR: ' + (e && e.stack || e));
  process.exitCode = 1;
});
