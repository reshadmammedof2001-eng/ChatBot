'use strict';
const express = require('express');
const { rateLimit, asyncRouter } = require('../ratelimit');
const { config } = require('../config');
const db = require('../db');
const sites = require('../sites');
const knowledge = require('../knowledge');
const i18n = require('../i18n');
const { notifyOwner } = require('../notify');
const hours = require('../hours');
const totp = require('../totp');
const {
  randomToken, sha256, verifyPassword, DUMMY_HASH, hashPassword, passwordProblems,
  newPublicKey, newSecretKey, validateAllowedOrigin, assertPublicHttpsUrl, cleanText, ipHash, safeEqual,
} = require('../security');

const router = asyncRouter(express.Router());
const COOKIE = config.isProd ? '__Host-sid' : 'sid';

// ---------- helpers ----------
async function audit(req, action, detail) {
  (await db.run('INSERT INTO audit_log (admin_id, action, detail, ip_hash, created_at) VALUES (?, ?, ?, ?, ?)', req.admin?.id ?? null, action, detail ? String(detail).slice(0, 500) : null, ipHash(req), db.now()));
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

// Brute-force protection: failed-attempt counters per IP+email, per IP and per email, stored in the DB
// (works across serverless instances). Keys are hashed.
function failKey(kind, v) { return kind + ':' + sha256(String(v)).slice(0, 40); }
async function isLocked(keys) {
  const marks = keys.map(() => '?').join(', ');
  const rows = await db.all(`SELECT key FROM login_failures WHERE key IN (${marks}) AND until_at > ?`, ...keys, db.now());
  return rows.length > 0;
}
// Thresholds: per IP+email 5 tries, per IP 10 tries, per email (any IP) 50 tries with a short lock.
// Locking per IP+email means a stranger cannot lock the real admin out from another network.
// totp: per account, only reachable with the correct password: 10 wrong codes in an hour → 60 min lock.
const THRESH = { ipEmail: [5, 60], ip: [10, 60], email: [50, 5], totp: [10, 60, 60] };
async function recordFailure(keys) {
  const t = db.now();
  for (const k of keys) {
    const kind = k.split(':')[0];
    const [limit, maxMin, windowMin = 15] = THRESH[kind] || [5, 60];
    const windowStart = t - windowMin * 60;
    const r = await db.run(`INSERT INTO login_failures (key, n, first_at, until_at) VALUES (?, 1, ?, 0)
      ON CONFLICT (key) DO UPDATE SET
        n = CASE WHEN login_failures.first_at < ? THEN 1 ELSE login_failures.n + 1 END,
        first_at = CASE WHEN login_failures.first_at < ? THEN ? ELSE login_failures.first_at END
      RETURNING n`, k, t, windowStart, windowStart, t);
    const n = Number(r.rows[0].n);
    if (n >= limit) {
      const minutes = kind === 'totp' ? maxMin : Math.min(maxMin, 2 ** Math.min(n - limit, 10));
      await db.run('UPDATE login_failures SET until_at = ? WHERE key = ?', t + minutes * 60, k);
    }
  }
}

const loginLimiter = rateLimit({ name: 'adm-login', windowMs: 15 * 60_000, limit: 20, standardHeaders: 'draft-7', legacyHeaders: false, message: { error: 'Çox cəhd. Sonra yenidən yoxlayın.' } });
const apiLimiter = rateLimit({ name: 'adm-api', windowMs: 60_000, limit: 120, standardHeaders: 'draft-7', legacyHeaders: false });

// Same-origin enforcement for every state-changing admin request.
function sameOrigin(req, res, next) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  const origin = req.get('origin');
  if (origin !== config.publicOrigin) return res.status(403).json({ error: 'Origin rədd edildi' });
  next();
}

async function requireAdmin(req, res, next) {
  const sid = parseCookies(req.headers.cookie)[COOKIE];
  if (!sid || sid.length > 100) return res.status(401).json({ error: 'Daxil olun' });
  const row = (await db.one(`SELECT s.*, a.email, a.role, a.account_id, a.totp_enabled FROM admin_sessions s JOIN admins a ON a.id = s.admin_id
    WHERE s.id_hash = ? AND s.expires_at > ?`, sha256(sid), db.now()));
  if (!row) return res.status(401).json({ error: 'Sessiya bitib' });
  if (!['GET', 'HEAD'].includes(req.method)) {
    const csrf = req.get('x-csrf-token') || '';
    if (!safeEqual(csrf, row.csrf)) return res.status(403).json({ error: 'CSRF token yanlışdır' });
  }
  req.admin = {
    id: row.admin_id, email: row.email, sessionHash: row.id_hash, csrf: row.csrf,
    role: ROLES[row.role] ? row.role : 'viewer',
    acct: Number(row.account_id || row.admin_id), // team members work on their owner's sites
    totp: !!row.totp_enabled,
  };
  if (req.admin.role === 'viewer' && !['GET', 'HEAD'].includes(req.method) && !VIEWER_WRITES.has(req.path)) {
    return res.status(403).json({ error: 'Sizin rolunuz (izləyici) dəyişiklik etməyə icazə vermir' });
  }
  next();
}

// owner: everything; editor: content, tickets, chats (no keys, deletes, team); viewer: read-only.
const ROLES = { owner: 3, editor: 2, viewer: 1 };
const ROLE_NAMES = Object.keys(ROLES);
const VIEWER_WRITES = new Set(['/logout', '/password', '/2fa/setup', '/2fa/enable', '/2fa/disable']);
function role(min) {
  return (req, res, next) => (ROLES[req.admin.role] >= ROLES[min] ? next()
    : res.status(403).json({ error: min === 'owner' ? 'Bu əməliyyat yalnız sahib (owner) üçündür' : 'Rolunuz bu əməliyyata icazə vermir' }));
}

async function siteParam(req, res) {
  const id = Number(req.params.id);
  const site = Number.isInteger(id) ? await sites.byId(id, req.admin.acct) : null;
  if (!site) { res.status(404).json({ error: 'Sayt tapılmadı' }); return null; }
  return site;
}

router.use(apiLimiter, sameOrigin);
router.use((req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });


async function startSession(req, res, admin) {
  const sid = randomToken(32);
  const csrf = randomToken(24);
  const ttl = config.limits.adminSessionTtlSec;
  await db.run('DELETE FROM admin_sessions WHERE expires_at < ?', db.now());
  await db.run('INSERT INTO admin_sessions (id_hash, admin_id, csrf, expires_at) VALUES (?, ?, ?, ?)', sha256(sid), admin.id, csrf, db.now() + ttl);
  setSessionCookie(res, sid, ttl);
  req.admin = { id: admin.id };
  res.json({ email: admin.email, csrf, role: admin.role || 'owner', totp: !!admin.totp_enabled });
}

// ---------- first-run setup (only while no admin exists, only with SETUP_TOKEN) ----------
async function needsSetup() {
  if (!config.setupToken) return false;
  return !(await db.one('SELECT id FROM admins LIMIT 1'));
}
router.get('/setup', async (req, res) => res.json({ needsSetup: await needsSetup() }));
router.post('/setup', loginLimiter, async (req, res) => {
  const token = typeof req.body?.token === 'string' ? req.body.token.slice(0, 200) : '';
  const keys = [failKey('ip', req.ip)];
  if (await isLocked(keys)) return res.status(429).json({ error: 'Çox uğursuz cəhd. Bir müddət sonra yenidən yoxlayın.' });
  if (!(await needsSetup())) return res.status(404).json({ error: 'Quraşdırma artıq tamamlanıb' });
  if (!safeEqual(token, config.setupToken)) {
    await recordFailure(keys);
    await audit(req, 'setup_failed');
    return res.status(401).json({ error: 'Quraşdırma kodu yanlışdır' });
  }
  const email = cleanText(req.body?.email, 254).toLowerCase();
  const password = typeof req.body?.password === 'string' ? req.body.password.slice(0, 256) : '';
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return res.status(400).json({ error: 'E-poçt yanlışdır' });
  const probs = passwordProblems(password);
  if (probs.length) return res.status(400).json({ error: probs.join(' ') });
  // Atomic: only succeeds while the admins table is still empty.
  const r = await db.run(`INSERT INTO admins (email, pass_hash, created_at)
    SELECT ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM admins) RETURNING id, email`, email, hashPassword(password), db.now());
  if (!r.rows.length) return res.status(404).json({ error: 'Quraşdırma artıq tamamlanıb' });
  await startSession(req, res, r.rows[0]);
  await audit(req, 'setup_admin_created', email);
});

// ---------- auth ----------
router.post('/login', loginLimiter, async (req, res) => {
  const email = cleanText(req.body?.email, 254).toLowerCase();
  const password = typeof req.body?.password === 'string' ? req.body.password.slice(0, 256) : '';
  const keys = [failKey('ipEmail', req.ip + '|' + email), failKey('ip', req.ip), failKey('email', email)];
  if (await isLocked(keys)) return res.status(429).json({ error: 'Çox uğursuz cəhd. Bir müddət sonra yenidən yoxlayın.' });

  const admin = (await db.one('SELECT * FROM admins WHERE email = ?', email));
  const ok = verifyPassword(password, admin ? admin.pass_hash : DUMMY_HASH) && !!admin;
  if (!ok) {
    await recordFailure(keys);
    await audit(req, 'login_failed', email);
    return res.status(401).json({ error: 'E-poçt və ya şifrə yanlışdır' });
  }
  if (admin.totp_enabled) {
    const code = typeof req.body?.code === 'string' ? req.body.code.slice(0, 12) : '';
    if (!code) return res.status(401).json({ error: 'Autentifikator tətbiqindəki 6 rəqəmli kodu daxil edin', need2fa: true });
    const totpKey = failKey('totp', admin.id);
    if (await isLocked([totpKey])) return res.status(429).json({ error: 'Çox yanlış kod. 1 saat sonra yenidən yoxlayın.', need2fa: true });
    let ctr = 0;
    try { ctr = totp.verify(totp.decrypt(admin.totp_secret), code, admin.totp_last); } catch { ctr = 0; }
    // Atomic: the same code cannot be used twice, even by two parallel requests.
    const used = ctr ? await db.run('UPDATE admins SET totp_last = ? WHERE id = ? AND totp_last < ?', ctr, admin.id, ctr) : { changes: 0 };
    if (!used.changes) {
      await recordFailure([...keys, totpKey]);
      await audit(req, 'login_2fa_failed', email);
      return res.status(401).json({ error: 'İki mərhələli kod yanlışdır', need2fa: true });
    }
  }
  await db.run('DELETE FROM login_failures WHERE key = ?', keys[0]);

  await startSession(req, res, admin);
  await audit(req, 'login', email);
});

router.post('/logout', requireAdmin, async (req, res) => {
  (await db.run('DELETE FROM admin_sessions WHERE id_hash = ?', req.admin.sessionHash));
  res.clearCookie(COOKIE, { path: '/' });
  res.json({ ok: true });
});

router.get('/me', requireAdmin, async (req, res) => res.json({ email: req.admin.email, csrf: req.admin.csrf, role: req.admin.role, totp: req.admin.totp }));

router.post('/password', requireAdmin, async (req, res) => {
  const { current, next: nw } = req.body || {};
  const row = (await db.one('SELECT pass_hash FROM admins WHERE id = ?', req.admin.id));
  if (!verifyPassword(String(current || ''), row.pass_hash)) return res.status(400).json({ error: 'Cari şifrə yanlışdır' });
  const probs = passwordProblems(nw);
  if (probs.length) return res.status(400).json({ error: probs.join(' ') });
  (await db.run('UPDATE admins SET pass_hash = ? WHERE id = ?', hashPassword(nw), req.admin.id));
  (await db.run('DELETE FROM admin_sessions WHERE admin_id = ? AND id_hash != ?', req.admin.id, req.admin.sessionHash));
  await audit(req, 'password_changed');
  res.json({ ok: true });
});

// ---------- sites ----------
router.get('/sites', requireAdmin, async (req, res) => {
  const rows = (await db.all('SELECT * FROM sites WHERE admin_id = ? ORDER BY id DESC', req.admin.acct));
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
    if (s.handoffUrl !== undefined) next.handoffUrl = cleanText(s.handoffUrl, 500);
    if (s.webhookSecret !== undefined && s.webhookSecret !== '••••••') next.webhookSecret = cleanText(s.webhookSecret, 200);
    if (s.workingHours !== undefined) next.workingHours = hours.normalize(s.workingHours, errors);
    out.settings = next;
  }
  if (body.faq !== undefined) {
    const list = Array.isArray(body.faq) ? body.faq : [];
    if (list.length > 300) errors.push('Maksimum 300 sual-cavab');
    const faq = [];
    for (const f of list.slice(0, 300)) {
      const q = cleanText(f && f.q, 300), a = cleanText(f && f.a, 3000);
      if (q && a) faq.push({ q, a });
      else if (q || a) errors.push(`Sual və cavab hər ikisi doldurulmalıdır: "${(q || a).slice(0, 60)}"`);
    }
    out.faq = JSON.stringify(faq);
  }
  return { errors, out };
}

router.post('/sites', requireAdmin, role('owner'), async (req, res) => {
  const { errors, out } = validateSiteInput({ name: '', ...req.body, settings: req.body?.settings || {} }, null);
  if (out.settings?.webhookUrl) {
    try { await assertPublicHttpsUrl(out.settings.webhookUrl); } catch (e) { errors.push(e.message); }
  }
  if (errors.length) return res.status(400).json({ error: errors.join('; ') });
  const count = (await db.one('SELECT COUNT(*) AS n FROM sites WHERE admin_id = ?', req.admin.acct)).n;
  if (count >= 50) return res.status(400).json({ error: 'Maksimum 50 sayt' });

  const secret = newSecretKey();
  const t = db.now();
  const info = (await db.run(`INSERT INTO sites (admin_id, name, public_key, secret_key_hash, allowed_origins, business_info, knowledge, settings, daily_token_limit, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`, req.admin.acct, out.name, newPublicKey(), sha256(secret), out.allowed_origins || '[]',
    out.business_info || '', out.knowledge || '', JSON.stringify(out.settings), out.daily_token_limit || 200000, t, t));
  await audit(req, 'site_created', out.name);
  const site = await sites.byId(Number(info.rows[0].id), req.admin.acct);
  res.status(201).json({ site: sites.adminView(site), secret_key: secret });
});

router.get('/sites/:id', requireAdmin, async (req, res) => {
  const site = await siteParam(req, res); if (!site) return;
  res.json({ site: { ...sites.adminView(site), usage_today: await sites.usageToday(site.id) } });
});

const OWNER_SETTINGS = ['notifyTelegramChatId', 'notifyEmail', 'webhookUrl', 'webhookSecret', 'handoffUrl'];
router.put('/sites/:id', requireAdmin, role('editor'), async (req, res) => {
  const site = await siteParam(req, res); if (!site) return;
  const { errors, out } = validateSiteInput(req.body || {}, site);
  if (errors.length) return res.status(400).json({ error: errors.join('; ') });
  // Editors may change content only. Where data goes (notifications, webhook), who may embed the widget,
  // on/off and the cost limit are owner-only. Unchanged values (the form sends everything) are fine.
  if (ROLES[req.admin.role] < ROLES.owner) {
    const changed = [];
    if (out.allowed_origins !== undefined && out.allowed_origins !== JSON.stringify(site.allowed_origins)) changed.push('icazəli domenlər');
    if (out.active !== undefined && !!out.active !== !!site.active) changed.push('aktiv');
    if (out.daily_token_limit !== undefined && out.daily_token_limit !== site.daily_token_limit) changed.push('token limiti');
    if (out.settings) for (const k of OWNER_SETTINGS) {
      if ((out.settings[k] || '') !== (site.settings[k] || '')) changed.push(k);
    }
    if (changed.length) return res.status(403).json({ error: 'Bu sahələri yalnız sahib (owner) dəyişə bilər: ' + changed.join(', ') });
  }
  if (out.settings?.webhookUrl && out.settings.webhookUrl !== site.settings.webhookUrl) {
    try { await assertPublicHttpsUrl(out.settings.webhookUrl); } catch (e) { errors.push(e.message); }
  }
  if (out.settings?.handoffUrl && out.settings.handoffUrl !== site.settings.handoffUrl) {
    try { await assertPublicHttpsUrl(out.settings.handoffUrl, 'Operator ötürmə URL'); } catch (e) { errors.push(e.message); }
  }
  if (errors.length) return res.status(400).json({ error: errors.join('; ') });
  const fields = Object.keys(out);
  if (!fields.length) return res.json({ site: sites.adminView(site) });
  const allowed = ['name', 'allowed_origins', 'business_info', 'knowledge', 'daily_token_limit', 'active', 'settings', 'faq'];
  const sets = fields.filter((f) => allowed.includes(f));
  const values = sets.map((f) => (f === 'settings' ? JSON.stringify(out[f]) : out[f]));
  (await db.run(`UPDATE sites SET ${sets.map((f) => `${f} = ?`).join(', ')}, updated_at = ? WHERE id = ? AND admin_id = ?`, ...values, Math.max(db.now(), site.updated_at + 1), site.id, req.admin.acct));
  knowledge.invalidate(site.id);
  await audit(req, 'site_updated', `${site.id}: ${sets.join(',')}`);
  res.json({ site: sites.adminView(await sites.byId(site.id, req.admin.acct)) });
});

router.delete('/sites/:id', requireAdmin, role('owner'), async (req, res) => {
  const site = await siteParam(req, res); if (!site) return;
  (await db.run('DELETE FROM sites WHERE id = ? AND admin_id = ?', site.id, req.admin.acct));
  knowledge.invalidate(site.id);
  await audit(req, 'site_deleted', `${site.id}: ${site.name}`);
  res.json({ ok: true });
});

router.post('/sites/:id/rotate-secret', requireAdmin, role('owner'), async (req, res) => {
  const site = await siteParam(req, res); if (!site) return;
  const secret = newSecretKey();
  (await db.run('UPDATE sites SET secret_key_hash = ?, updated_at = ? WHERE id = ?', sha256(secret), db.now(), site.id));
  await audit(req, 'secret_rotated', String(site.id));
  res.json({ secret_key: secret });
});

router.post('/sites/:id/rotate-public', requireAdmin, role('owner'), async (req, res) => {
  const site = await siteParam(req, res); if (!site) return;
  const pk = newPublicKey();
  (await db.run('UPDATE sites SET public_key = ?, updated_at = ? WHERE id = ?', pk, db.now(), site.id));
  await audit(req, 'public_rotated', String(site.id));
  res.json({ public_key: pk });
});

router.post('/sites/:id/test-notify', requireAdmin, role('editor'), async (req, res) => {
  const site = await siteParam(req, res); if (!site) return;
  const results = await notifyOwner(site, {
    id: 0, category: 'other', urgency: 'low', summary: 'Bu test bildirişidir. Bildiriş kanalınız düzgün işləyir ✅',
    customer_name: null, customer_contact: null,
  });
  res.json({ results, errors: results.errors || {} });
});

require('./admin-booking')(router, { requireAdmin, role, siteParam, audit });
require('./admin-extra')(router, { requireAdmin, role, siteParam, audit, ROLE_NAMES, failKey, isLocked, recordFailure });

module.exports = router;
