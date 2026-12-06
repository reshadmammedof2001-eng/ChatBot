'use strict';
// Cache busting: static file URLs get ?v=<content hash>, so every deploy is visible immediately
// (deployed files all carry the same old mtime, so ETag/Last-Modified alone cannot be trusted).
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const WEB = path.join(__dirname, '..', 'web');
const cache = new Map();
function version(rel) {
  if (!cache.has(rel)) {
    let v = '0';
    try { v = crypto.createHash('sha256').update(fs.readFileSync(path.join(WEB, rel))).digest('hex').slice(0, 12); } catch { /* missing file */ }
    cache.set(rel, v);
  }
  return cache.get(rel);
}
// Rewrites src/href="/<prefix>/<file>" in an HTML template to include ?v=hash.
function stamp(html, urlPrefix, dir) {
  return html.replace(new RegExp(`((?:src|href)=")(${urlPrefix.replace(/\//g, '\\/')}([\\w.-]+\\.(?:js|css)))"`, 'g'),
    (m, a, url, file) => `${a}${url}?v=${version(dir + '/' + file)}"`);
}
module.exports = { version, stamp };
