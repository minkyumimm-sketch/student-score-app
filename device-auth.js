// SCORE-API-DEVICE-ACCESS-S1: classroom device key for the score app (the Score API accepts the roster/search, score,
// rank, grade-history and grade-average actions only from a device a teacher registered).
//
// - The key ('dv1_' + 64 hex) is typed in once by a teacher on the tablet, checked by the server (verifyDeviceAccess), and
//   only then kept in localStorage so the tablet stays registered. If storage is unavailable (private mode, blocked
//   storage), it is kept in memory for this page only.
// - It is sent only in POST bodies (never in a URL), never written to the console, and never shown on screen after
//   registration (the input is cleared).
// - It is separate from the per-student private exam link (#pe=...): that token stays in memory only and is never sent
//   with the device key, and the device key never authorizes private exam actions.
// - It identifies the device, not the student. If a tablet is lost or the key leaks, the teacher deletes or reissues the
//   device, and the next request on that tablet is refused; this module then forgets the key.
window.DeviceAuth = (function () {
  var STORAGE_KEY = 'scoreApp.deviceKey.v1';
  var KEY_PATTERN = /^dv1_[0-9a-f]{64}$/;
  var DENIED_CODE = 'DEVICE_ACCESS_DENIED';
  var memoryKey = null;
  var deniedHandler = null;

  function storage_() {
    try {
      return (typeof window !== 'undefined' && window.localStorage) ? window.localStorage : null;
    } catch (e) {
      return null;
    }
  }

  function getKey() {
    if (memoryKey) return memoryKey;
    var s = storage_();
    if (!s) return null;
    try {
      var v = s.getItem(STORAGE_KEY);
      if (typeof v === 'string' && KEY_PATTERN.test(v)) {
        memoryKey = v;
        return v;
      }
      if (v !== null && v !== undefined) s.removeItem(STORAGE_KEY); // malformed: drop it
    } catch (e) {
      // storage blocked: not registered
    }
    return null;
  }

  function isRegistered() {
    return !!getKey();
  }

  // Only call after the server accepted the key (verifyDeviceAccess ok:true).
  function setKey(key) {
    if (typeof key !== 'string' || !KEY_PATTERN.test(key)) return false;
    memoryKey = key;
    var s = storage_();
    if (s) {
      try { s.setItem(STORAGE_KEY, key); } catch (e) { /* memory only */ }
    }
    return true;
  }

  function clear() {
    memoryKey = null;
    var s = storage_();
    if (s) {
      try { s.removeItem(STORAGE_KEY); } catch (e) { /* nothing stored */ }
    }
  }

  // Teacher input: accepts spaces / line breaks from copy-paste; returns the normalized key or null.
  function normalizeInput(text) {
    var v = String(text || '').replace(/\s+/g, '');
    return KEY_PATTERN.test(v) ? v : null;
  }

  function isDenied(result) {
    return !!(result && result.ok === false && result.errorCode === DENIED_CODE);
  }

  // Called by ScoreApi when a device-protected request is refused. Forgets the key, then lets the app reset the screen.
  function handleDenied() {
    clear();
    if (typeof deniedHandler === 'function') {
      try { deniedHandler(); } catch (e) { /* never break the API caller */ }
    }
  }

  function onDenied(fn) {
    deniedHandler = fn;
  }

  return {
    getKey: getKey,
    isRegistered: isRegistered,
    setKey: setKey,
    clear: clear,
    normalizeInput: normalizeInput,
    isDenied: isDenied,
    handleDenied: handleDenied,
    onDenied: onDenied
  };
})();

// SCORE-HOME-ACCESS-S3: per-student home link (index.html#hs=<token>) for a student's own phone.
// - The teacher issues the link per student. It allows ONLY that student's own scores, ranks and grades (the server fixes
//   the student from the link; the roster search and other students are refused). It is NOT the classroom device key and
//   is never stored as one.
// - The token is read from the URL fragment (never sent to a server as part of a URL) and removed from the address bar
//   at once (app.js). It is kept only in memory here: nothing goes to localStorage, sessionStorage, cookies or the console.
//   A reload or leaving the page forgets it (opening the link again starts over).
// - It is sent only in POST bodies (homeToken), never together with a device key.
window.HomeAuth = (function () {
  var TOKEN_PATTERN = /^hs1_[0-9a-f]{64}$/;
  var DENIED_CODE = 'HOME_ACCESS_DENIED';
  var memoryToken = null;
  var deniedHandler = null;

  function isValidToken(token) {
    return typeof token === 'string' && TOKEN_PATTERN.test(token);
  }
  function setToken(token) {
    if (!isValidToken(token)) return false;
    memoryToken = token;
    return true;
  }
  function getToken() {
    return memoryToken;
  }
  function isActive() {
    return !!memoryToken;
  }
  function clear() {
    memoryToken = null;
  }
  function isDenied(result) {
    return !!(result && result.ok === false && result.errorCode === DENIED_CODE);
  }
  function handleDenied() {
    clear();
    if (typeof deniedHandler === 'function') {
      try { deniedHandler(); } catch (e) { /* never break the API caller */ }
    }
  }
  function onDenied(fn) {
    deniedHandler = fn;
  }

  return { isValidToken: isValidToken, setToken: setToken, getToken: getToken, isActive: isActive, clear: clear, isDenied: isDenied, handleDenied: handleDenied, onDenied: onDenied };
})();
