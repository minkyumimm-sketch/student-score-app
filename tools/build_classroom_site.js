// CLASSROOM-SITE (2026-11-30): build the classroom entry site (a separate HTTPS host, e.g. a dedicated GitHub organization's
// Pages) from THIS repository at one commit. The existing Pages of this repository stay the student-link entry (#hs= / #pe=)
// and never load the classroom key code; only the classroom site does.
//
//   node tools/build_classroom_site.js <srcDir> <outDir> [sourceCommit]   build
//   node tools/build_classroom_site.js --verify <outDir>                  check the built files against site-manifest.json
//   node tools/build_classroom_site.js --compare <outDir> <siteUrl>       compare the live host with the local build (read-only)
//
// Output (all same-directory files, no external scripts):
//   index.html          = index.html with the page marker 'classroom', the title 「成績・進路管理（教室用）」 and
//                         classroom-auth.js added after device-auth.js
//   config.js device-auth.js classroom-auth.js api.js history-view.js app.js style.css   (copied unchanged)
//   site-manifest.json  { sourceCommit, files: { name: sha256 } } (to compare what the host serves with the approved commit)
// Nothing secret is in these files (config.js holds only the public GAS web app URL).
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const COPY = ['config.js', 'device-auth.js', 'classroom-auth.js', 'api.js', 'history-view.js', 'app.js', 'style.css'];

function classroomIndex(rootHtml) {
  const src = String(rootHtml).replace(/\r\n/g, '\n');
  const m = src.match(/<script src="device-auth\.js\?v=([0-9a-z]+)"><\/script>\n/);
  if (!m || src.indexOf("window.SCORE_APP_PAGE = 'link';") === -1 || src.indexOf('classroom-auth.js') !== -1) {
    throw new Error('index.html is not in the expected form (page marker / device-auth.js / no classroom-auth.js)');
  }
  return src
    .replace("window.SCORE_APP_PAGE = 'link';", "window.SCORE_APP_PAGE = 'classroom';")
    .replace('<title>成績・進路管理</title>', '<title>成績・進路管理（教室用）</title>')
    .replace(m[0], m[0] + '<script src="classroom-auth.js?v=' + m[1] + '"></script>\n');
}

const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

function build(srcDir, outDir, sourceCommit) {
  fs.mkdirSync(outDir, { recursive: true });
  const files = {};
  const index = Buffer.from(classroomIndex(fs.readFileSync(path.join(srcDir, 'index.html'), 'utf8')), 'utf8');
  fs.writeFileSync(path.join(outDir, 'index.html'), index);
  files['index.html'] = sha256(index);
  COPY.forEach((f) => {
    const buf = fs.readFileSync(path.join(srcDir, f));
    fs.writeFileSync(path.join(outDir, f), buf);
    files[f] = sha256(buf);
  });
  const manifest = { sourceCommit: sourceCommit || null, files };
  fs.writeFileSync(path.join(outDir, 'site-manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
  return manifest;
}

function verify(outDir) {
  const manifest = JSON.parse(fs.readFileSync(path.join(outDir, 'site-manifest.json'), 'utf8'));
  const names = Object.keys(manifest.files).sort();
  const expected = ['index.html'].concat(COPY).sort();
  if (JSON.stringify(names) !== JSON.stringify(expected)) throw new Error('unexpected file list: ' + names.join(','));
  names.forEach((f) => {
    if (sha256(fs.readFileSync(path.join(outDir, f))) !== manifest.files[f]) throw new Error('hash mismatch: ' + f);
  });
  const html = fs.readFileSync(path.join(outDir, 'index.html'), 'utf8');
  if (html.indexOf("window.SCORE_APP_PAGE = 'classroom';") === -1) throw new Error('page marker is not classroom');
  const srcs = Array.from(html.matchAll(/<(?:script|link)[^>]+(?:src|href)="([^"]+)"/g)).map((x) => x[1]);
  if (srcs.some((u) => /^(https?:)?\/\//.test(u) || u.indexOf('..') !== -1)) throw new Error('index.html refers to another host or path');
  return manifest;
}

// --compare <outDir> <siteUrl>: fetch every built file from the live host and compare it with the local build
// (build the local copy from the approved commit first, e.g. from `git archive <sha>`). Read-only.
async function compare(outDir, siteUrl) {
  const manifest = verify(outDir);
  const base = siteUrl.endsWith('/') ? siteUrl : siteUrl + '/';
  const rows = [];
  for (const f of Object.keys(manifest.files).sort()) {
    const r = await fetch(base + f, { cache: 'no-store' });
    const buf = Buffer.from(await r.arrayBuffer());
    rows.push({ file: f, status: r.status, match: r.status === 200 && sha256(buf) === manifest.files[f] });
  }
  return { sourceCommit: manifest.sourceCommit, rows, allMatch: rows.every((x) => x.match) };
}

if (require.main === module) {
  const args = process.argv.slice(2);
  if (args[0] === '--compare') {
    compare(args[1], args[2]).then((r) => {
      r.rows.forEach((x) => console.log((x.match ? 'MATCH ' : 'DIFF  ') + x.file + ' status=' + x.status));
      console.log('source ' + r.sourceCommit + ' allMatch=' + r.allMatch);
      process.exitCode = r.allMatch ? 0 : 1;
    }, (e) => { console.error(String(e)); process.exitCode = 2; });
  } else if (args[0] === '--verify') {
    const m = verify(args[1]);
    console.log('verified ' + Object.keys(m.files).length + ' files from ' + (m.sourceCommit || '(no commit)'));
  } else {
    const m = build(args[0], args[1], args[2]);
    console.log('built ' + Object.keys(m.files).length + ' files from ' + (m.sourceCommit || '(no commit)'));
  }
}

module.exports = { build, verify, compare, classroomIndex, COPY };
