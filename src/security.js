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
  const wild = /^(https?):\/\/\*\.([a-z0-9-]+(?:\.[a-z0-9-]+)+)(:\d+)?$/i.exec(v);
  if (wild) {
    // require at least two labels after "*." (blocks https://*.com) and HTTPS in production
    if (config.isProd && wild[1].toLowerCase() === 'http') return null;
    return v.toLowerCase();
  }
  if (v.includes('*')) return null;
  const o = normalizeOrigin(v);
  if (!o || o !== v.toLowerCase()) return null;
  if (config.isProd && o.startsWith('http://') && !/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(o)) return null;
  return o;
}

// ---------- SSRF protection for outbound webhooks ----------
function ipv4ToInt(ip) {
  return ip.split('.').reduce((acc, o) => ((acc << 8) | Number(o)) >>> 0, 0);
}
const V4_BLOCKED = [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
  ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16],
  ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 3],
].map(([b, m]) => [ipv4ToInt(b), m === 0 ? 0 : (~0 << (32 - m)) >>> 0]);
function isPrivateV4(ip) {
  const n = ipv4ToInt(ip);
  return V4_BLOCKED.some(([base, mask]) => ((n & mask) >>> 0) === ((base & mask) >>> 0));
}
// Expand any IPv6 textual form (incl. embedded dotted IPv4) into 8 16-bit groups.
function expandIPv6(ip) {
  let s = ip.toLowerCase().split('%')[0];
  const dotted = s.match(/(\d+\.\d+\.\d+\.\d+)$/);
  if (dotted) {
    const n = ipv4ToInt(dotted[1]);
    s = s.slice(0, -dotted[1].length) + ((n >>> 16) & 0xffff).toString(16) + ':' + (n & 0xffff).toString(16);
  }
  const [head, tail] = s.split('::');
  const h = head ? head.split(':') : [];
  const t = tail !== undefined ? (tail ? tail.split(':') : []) : [];
  const fill = s.includes('::') ? 8 - h.length - t.length : 0;
  const groups = [...h, ...Array(Math.max(0, fill)).fill('0'), ...t].map((g) => parseInt(g || '0', 16));
  return groups.length === 8 && groups.every((g) => g >= 0 && g <= 0xffff) ? groups : null;
}
function v4FromGroups(a, b) {
  return [a >> 8, a & 255, b >> 8, b & 255].join('.');
}
function isPrivateIp(ip) {
  if (net.isIPv4(ip)) return isPrivateV4(ip);
  if (!net.isIPv6(ip)) return true;
  const g = expandIPv6(ip);
  if (!g) return true;
  const zeros5 = g.slice(0, 5).every((x) => x === 0);
  if (zeros5 && (g[5] === 0xffff || g[5] === 0)) return isPrivateV4(v4FromGroups(g[6], g[7])); // mapped / compatible / ::, ::1
  if (g[0] === 0x64 && g[1] === 0xff9b) return isPrivateV4(v4FromGroups(g[6], g[7])); // NAT64 (also local-use 64:ff9b:1::/48)
  if (g[0] === 0x2002) return isPrivateV4(v4FromGroups(g[1], g[2])); // 6to4
  if (g[0] === 0x2001 && g[1] === 0) return true; // Teredo
  if (g[0] === 0x2001 && g[1] === 0x0db8) return true; // documentation
  // Only global unicast 2000::/3 is allowed (rejects ::, ::1, fc00::/7, fe80::/10, fec0::/10, ff00::/8 ...)
  return (g[0] & 0xe000) !== 0x2000;
}

// Validates DNS answers at *connect time*, which defeats DNS-rebinding between check and use.
function safeLookup(hostname, options, callback) {
  if (typeof options === 'function') { callback = options; options = {}; }
  dns.lookup(hostname, { all: true, verbatim: true }).then((addrs) => {
    const bad = !addrs.length || addrs.some((a) => isPrivateIp(a.address));
    if (bad) {
      const err = new Error('Blocked: private/internal address');
      err.code = 'EBLOCKED';
      return callback(err);
    }
    if (options && options.all) return callback(null, addrs);
    callback(null, addrs[0].address, addrs[0].family);
  }, callback);
}

let safeDispatcher;
function safeFetch(url, init = {}) {
  const { Agent, fetch: ufetch } = require('undici');
  if (!safeDispatcher) safeDispatcher = new Agent({ connect: { lookup: safeLookup, timeout: 5000 }, headersTimeout: 15_000, bodyTimeout: 15_000 });
  // Redirects are never followed automatically: a caller that wants them uses 'manual' and re-validates each hop.
  return ufetch(url, { ...init, redirect: init.redirect === 'manual' ? 'manual' : 'error', dispatcher: safeDispatcher });
}

async function assertPublicHttpsUrl(rawUrl, what = 'Webhook') {
  let u;
  try { u = new URL(rawUrl); } catch { throw new Error('URL düzgün deyil'); }
  if (u.protocol !== 'https:') throw new Error(`Yalnız https:// ünvan icazəlidir (${what})`);
  if (u.username || u.password) throw new Error('URL-də istifadəçi adı/şifrə ola bilməz');
  const host = u.hostname.replace(/^\[|\]$/g, '');
  const addrs = net.isIP(host) ? [{ address: host }] : await dns.lookup(host, { all: true }).catch(() => []);
  if (!addrs.length) throw new Error(`${what} domeni tapılmadı`);
  if (addrs.some((a) => isPrivateIp(a.address))) {
    throw new Error(`${what} daxili/özəl şəbəkə ünvanına yönələ bilməz`);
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
  let s = value.normalize('NFKC').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\u200B-\u200F\u202A-\u202E\u2066-\u2069]/g, '');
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
  isPrivateIp, assertPublicHttpsUrl, safeFetch, safeLookup,
  clientIp, ipHash, cleanText, redactSecrets,
};
