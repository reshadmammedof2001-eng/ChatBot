'use strict';
const express = require('express');
const rateLimit = require('express-rate-limit');
const { config } = require('../config');
const db = require('../db');
const sites = require('../sites');
const knowledge = require('../knowledge');
const i18n = require('../i18n');
const { notifyOwner } = require('../notify');
const {
  randomToken, sha256, verifyPassword, DUMMY_HASH, hashPassword, passwordProblems,
  newPublicKey, newSecretKey, validateAllowedOrigin, assertPublicHttpsUrl, cleanText, ipHash, safeEqual,
} = require('../security');

const router = express.Router();
const COOKIE = config.isProd ? '__Host-sid' : 'sid';

// ---------- helpers ----------
function audit(req, action, detail) {
  db.get().prepare('INSERT INTO audit_log (admin_id, action, detail, ip_hash, created_at) VALUES (?, ?, ?, ?, ?)')
    .run(req.admin?.id ?? null, action, detail ? String(detail).slice(0, 500) : null, ipHash(req), db.now());
}

function parseCookies(header) {
  const out = {};
  for (const part of String(header || '').split(';')) {
    const i = part.indexOf('=');
    if (i <= 0) continue;
    try { out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim()); } catch { /* ignore malformed */ }
  }
  return out;
}

function setSessionCookie(res, value, maxAge) {
  res.cookie(COOKIE, value, {
    httpOnly: true, secure: config.isProd, sameSite: 'strict', path: '/', maxAge: maxAge * 1000,
  });
}

// Brute-force protection: in-memory failed-attempt counter per IP and per email.
const failures = new Map();
function failKey(kind, v) { return kind + ':' + v; }
function isLocked(keys) {
  const t = Date.now();
  return keys.some((k) => {
    const f = failures.get(k);
    return f && f.until > t;
  });
}
// Thresholds: per IP+email 5 tries, per IP 10 tries, per email (any IP) 50 tries with a short lock.
// Locking per IP+email means a stranger cannot lock the real admin out from another network.
const THRESH = { ipEmail: [5, 60], ip: [10, 60], email: [50, 5] };
function recordFailure(keys) {
  const t = Date.now();
  for (const k of keys) {
    const kind = k.split(':')[0];
    const [limit, maxMin] = THRESH[kind] || [5, 60];
    const f = failures.get(k) || { n: 0, until: 0, first: t };
    if (t - f.first > 15 * 60_000) { f.n = 0; f.first = t; }
    f.n += 1;
    if (f.n >= limit) f.until = t + Math.min(maxMin, 2 ** (f.n - limit)) * 60_000;
    failures.set(k, f);
  }
}
setInterval(() => {
  const t = Date.now();
  for (const [k, f] of failures) if (f.until < t && t - f.first > 60 * 60_000) failures.delete(k);
}, 10 * 60_000).unref();

const loginLimiter = rateLimit({ windowMs: 15 * 60_000, limit: 20, standardHeaders: 'draft-7', legacyHeaders: false, message: { error: 'Çox cəhd. Sonra yenidən yoxlayın.' } });
const apiLimiter = rateLimit({ windowMs: 60_000, limit: 120, standardHeaders: 'draft-7', legacyHeaders: false });

// Same-origin enforcement for every state-changing admin request.
function sameOrigin(req, res, next) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  const origin = req.get('origin');
  if (origin !== config.publicOrigin) return res.status(403).json({ error: 'Origin rədd edildi' });
  next();
}

function requireAdmin(req, res, next) {
  const sid = parseCookies(req.headers.cookie)[COOKIE];
  if (!sid || sid.length > 100) return res.status(401).json({ error: 'Daxil olun' });
  const row = db.get().prepare(`SELECT s.*, a.email FROM admin_sessions s JOIN admins a ON a.id = s.admin_id
    WHERE s.id_hash = ? AND s.expires_at > ?`).get(sha256(sid), db.now());
  if (!row) return res.status(401).json({ error: 'Sessiya bitib' });
  if (!['GET', 'HEAD'].includes(req.method)) {
    const csrf = req.get('x-csrf-token') || '';
    if (!safeEqual(csrf, row.csrf)) return res.status(403).json({ error: 'CSRF token yanlışdır' });
  }
  req.admin = { id: row.admin_id, email: row.email, sessionHash: row.id_hash, csrf: row.csrf };
  next();
}

function siteParam(req, res) {
  const id = Number(req.params.id);
  const site = Number.isInteger(id) ? sites.byId(id, req.admin.id) : null;
  if (!site) { res.status(404).json({ error: 'Sayt tapılmadı' }); return null; }
  return site;
}

router.use(apiLimiter, sameOrigin);
router.use((req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });

// ---------- auth ----------
router.post('/login', loginLimiter, (req, res) => {
  const email = cleanText(req.body?.email, 254).toLowerCase();
  const password = typeof req.body?.password === 'string' ? req.body.password.slice(0, 256) : '';
  const keys = [failKey('ipEmail', req.ip + '|' + email), failKey('ip', req.ip), failKey('email', email)];
  if (isLocked(keys)) return res.status(429).json({ error: 'Çox uğursuz cəhd. Bir müddət sonra yenidən yoxlayın.' });

  const admin = db.get().prepare('SELECT * FROM admins WHERE email = ?').get(email);
  const ok = verifyPassword(password, admin ? admin.pass_hash : DUMMY_HASH) && !!admin;
  if (!ok) {
    recordFailure(keys);
    audit(req, 'login_failed', email);
    return res.status(401).json({ error: 'E-poçt və ya şifrə yanlışdır' });
  }
  failures.delete(keys[0]);

  const sid = randomToken(32);
  const csrf = randomToken(24);
  const ttl = config.limits.adminSessionTtlSec;
  const d = db.get();
  d.prepare('DELETE FROM admin_sessions WHERE expires_at < ?').run(db.now());
  d.prepare('INSERT INTO admin_sessions (id_hash, admin_id, csrf, expires_at) VALUES (?, ?, ?, ?)').run(sha256(sid), admin.id, csrf, db.now() + ttl);
  setSessionCookie(res, sid, ttl);
  req.admin = { id: admin.id };
  audit(req, 'login', email);
  res.json({ email: admin.email, csrf });
});

router.post('/logout', requireAdmin, (req, res) => {
  db.get().prepare('DELETE FROM admin_sessions WHERE id_hash = ?').run(req.admin.sessionHash);
  res.clearCookie(COOKIE, { path: '/' });
  res.json({ ok: true });
});

router.get('/me', requireAdmin, (req, res) => res.json({ email: req.admin.email, csrf: req.admin.csrf }));

router.post('/password', requireAdmin, (req, res) => {
  const { current, next: nw } = req.body || {};
  const row = db.get().prepare('SELECT pass_hash FROM admins WHERE id = ?').get(req.admin.id);
  if (!verifyPassword(String(current || ''), row.pass_hash)) return res.status(400).json({ error: 'Cari şifrə yanlışdır' });
  const probs = passwordProblems(nw);
  if (probs.length) return res.status(400).json({ error: probs.join(' ') });
  db.get().prepare('UPDATE admins SET pass_hash = ? WHERE id = ?').run(hashPassword(nw), req.admin.id);
  db.get().prepare('DELETE FROM admin_sessions WHERE admin_id = ? AND id_hash != ?').run(req.admin.id, req.admin.sessionHash);
  audit(req, 'password_changed');
  res.json({ ok: true });
});

// ---------- sites ----------
router.get('/sites', requireAdmin, (req, res) => {
  const rows = db.get().prepare('SELECT * FROM sites WHERE admin_id = ? ORDER BY id DESC').all(req.admin.id);
  res.json({ sites: rows.map((r) => sites.adminView(sites.parseSite(r))) });
});

function validateSiteInput(body, existing) {
  const errors = [];
  const out = {};
  if (body.name !== undefined) {
    out.name = cleanText(body.name, 120);
    if (!out.name) errors.push('Ad tələb olunur');
  }
  if (body.allowed_origins !== undefined) {
    const list = Array.isArray(body.allowed_origins) ? body.allowed_origins : String(body.allowed_origins).split(/[\s,]+/);
    const valid = [];
    for (const o of list.filter(Boolean).slice(0, 20)) {
      const v = validateAllowedOrigin(o);
      if (!v) errors.push(`Yanlış domen: ${String(o).slice(0, 80)} (nümunə: https://example.com)`);
      else valid.push(v);
    }
    out.allowed_origins = JSON.stringify([...new Set(valid)]);
  }
  if (body.business_info !== undefined) out.business_info = cleanText(body.business_info, 20_000);
  if (body.knowledge !== undefined) out.knowledge = cleanText(body.knowledge, config.limits.knowledgeMaxChars);
  if (body.daily_token_limit !== undefined) {
    const n = Number(body.daily_token_limit);
    if (!Number.isInteger(n) || n < 1000 || n > 50_000_000) errors.push('Gündəlik token limiti 1000 – 50 000 000 arası olmalıdır');
    else out.daily_token_limit = n;
  }
  if (body.active !== undefined) out.active = body.active ? 1 : 0;
  if (body.settings && typeof body.settings === 'object') {
    const cur = existing ? existing.settings : { ...sites.DEFAULT_SETTINGS };
    const s = body.settings;
    const next = { ...cur };
    if (s.botName !== undefined) next.botName = cleanText(s.botName, 60) || sites.DEFAULT_SETTINGS.botName;
    if (s.welcomeMessage !== undefined) next.welcomeMessage = cleanText(s.welcomeMessage, 500);
    if (s.primaryColor !== undefined) {
      if (!sites.COLOR_RE.test(s.primaryColor)) errors.push('Rəng #RRGGBB formatında olmalıdır');
      else next.primaryColor = s.primaryColor;
    }
    if (s.position !== undefined) next.position = s.position === 'left' ? 'left' : 'right';
    if (s.language !== undefined) next.language = i18n.normalizeLang(s.language) || 'auto';
    if (s.welcomeMessages !== undefined) {
      const wm = {};
      if (s.welcomeMessages && typeof s.welcomeMessages === 'object') {
        for (const l of i18n.LANGS) {
          const v = cleanText(s.welcomeMessages[l], 500);
          if (v) wm[l] = v;
        }
      }
      next.welcomeMessages = wm;
    }
    if (s.moderation !== undefined) next.moderation = !!s.moderation;
    if (s.notifyTelegramChatId !== undefined) {
      const v = cleanText(String(s.notifyTelegramChatId), 70);
      if (v && !/^-?\d{1,20}$|^@[A-Za-z0-9_]{5,64}$/.test(v)) errors.push('Telegram chat ID yanlışdır');
      else next.notifyTelegramChatId = v;
    }
    if (s.notifyEmail !== undefined) {
      const v = cleanText(s.notifyEmail, 254);
      if (v && !/^[^\s@<>,;"]+@[^\s@<>,;"]+\.[^\s@<>,;"]+$/.test(v)) errors.push('E-poçt yanlışdır');
      else next.notifyEmail = v;
    }
    if (s.webhookUrl !== undefined) next.webhookUrl = cleanText(s.webhookUrl, 500);
    if (s.webhookSecret !== undefined && s.webhookSecret !== '••••••') next.webhookSecret = cleanText(s.webhookSecret, 200);
    out.settings = next;
  }
  return { errors, out };
}

router.post('/sites', requireAdmin, async (req, res) => {
  const { errors, out } = validateSiteInput({ name: '', ...req.body, settings: req.body?.settings || {} }, null);
  if (out.settings?.webhookUrl) {
    try { await assertPublicHttpsUrl(out.settings.webhookUrl); } catch (e) { errors.push(e.message); }
  }
  if (errors.length) return res.status(400).json({ error: errors.join('; ') });
  const count = db.get().prepare('SELECT COUNT(*) AS n FROM sites WHERE admin_id = ?').get(req.admin.id).n;
  if (count >= 50) return res.status(400).json({ error: 'Maksimum 50 sayt' });

  const secret = newSecretKey();
  const t = db.now();
  const info = db.get().prepare(`INSERT INTO sites (admin_id, name, public_key, secret_key_hash, allowed_origins, business_info, knowledge, settings, daily_token_limit, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
    req.admin.id, out.name, newPublicKey(), sha256(secret), out.allowed_origins || '[]',
    out.business_info || '', out.knowledge || '', JSON.stringify(out.settings), out.daily_token_limit || 200000, t, t,
  );
  audit(req, 'site_created', out.name);
  const site = sites.byId(Number(info.lastInsertRowid), req.admin.id);
  res.status(201).json({ site: sites.adminView(site), secret_key: secret });
});

router.get('/sites/:id', requireAdmin, (req, res) => {
  const site = siteParam(req, res); if (!site) return;
  res.json({ site: { ...sites.adminView(site), usage_today: sites.usageToday(site.id) } });
});

router.put('/sites/:id', requireAdmin, async (req, res) => {
  const site = siteParam(req, res); if (!site) return;
  const { errors, out } = validateSiteInput(req.body || {}, site);
  if (out.settings?.webhookUrl && out.settings.webhookUrl !== site.settings.webhookUrl) {
    try { await assertPublicHttpsUrl(out.settings.webhookUrl); } catch (e) { errors.push(e.message); }
  }
  if (errors.length) return res.status(400).json({ error: errors.join('; ') });
  const fields = Object.keys(out);
  if (!fields.length) return res.json({ site: sites.adminView(site) });
  const allowed = ['name', 'allowed_origins', 'business_info', 'knowledge', 'daily_token_limit', 'active', 'settings'];
  const sets = fields.filter((f) => allowed.includes(f));
  const values = sets.map((f) => (f === 'settings' ? JSON.stringify(out[f]) : out[f]));
  db.get().prepare(`UPDATE sites SET ${sets.map((f) => `${f} = ?`).join(', ')}, updated_at = ? WHERE id = ? AND admin_id = ?`)
    .run(...values, Math.max(db.now(), site.updated_at + 1), site.id, req.admin.id);
  knowledge.invalidate(site.id);
  audit(req, 'site_updated', `${site.id}: ${sets.join(',')}`);
  res.json({ site: sites.adminView(sites.byId(site.id, req.admin.id)) });
});

router.delete('/sites/:id', requireAdmin, (req, res) => {
  const site = siteParam(req, res); if (!site) return;
  db.get().prepare('DELETE FROM sites WHERE id = ? AND admin_id = ?').run(site.id, req.admin.id);
  knowledge.invalidate(site.id);
  audit(req, 'site_deleted', `${site.id}: ${site.name}`);
  res.json({ ok: true });
});

router.post('/sites/:id/rotate-secret', requireAdmin, (req, res) => {
  const site = siteParam(req, res); if (!site) return;
  const secret = newSecretKey();
  db.get().prepare('UPDATE sites SET secret_key_hash = ?, updated_at = ? WHERE id = ?').run(sha256(secret), db.now(), site.id);
  audit(req, 'secret_rotated', String(site.id));
  res.json({ secret_key: secret });
});

router.post('/sites/:id/rotate-public', requireAdmin, (req, res) => {
  const site = siteParam(req, res); if (!site) return;
  const pk = newPublicKey();
  db.get().prepare('UPDATE sites SET public_key = ?, updated_at = ? WHERE id = ?').run(pk, db.now(), site.id);
  audit(req, 'public_rotated', String(site.id));
  res.json({ public_key: pk });
});

router.post('/sites/:id/test-notify', requireAdmin, async (req, res) => {
  const site = siteParam(req, res); if (!site) return;
  const results = await notifyOwner(site, {
    id: 0, category: 'other', urgency: 'low', summary: 'Bu test bildirişidir. Bildiriş kanalınız düzgün işləyir ✅',
    customer_name: null, customer_contact: null,
  });
  res.json({ results });
});

// ---------- tickets & conversations ----------
router.get('/sites/:id/tickets', requireAdmin, (req, res) => {
  const site = siteParam(req, res); if (!site) return;
  const status = ['open', 'closed'].includes(req.query.status) ? req.query.status : null;
  const rows = db.get().prepare(`SELECT * FROM tickets WHERE site_id = ? ${status ? 'AND status = ?' : ''} ORDER BY id DESC LIMIT 200`)
    .all(...(status ? [site.id, status] : [site.id]));
  res.json({ tickets: rows });
});

router.patch('/sites/:id/tickets/:tid', requireAdmin, (req, res) => {
  const site = siteParam(req, res); if (!site) return;
  const status = req.body?.status;
  if (!['open', 'closed'].includes(status)) return res.status(400).json({ error: 'status: open|closed' });
  const r = db.get().prepare('UPDATE tickets SET status = ? WHERE id = ? AND site_id = ?').run(status, Number(req.params.tid), site.id);
  if (!r.changes) return res.status(404).json({ error: 'Bilet tapılmadı' });
  res.json({ ok: true });
});

router.get('/sites/:id/conversations', requireAdmin, (req, res) => {
  const site = siteParam(req, res); if (!site) return;
  const rows = db.get().prepare(`SELECT id, channel, origin, message_count, created_at, last_at FROM conversations
    WHERE site_id = ? ORDER BY last_at DESC LIMIT 100`).all(site.id);
  res.json({ conversations: rows });
});

router.get('/sites/:id/conversations/:cid/messages', requireAdmin, (req, res) => {
  const site = siteParam(req, res); if (!site) return;
  const conv = db.get().prepare('SELECT id FROM conversations WHERE id = ? AND site_id = ?').get(String(req.params.cid).slice(0, 120), site.id);
  if (!conv) return res.status(404).json({ error: 'Tapılmadı' });
  const msgs = db.get().prepare('SELECT role, content, created_at FROM messages WHERE conversation_id = ? ORDER BY id').all(conv.id);
  res.json({ messages: msgs });
});

module.exports = router;
