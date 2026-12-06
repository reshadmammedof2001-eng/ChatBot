'use strict';
// RFC 6238 TOTP (Google Authenticator, Authy, Microsoft Authenticator ...) without dependencies.
// Secrets are stored encrypted (AES-256-GCM, key derived from SESSION_SECRET).
const crypto = require('node:crypto');
const { config } = require('./config');

const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
function base32(buf) {
  let bits = 0, val = 0, out = '';
  for (const b of buf) {
    val = (val << 8) | b; bits += 8;
    while (bits >= 5) { out += B32[(val >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits > 0) out += B32[(val << (5 - bits)) & 31];
  return out;
}
function fromBase32(s) {
  let bits = 0, val = 0;
  const out = [];
  for (const c of String(s).replace(/[=\s]/g, '').toUpperCase()) {
    const i = B32.indexOf(c);
    if (i < 0) throw new Error('bad base32');
    val = (val << 5) | i; bits += 5;
    if (bits >= 8) { out.push((val >>> (bits - 8)) & 255); bits -= 8; }
  }
  return Buffer.from(out);
}

function hotp(key, counter) {
  const b = Buffer.alloc(8);
  b.writeBigUInt64BE(BigInt(counter));
  const h = crypto.createHmac('sha1', key).update(b).digest();
  const o = h[19] & 15;
  return String((h.readUInt32BE(o) & 0x7fffffff) % 1e6).padStart(6, '0');
}

function newSecret() { return base32(crypto.randomBytes(20)); }

// Returns the matched time-step counter (> lastCounter, so a code cannot be replayed) or 0.
function verify(secret, code, lastCounter = 0, now = Date.now()) {
  code = String(code || '').replace(/\s/g, '');
  if (!/^\d{6}$/.test(code)) return 0;
  const key = fromBase32(secret);
  const c = Math.floor(now / 30000);
  for (const d of [0, -1, 1]) {
    const ctr = c + d;
    if (ctr <= Number(lastCounter || 0)) continue;
    if (crypto.timingSafeEqual(Buffer.from(hotp(key, ctr)), Buffer.from(code))) return ctr;
  }
  return 0;
}

function encKey() { return crypto.createHash('sha256').update(config.sessionSecret + ':totp-v1').digest(); }
function encrypt(plain) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', encKey(), iv);
  const ct = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
  return ['v1', iv.toString('base64url'), c.getAuthTag().toString('base64url'), ct.toString('base64url')].join('.');
}
function decrypt(stored) {
  const [v, iv, tag, ct] = String(stored || '').split('.');
  if (v !== 'v1') throw new Error('bad secret');
  const d = crypto.createDecipheriv('aes-256-gcm', encKey(), Buffer.from(iv, 'base64url'));
  d.setAuthTag(Buffer.from(tag, 'base64url'));
  return Buffer.concat([d.update(Buffer.from(ct, 'base64url')), d.final()]).toString('utf8');
}

function otpauthUri(secret, email) {
  const label = encodeURIComponent('Chatbot Admin:' + email);
  return `otpauth://totp/${label}?secret=${secret}&issuer=${encodeURIComponent('Chatbot Admin')}&algorithm=SHA1&digits=6&period=30`;
}

module.exports = { newSecret, verify, hotp, base32, fromBase32, encrypt, decrypt, otpauthUri };
