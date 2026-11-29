// CLASSROOM-KEY (2026-11-29): classroom/index.html is generated from index.html (the same screens), so the two can't drift:
//   - page marker window.SCORE_APP_PAGE = 'classroom' (root: 'link'),
//   - scripts / stylesheet one level up (../),
//   - title 「成績・進路管理（教室用）」.
// Regenerate after editing index.html:  node tests/build_classroom_page.js --write
// tests/public_classroom_key_ui_test.js (C9-1) fails when classroom/index.html is out of date.
'use strict';
const fs = require('fs');
const path = require('path');

function build(rootHtml) {
  return String(rootHtml).replace(/\r\n/g, '\n')
    .replace("window.SCORE_APP_PAGE = 'link';", "window.SCORE_APP_PAGE = 'classroom';")
    .replace(/(src|href)="((?:config|device-auth|classroom-auth|api|history-view|app)\.js|style\.css)\?/g, '$1="../$2?')
    .replace('<title>成績・進路管理</title>', '<title>成績・進路管理（教室用）</title>');
}

if (require.main === module) {
  const dir = path.join(__dirname, '..');
  const out = build(fs.readFileSync(path.join(dir, 'index.html'), 'utf8'));
  if (process.argv.indexOf('--write') !== -1) {
    fs.mkdirSync(path.join(dir, 'classroom'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'classroom', 'index.html'), out);
    console.log('wrote classroom/index.html');
  } else {
    process.stdout.write(out);
  }
}

module.exports = { build };
