// CLASSROOM-KEY (2026-11-29): registration of a classroom browser (classroom/ page only) with the shared 10-character key.
//
// - A teacher types the key once per browser. It is sent ONCE in the POST body of registerClassroom and then dropped: it
//   is never stored, never kept in memory after the call, and never sent again.
// - The server answers with a device id and a device secret. The secret is imported as a NON-EXTRACTABLE WebCrypto HMAC
//   key and only that key object (plus the id and a clock offset) is kept in IndexedDB. The raw secret is not stored.
//   Why: the Pages origin (https://<owner>.github.io) is shared by every Pages site of the same owner, and path does not
//   separate browser storage. A plain token in localStorage could be read and copied by any of them. A non-extractable
//   key can't be read out or copied to another browser; a script on the same origin could only use it inside this browser.
// - Every classroom request is signed (SIGNED-BODY, 2026-11-30):
//     sig = HMAC(secret, 'cs2|' + id + '|' + ts + '|' + nonce + '|' + action + '|' + SHA-256(signed))
//   where signed is the exact JSON string of the request (action, target student / record, values); see ClassroomAccess.gs. The server recomputes it. A reissued / revoked key makes the next request fail (CLASSROOM_DENIED),
//   and the registration here is then forgotten.
// - Only the classroom page (window.SCORE_APP_PAGE === 'classroom') initializes this module. The root page (student links)
//   never reads the stored registration.
// - Nothing about the key, the secret or signatures is written to the console, URLs, cookies or localStorage.
window.ClassroomAuth = (function () {
  var DB_NAME = 'scoreAppClassroom';
  var STORE = 'kv';
  var RECORD_KEY = 'device-v1';
  var ID_PATTERN = /^cd1_[0-9a-f]{32}$/;
  var SECRET_PATTERN = /^[0-9a-f]{64}$/;
  var ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  var DENIED_CODE = 'CLASSROOM_DENIED';
  var CLOCK_CODE = 'CLASSROOM_CLOCK';

  var status_ = 'unknown'; // 'unknown' | 'registered' | 'unregistered' | 'unsupported' | 'disabled'
  var device_ = null; // { id, key (CryptoKey), offset }
  var waiters_ = [];
  var started_ = false;
  var deniedHandler_ = null;

  function settle_(status) {
    status_ = status;
    var list = waiters_;
    waiters_ = [];
    list.forEach(function (cb) { try { cb(status_); } catch (e) { /* never break the caller */ } });
  }

  function cryptoApi_() {
    var c = (typeof window !== 'undefined' && window.crypto) || null;
    return c && c.subtle && typeof c.getRandomValues === 'function' ? c : null;
  }

  function supported_() {
    return !!(typeof window !== 'undefined' && window.indexedDB && cryptoApi_() && typeof TextEncoder !== 'undefined');
  }

  function idbOpen_() {
    return new Promise(function (resolve, reject) {
      var req;
      try { req = window.indexedDB.open(DB_NAME, 1); } catch (e) { reject(e); return; }
      req.onupgradeneeded = function () {
        var db = req.result;
        if (!db.objectStoreNames || !db.objectStoreNames.contains || !db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE);
      };
      req.onsuccess = function () { resolve(req.result); };
      req.onerror = function () { reject(req.error || new Error('indexedDB open failed')); };
    });
  }

  function idbRun_(mode, fn) {
    return idbOpen_().then(function (db) {
      return new Promise(function (resolve, reject) {
        var tx = db.transaction(STORE, mode);
        var result;
        var req = fn(tx.objectStore(STORE));
        if (req) req.onsuccess = function () { result = req.result; };
        tx.oncomplete = function () { try { db.close(); } catch (e) { /* ignore */ } resolve(result); };
        tx.onerror = function () { reject(tx.error || new Error('indexedDB failed')); };
        tx.onabort = function () { reject(tx.error || new Error('indexedDB aborted')); };
      });
    });
  }

  function isUsableRecord_(rec) {
    return !!rec && typeof rec === 'object' && ID_PATTERN.test(String(rec.id)) && !!rec.key && typeof rec.key === 'object' &&
      rec.key.type === 'secret' && rec.key.extractable === false;
  }

  // Called once by the classroom page. Other pages never call it (status stays 'disabled' for them).
  function init() {
    if (started_) return;
    started_ = true;
    if (!supported_()) { settle_('unsupported'); return; }
    idbRun_('readonly', function (store) { return store.get(RECORD_KEY); }).then(function (rec) {
      if (isUsableRecord_(rec)) {
        device_ = { id: rec.id, key: rec.key, offset: Number(rec.offset) || 0 };
        settle_('registered');
      } else {
        device_ = null;
        settle_('unregistered');
      }
    }, function () {
      device_ = null;
      settle_('unregistered');
    });
  }

  function whenReady(cb) {
    if (status_ !== 'unknown') { cb(status_); return; }
    waiters_.push(cb);
  }

  function getStatus() { return status_; }
  function isRegistered() { return status_ === 'registered' && !!device_; }

  // Same rule as the server (ClassroomAccess.gs normalizeClassroomKeyInput_): lower case, full-width, spaces and hyphens
  // are accepted; anything else is '' (checked locally so a typo is not sent and does not count as a failure).
  function normalizeKey(raw) {
    if (typeof raw !== 'string' || raw.length > 64) return '';
    var s = raw;
    try { s = s.normalize('NFKC'); } catch (e) { /* keep */ }
    s = s.replace(/[\s\-‐‑‒–—―ー_]/g, '').toUpperCase();
    if (s.length !== 10) return '';
    for (var i = 0; i < s.length; i++) if (ALPHABET.indexOf(s.charAt(i)) === -1) return '';
    return s;
  }

  function toHex_(buffer) {
    var bytes = new Uint8Array(buffer);
    var out = '';
    for (var i = 0; i < bytes.length; i++) out += ('0' + bytes[i].toString(16)).slice(-2);
    return out;
  }

  // rawKey: what the teacher typed. Resolves { ok, error, errorCode } (never rejects). The key is not kept anywhere.
  function register(rawKey) {
    if (status_ === 'disabled' || status_ === 'unknown') {
      return Promise.resolve({ ok: false, errorCode: 'CLASSROOM_NOT_READY', error: '準備中です。少し待ってからもう一度押してください。' });
    }
    if (status_ === 'unsupported') {
      return Promise.resolve({ ok: false, errorCode: 'CLASSROOM_UNSUPPORTED', error: 'このブラウザでは教室用の登録を保存できません。別のブラウザ（Chrome・Safari・Edgeの最新版）で開いてください。' });
    }
    var key = normalizeKey(rawKey);
    if (!key) {
      return Promise.resolve({ ok: false, errorCode: 'CLASSROOM_KEY_FORMAT', error: '教室用キーは10文字です（英大文字と数字。O・0・I・1は使いません）。もう一度入力してください。' });
    }
    return window.ScoreApi.post('registerClassroom', { classroomKey: key }).then(function (result) {
      key = null;
      if (!result || result.ok !== true || !result.device || !ID_PATTERN.test(String(result.device.id)) || !SECRET_PATTERN.test(String(result.device.secret))) {
        // A server that does not know registerClassroom yet (before / while switching over) answers 'unknown action'.
        if (result && result.ok === false && !result.errorCode && result.error === 'unknown action') {
          return { ok: false, errorCode: 'CLASSROOM_NOT_AVAILABLE', error: '教室用の登録はまだ使えません（システムの切り替え前です）。先生に確認してください。' };
        }
        return { ok: false, errorCode: (result && result.errorCode) || null, error: (result && result.error) || '登録できませんでした。もう一度お試しください。' };
      }
      var id = String(result.device.id);
      var secretBytes = new TextEncoder().encode(String(result.device.secret));
      result.device.secret = null;
      var offset = typeof result.serverTime === 'number' ? result.serverTime - Date.now() : 0;
      return cryptoApi_().subtle.importKey('raw', secretBytes, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']).then(function (cryptoKey) {
        secretBytes.fill(0);
        return idbRun_('readwrite', function (store) { return store.put({ id: id, key: cryptoKey, offset: offset, registeredAt: new Date().toISOString() }, RECORD_KEY); })
          .then(function () {
            device_ = { id: id, key: cryptoKey, offset: offset };
            status_ = 'registered';
            return { ok: true };
          });
      }).then(null, function () {
        return { ok: false, errorCode: 'CLASSROOM_STORE_FAILED', error: 'このブラウザに登録を保存できませんでした。プライベートブラウズを使っていないか確認して、もう一度お試しください。' };
      });
    });
  }

  // Resolves { id, ts, nonce, sig } for this action and this exact request body (string), or rejects when not registered.
  function sign(action, signedBody) {
    if (!isRegistered()) return Promise.reject(new Error('not registered'));
    if (typeof signedBody !== 'string' || !signedBody) return Promise.reject(new Error('no body'));
    var dev = device_;
    var c = cryptoApi_();
    var nonceBytes = new Uint8Array(16);
    c.getRandomValues(nonceBytes);
    var nonce = toHex_(nonceBytes.buffer);
    var ts = Date.now() + (dev.offset || 0);
    return c.subtle.digest('SHA-256', new TextEncoder().encode(signedBody)).then(function (hashBuffer) {
      var message = 'cs2|' + dev.id + '|' + ts + '|' + nonce + '|' + String(action) + '|' + toHex_(hashBuffer);
      return c.subtle.sign('HMAC', dev.key, new TextEncoder().encode(message));
    }).then(function (sigBuffer) {
      return { id: dev.id, ts: ts, nonce: nonce, sig: toHex_(sigBuffer) };
    });
  }

  // The server said our clock is off (CLASSROOM_CLOCK, with its own time). Keep the offset (best effort in IndexedDB).
  function setServerTime(serverTime) {
    if (!device_ || typeof serverTime !== 'number' || !isFinite(serverTime)) return;
    device_.offset = serverTime - Date.now();
    var dev = device_;
    idbRun_('readwrite', function (store) { return store.put({ id: dev.id, key: dev.key, offset: dev.offset, registeredAt: new Date().toISOString() }, RECORD_KEY); })
      .then(null, function () { /* the offset is only an aid; the next clock error sets it again */ });
  }

  function forget() {
    device_ = null;
    if (status_ === 'registered') status_ = 'unregistered';
    if (!supported_()) return Promise.resolve();
    return idbRun_('readwrite', function (store) { return store.delete(RECORD_KEY); }).then(null, function () { /* nothing stored */ });
  }

  function isDenied(result) { return !!(result && result.ok === false && result.errorCode === DENIED_CODE); }
  function isClockError(result) { return !!(result && result.ok === false && result.errorCode === CLOCK_CODE); }
  function onDenied(fn) { deniedHandler_ = fn; }
  function handleDenied() {
    forget();
    if (typeof deniedHandler_ === 'function') {
      try { deniedHandler_(); } catch (e) { /* never break the API caller */ }
    }
  }

  if (typeof window !== 'undefined' && window.SCORE_APP_PAGE !== 'classroom') status_ = 'disabled';

  return {
    init: init, whenReady: whenReady, getStatus: getStatus, isRegistered: isRegistered, normalizeKey: normalizeKey,
    register: register, sign: sign, setServerTime: setServerTime, forget: forget,
    isDenied: isDenied, isClockError: isClockError, onDenied: onDenied, handleDenied: handleDenied
  };
})();
