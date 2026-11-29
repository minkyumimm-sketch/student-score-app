// SCORE-OPEN-NAME-SELECT (2026-11-28): the classroom device key (S1) was retired. The normal URL is "search a name -> pick
// a student -> that student's menu" with no registration. A key stored by the old app ('scoreApp.deviceKey.v1') is removed
// once, here, and nothing is sent in its place. Nothing else is read from or written to storage by this module.
(function () {
  try {
    if (typeof window !== 'undefined' && window.localStorage && window.localStorage.getItem('scoreApp.deviceKey.v1') !== null) {
      window.localStorage.removeItem('scoreApp.deviceKey.v1');
    }
  } catch (e) {
    // storage blocked: nothing stored, nothing to remove
  }
})();

// SCORE-HOME-ACCESS-S3: per-student home link (index.html#hs=<token>) for a student's own phone.
// - The teacher issues the link per student. It allows ONLY that student's own scores, ranks and grades (the server fixes
//   the student from the link; the roster search and other students are refused). It is NOT the classroom device key and
//   is never stored as one.
// - The token is read from the URL fragment (never sent to a server as part of a URL) and removed from the address bar
//   at once (app.js). It is kept only in memory here: nothing goes to localStorage, sessionStorage, cookies or the console.
//   A reload or leaving the page forgets it (opening the link again starts over).
// - It is sent only in POST bodies (homeToken), never together with a device key.
// STUDENT-LINK-ENTRY (2026-11-29, teacher wording 「生徒専用リンク」): the server tells the permission of the link in
// verifyHomeAccess (access: 'entry' = 入力・閲覧可 / 'view' = 閲覧のみ). Until the server says 'entry' (and for any other
// value, or an older server without the field) the link is treated as 'view'. The server checks it again on every request.
window.HomeAuth = (function () {
  var TOKEN_PATTERN = /^hs1_[0-9a-f]{64}$/;
  var DENIED_CODE = 'HOME_ACCESS_DENIED';
  var memoryToken = null;
  var memoryAccess = 'view';
  var deniedHandler = null;

  function isValidToken(token) {
    return typeof token === 'string' && TOKEN_PATTERN.test(token);
  }
  function setToken(token) {
    if (!isValidToken(token)) return false;
    memoryToken = token;
    memoryAccess = 'view';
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
    memoryAccess = 'view';
  }
  function setAccess(access) {
    memoryAccess = (memoryToken && access === 'entry') ? 'entry' : 'view';
  }
  function getAccess() {
    return memoryToken ? memoryAccess : null;
  }
  function canEnter() {
    return !!memoryToken && memoryAccess === 'entry';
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

  return { isValidToken: isValidToken, setToken: setToken, getToken: getToken, isActive: isActive, clear: clear, isDenied: isDenied, handleDenied: handleDenied, onDenied: onDenied,
    setAccess: setAccess, getAccess: getAccess, canEnter: canEnter };
})();
