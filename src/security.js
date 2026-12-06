'use strict';
const crypto = require('node:crypto');
const dns = require('node:dns').promises;
const net = require('node:net');
const { config } = require('./config');

// ---------- Random IDs & keys ----------
function randomToken(bytes = 32) {
  return crypto.randomBytes(bytes).toString('base64url');
}
function newPublicKey() {
  return 'pk_' + randomToken(18);
}
function newSecretKey() {
  return 'sk_' + randomToken(32);
}
function sha256(value) {
  return crypto.createHash('sha256').update(String(value)).digest('hex');
}
function hmac(value, purpose = 'generic') {
  return crypto.createHmac('sha256', config.sessionSecret + ':' + purpose).update(String(value)).digest('base64url');
}
function safeEqual(a, b) {
  const ab = Buffer.from(String(a));
  const bb = Buffer.from(String(b));
  if (ab.length !== bb.length) {
    // still burn comparable time
    crypto.timingSafeEqual(ab, ab);
    return false;
  }
  return crypto.timingSafeEqual(ab, bb);
}

// ---------- Password hashing (scrypt) ----------
const SCRYPT = { N: 2 ** 15, r: 8, p: 1, keylen: 64, maxmem: 64 * 1024 * 1024 };
function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(password, salt, SCRYPT.keylen, SCRYPT);
  return `scrypt$${SCRYPT.N}$${SCRYPT.r}$${SCRYPT.p}$${salt.toString('base64')}$${hash.toString('base64')}`;
}
function verifyPassword(password, stored) {
  try {
    const [alg, N, r, p, saltB64, hashB64] = String(stored).split('$');
    if (alg !== 'scrypt') return false;
    const expected = Buffer.from(hashB64, 'base64');
    const actual = crypto.scryptSync(password, Buffer.from(saltB64, 'base64'), expected.length, {
      N: Number(N), r: Number(r), p: Number(p), maxmem: SCRYPT.maxmem,
    });
    return crypto.timingSafeEqual(expected, actual);
  } catch {
    return false;
  }
}
// A dummy hash used to equalise timing when the user does not exist.
const DUMMY_HASH = hashPassword(randomToken(16));

function passwordProblems(pw) {
  const p = [];
  if (typeof pw !== 'string' || pw.length < 12) p.push('Şifrə ən azı 12 simvol olmalıdır.');
  if (pw && pw.length > 256) p.push('Şifrə çox uzundur.');
  if (pw && !(/[a-z]/i.test(pw) && /\d/.test(pw))) p.push('Şifrədə hərf və rəqəm olmalıdır.');
  return p;
}

// ---------- Signed widget tokens ----------
// Format: base64url(json).base64url(hmac). Stateless, short lived, bound to site+conversation+origin.
function signToken(payload) {
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return body + '.' + hmac(body, 'widget-token');
}
function verifyToken(token) {
  if (typeof token !== 'string' || token.length > 2048) return null;
  const idx = token.indexOf('.');
  if (idx <= 0) return null;
  const body = token.slice(0, idx);
  const sig = token.slice(idx + 1);
  if (!safeEqual(sig, hmac(body, 'widget-token'))) return null;
  try {
    const payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    if (!payload || typeof payload.exp !== 'number' || payload.exp < Math.floor(Date.now() / 1000)) return null;
    return payload;
  } catch {
    return null;
  }
}

// ---------- Origin helpers ----------
function normalizeOrigin(value) {
  try {
    const u = new URL(String(value).trim());
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
    if (u.username || u.password) return null;
    return u.origin;
  } catch {
    return null;
  }
}
function originAllowed(origin, allowed) {
  if (!origin) return false;
  const o = normalizeOrigin(origin);
  if (!o) return false;
  return allowed.some((a) => {
    if (a === o) return true;
    // Wildcard subdomain support: "https://*.example.com"
    const m = /^(https?):\/\/\*\.(.+)$/.exec(a);
    if (!m) return false;
    const u = new URL(o);
    return u.protocol === m[1] + ':' && u.host.endsWith('.' + m[2]);
  });
}
function validateAllowedOrigin(value) {
  const v = String(value).trim().replace(/\/+$/, '');
  if (/^https?:\/\/\*\.[a-z0-9.-]+(:\d+)?$/i.test(v)) return v.toLowerCase();
  const o = normalizeOrigin(v);
  if (!o || o !== v.toLowerCase()) return null;
  if (config.isProd && o.startsWith('http://') && !/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(o)) return null;
  return o;
}

// ---------- SSRF protection for outbound webhooks ----------
function isPrivateIp(ip) {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    return (
      a === 10 || a === 127 || a === 0 ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 100 && b >= 64 && b <= 127) ||
      a >= 224
    );
  }
  const v = ip.toLowerCase();
  if (v === '::1' || v === '::') return true;
  if (v.startsWith('fc') || v.startsWith('fd') || v.startsWith('fe80')) return true;
  const mapped = v.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (mapped) return isPrivateIp(mapped[1]);
  return false;
}
async function assertPublicHttpsUrl(rawUrl) {
  let u;
  try { u = new URL(rawUrl); } catch { throw new Error('URL düzgün deyil'); }
  if (u.protocol !== 'https:') throw new Error('Yalnız https:// webhook icazəlidir');
  if (u.username || u.password) throw new Error('URL-də istifadəçi adı/şifrə ola bilməz');
  const host = u.hostname.replace(/^\[|\]$/g, '');
  const addrs = net.isIP(host) ? [{ address: host }] : await dns.lookup(host, { all: true });
  if (!addrs.length || addrs.some((a) => isPrivateIp(a.address))) {
    throw new Error('Webhook daxili/özəl şəbəkə ünvanına yönələ bilməz');
  }
  return u;
}

// ---------- Misc ----------
function clientIp(req) {
  return req.ip || req.socket?.remoteAddress || 'unknown';
}
function ipHash(req) {
  return hmac(clientIp(req), 'ip').slice(0, 22);
}
// Remove control chars (keep \n and \t), normalise, trim, cap length.
function cleanText(value, max) {
  if (typeof value !== 'string') return '';
  // eslint-disable-next-line no-control-regex
  let s = value.normalize('NFKC').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F​-‏‪-‮⁦-⁩]/g, '');
  s = s.trim();
  if (max && s.length > max) s = s.slice(0, max);
  return s;
}
// Redact things that look like secrets before they reach logs / the model's output.
function redactSecrets(text) {
  return String(text)
    .replace(/sk-[A-Za-z0-9_-]{16,}/g, '[gizli]')
    .replace(/sk_[A-Za-z0-9_-]{20,}/g, '[gizli]')
    .replace(/\b\d{4}[ -]?\d{4}[ -]?\d{4}[ -]?\d{4}\b/g, '[kart nömrəsi gizlədildi]');
}

module.exports = {
  randomToken, newPublicKey, newSecretKey, sha256, hmac, safeEqual,
  hashPassword, verifyPassword, DUMMY_HASH, passwordProblems,
  signToken, verifyToken,
  normalizeOrigin, originAllowed, validateAllowedOrigin,
  isPrivateIp, assertPublicHttpsUrl,
  clientIp, ipHash, cleanText, redactSecrets,
};
