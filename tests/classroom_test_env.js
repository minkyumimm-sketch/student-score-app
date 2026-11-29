// CLASSROOM-KEY (2026-11-29): shared test helper (not a *_test.js file). Gives a node:vm sandbox what the real
// classroom-auth.js needs, without a browser:
//   - a small in-memory IndexedDB (open / transaction / objectStore get / put / delete; callbacks in microtasks),
//   - window.crypto with getRandomValues (node crypto) and a subtle.importKey / subtle.sign for HMAC-SHA256 computed with
//     node crypto (the key object is { type: 'secret', extractable: false } like a real non-extractable CryptoKey; its
//     raw bytes stay inside this helper),
//   - TextEncoder, sessionStorage (per sandbox = per tab),
//   - window.SCORE_APP_PAGE ('classroom' by default; 'link' = the root page).
// By default the browser is already registered (a synthetic device id + secret), as a classroom tablet after the teacher's
// one-time setup. Use { classroom: false } for an unregistered browser.
// Synthetic values only. Nothing here talks to a network.
'use strict';
const nodeCrypto = require('crypto');

const SYNTHETIC_DEVICE = { id: 'cd1_' + '5a'.repeat(16), secret: '3c'.repeat(32) };

function makeIndexedDb() {
  const dbs = new Map(); // name -> Map(storeName -> Map(key -> value))
  const log = [];
  const later = (fn) => Promise.resolve().then(fn);
  function open(name) {
    const req = { result: null, error: null, onsuccess: null, onerror: null, onupgradeneeded: null };
    later(() => {
      let fresh = false;
      if (!dbs.has(name)) { dbs.set(name, new Map()); fresh = true; }
      const stores = dbs.get(name);
      const db = {
        objectStoreNames: { contains: (s) => stores.has(s) },
        createObjectStore: (s) => { stores.set(s, new Map()); return {}; },
        close: () => {},
        transaction: (storeName, mode) => {
          const tx = { oncomplete: null, onerror: null, onabort: null, error: null };
          const store = stores.get(storeName);
          const mkReq = (fn) => {
            const r = { result: undefined, onsuccess: null, onerror: null };
            later(() => {
              try { r.result = fn(); if (r.onsuccess) r.onsuccess(); } catch (e) { tx.error = e; if (tx.onerror) tx.onerror(); return; }
              later(() => { if (tx.oncomplete) tx.oncomplete(); });
            });
            return r;
          };
          tx.objectStore = () => ({
            get: (k) => mkReq(() => { log.push('get:' + k); return store.has(k) ? store.get(k) : undefined; }),
            put: (v, k) => mkReq(() => { if (mode !== 'readwrite') throw new Error('readonly'); log.push('put:' + k); store.set(k, v); return k; }),
            delete: (k) => mkReq(() => { if (mode !== 'readwrite') throw new Error('readonly'); log.push('delete:' + k); store.delete(k); return undefined; })
          });
          return tx;
        }
      };
      req.result = db;
      if (fresh && req.onupgradeneeded) req.onupgradeneeded();
      if (req.onsuccess) req.onsuccess();
    });
    return req;
  }
  return { indexedDB: { open: open }, dbs: dbs, log: log };
}

function makeCrypto() {
  const subtle = {
    importKey: (format, bytes, alg, extractable, usages) => {
      if (format !== 'raw' || !alg || alg.name !== 'HMAC') return Promise.reject(new Error('unsupported'));
      const raw = Buffer.from(bytes);
      const key = { type: 'secret', extractable: !!extractable, algorithm: { name: 'HMAC', hash: { name: 'SHA-256' } }, usages: usages };
      Object.defineProperty(key, '__raw', { value: raw, enumerable: false });
      return Promise.resolve(key);
    },
    digest: (alg, data) => {
      const h = nodeCrypto.createHash('sha256').update(Buffer.from(data)).digest();
      return Promise.resolve(h.buffer.slice(h.byteOffset, h.byteOffset + h.byteLength));
    },
    sign: (alg, key, data) => {
      const mac = nodeCrypto.createHmac('sha256', key.__raw).update(Buffer.from(data)).digest();
      return Promise.resolve(mac.buffer.slice(mac.byteOffset, mac.byteOffset + mac.byteLength));
    }
  };
  return { subtle: subtle, getRandomValues: (arr) => { nodeCrypto.randomFillSync(arr); return arr; } };
}

function makeSessionStorage() {
  const s = {};
  return { getItem: (k) => (Object.prototype.hasOwnProperty.call(s, k) ? s[k] : null), setItem: (k, v) => { s[k] = String(v); }, removeItem: (k) => { delete s[k]; }, _store: s };
}

// opts: { page: 'classroom' | 'link', classroom: true | false, idb (reuse = same browser), sessionStorage (reuse = same tab) }
function install(sandbox, opts) {
  const o = opts || {};
  const idb = o.idb || makeIndexedDb(); // pass the same idb to simulate a browser restart
  sandbox.indexedDB = idb.indexedDB;
  sandbox.crypto = makeCrypto();
  sandbox.TextEncoder = TextEncoder;
  sandbox.Uint8Array = Uint8Array;
  if (!sandbox.sessionStorage) sandbox.sessionStorage = o.sessionStorage || makeSessionStorage();
  sandbox.SCORE_APP_PAGE = o.page || 'classroom';
  if (o.classroom !== false && !o.idb) {
    const key = { type: 'secret', extractable: false, algorithm: { name: 'HMAC', hash: { name: 'SHA-256' } }, usages: ['sign'] };
    Object.defineProperty(key, '__raw', { value: Buffer.from(SYNTHETIC_DEVICE.secret, 'utf8'), enumerable: false });
    idb.dbs.set('scoreAppClassroom', new Map([['kv', new Map([['device-v1', { id: SYNTHETIC_DEVICE.id, key: key, offset: 0 }]])]]));
  }
  return { idb: idb, device: SYNTHETIC_DEVICE };
}

// Checks a request (its classroomSession + signed body) sent by the app against the synthetic device (the server's rule,
// ClassroomAccess.gs SIGNED-BODY): the signature covers SHA-256 of payload.signed, and signed must parse to the same action.
function verifySession(payload, action, device) {
  const d = device || SYNTHETIC_DEVICE;
  const session = payload && payload.classroomSession;
  if (!session || session.id !== d.id || !/^[0-9a-f]{32}$/.test(String(session.nonce)) || typeof session.ts !== 'number' || typeof payload.signed !== 'string') return false;
  let inner = null; try { inner = JSON.parse(payload.signed); } catch (e) { return false; }
  if (!inner || inner.action !== action || 'classroomSession' in inner || 'signed' in inner) return false;
  const bodyHash = nodeCrypto.createHash('sha256').update(payload.signed, 'utf8').digest('hex');
  const expected = nodeCrypto.createHmac('sha256', Buffer.from(d.secret, 'utf8')).update('cs2|' + session.id + '|' + session.ts + '|' + session.nonce + '|' + action + '|' + bodyHash, 'utf8').digest('hex');
  return expected === session.sig;
}

// The script list of the pages (classroom-auth.js after device-auth.js).
function withClassroomAuth(files) {
  const out = files.slice();
  const i = out.indexOf('device-auth.js');
  if (out.indexOf('classroom-auth.js') === -1) out.splice(i === -1 ? 0 : i + 1, 0, 'classroom-auth.js');
  return out;
}

module.exports = { install, verifySession, withClassroomAuth, SYNTHETIC_DEVICE, makeIndexedDb, makeCrypto };
