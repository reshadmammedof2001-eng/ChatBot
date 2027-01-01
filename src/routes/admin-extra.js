'use strict';
// Admin panel features: status, Telegram setup helper, 2FA, team & roles, ticket/conversation search,
// archive/delete, ticket notes & replies, unanswered questions, statistics, CSV export, test chat,
// website import and GDPR deletion. Mounted on the admin router (requireAdmin + same-origin + CSRF apply).
const { rateLimit } = require('../ratelimit');
const { config } = require('../config');
const db = require('../db');
const sites = require('../sites');
const bot = require('../bot');
const whatsapp = require('../whatsapp');
const totp = require('../totp');
const { toCsv } = require('../csv');
const { importSite } = require('../importer');
const { sendEmail, telegramApi } = require('../notify');
const { cleanText, verifyPassword, hashPassword, passwordProblems, randomToken, hmac } = require('../security');

const EMAIL_RE = /^[^\s@<>,;"]+@[^\s@<>,;"]+\.[^\s@<>,;"]+$/;
const CID_RE = /^[A-Za-z0-9:_-]{1,120}$/;

function dayStart(s) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(s || ''))) return null;
  const t = Date.parse(s + 'T00:00:00Z');
  return Number.isNaN(t) ? null : Math.floor(t / 1000);
}
function like(q) { return '%' + String(q).toLowerCase().replace(/[\\%_]/g, (c) => '\\' + c) + '%'; }
const LIKE = "LIKE ? ESCAPE '\\'";
function marks(n) { return Array(n).fill('?').join(', '); }
function dayKey(ts) { return new Date(ts * 1000).toISOString().slice(0, 10); }
function paging(q) {
  const limit = Math.min(Math.max(parseInt(q.limit, 10) || 100, 1), 500);
  const offset = Math.min(Math.max(parseInt(q.offset, 10) || 0, 0), 100000);
  return { limit, offset };
}

function ticketFilter(site, q) {
  const where = ['t.site_id = ?'];
  const params = [site.id];
  if (['open', 'closed'].includes(q.status)) { where.push('t.status = ?'); params.push(q.status); }
  if (['problem', 'complaint', 'sales_lead', 'callback', 'question', 'other'].includes(q.category)) { where.push('t.category = ?'); params.push(q.category); }
  if (['low', 'normal', 'high'].includes(q.urgency)) { where.push('t.urgency = ?'); params.push(q.urgency); }
  if (q.archived !== 'all') { where.push('t.archived = ?'); params.push(q.archived === '1' ? 1 : 0); }
  const from = dayStart(q.from), to = dayStart(q.to);
  if (from !== null) { where.push('t.created_at >= ?'); params.push(from); }
  if (to !== null) { where.push('t.created_at < ?'); params.push(to + 86400); }
  const text = cleanText(q.q, 200);
  if (text) {
    const l = like(text);
    where.push(`(LOWER(t.summary) ${LIKE} OR LOWER(COALESCE(t.customer_name, '')) ${LIKE} OR LOWER(COALESCE(t.customer_contact, '')) ${LIKE} OR CAST(t.id AS TEXT) = ?)`);
    params.push(l, l, l, text.replace(/^#/, ''));
  }
  return { where: where.join(' AND '), params };
}

function convFilter(site, q) {
  const where = ['c.site_id = ?'];
  const params = [site.id];
  if (['widget', 'whatsapp', 'api', 'test'].includes(q.channel)) { where.push('c.channel = ?'); params.push(q.channel); }
  else where.push("c.channel != 'test'");
  if (/^[a-z]{2}$/.test(q.lang || '')) { where.push('c.lang = ?'); params.push(q.lang); }
  if (q.archived !== 'all') { where.push('c.archived = ?'); params.push(q.archived === '1' ? 1 : 0); }
  const from = dayStart(q.from), to = dayStart(q.to);
  if (from !== null) { where.push('c.last_at >= ?'); params.push(from); }
  if (to !== null) { where.push('c.created_at < ?'); params.push(to + 86400); }
  const text = cleanText(q.q, 200);
  if (text) { where.push(`EXISTS (SELECT 1 FROM messages m WHERE m.conversation_id = c.id AND LOWER(m.content) ${LIKE})`); params.push(like(text)); }
  return { where: where.join(' AND '), params };
}

function idList(raw, kind) {
  if (!Array.isArray(raw)) return [];
  const out = raw.slice(0, 500).map((v) => (kind === 'int' ? Number(v) : String(v)))
    .filter((v) => (kind === 'int' ? Number.isInteger(v) && v > 0 : CID_RE.test(v)));
  return [...new Set(out)];
}

// Non-numeric ids would make Postgres throw (bigint); map them to an id that matches nothing.
const idParam = (v) => { const n = Number(v); return Number.isSafeInteger(n) && n > 0 ? n : 0; };

module.exports = function mount(router, { requireAdmin, role, siteParam, audit, ROLE_NAMES, failKey, isLocked, recordFailure }) {
  // Password / code checks done with an existing session share the per-account 2FA failure counter,
  // so a stolen session cookie cannot be used to guess the password or the code.
  async function guardLocked(req, res) {
    if (await isLocked([failKey('totp', req.admin.id)])) { res.status(429).json({ error: 'Çox yanlış cəhd. 1 saat sonra yenidən yoxlayın.' }); return true; }
    return false;
  }
  const fail = (req) => recordFailure([failKey('totp', req.admin.id)]);
  const importLimiter = rateLimit({ name: 'adm-import', windowMs: 10 * 60_000, limit: 15, standardHeaders: 'draft-7', legacyHeaders: false, message: { error: 'Çox idxal sorğusu. 10 dəqiqə sonra yenidən cəhd edin.' } });
  const testChatLimiter = rateLimit({ name: 'adm-testchat', windowMs: 60_000, limit: 20, standardHeaders: 'draft-7', legacyHeaders: false, message: { error: 'Çox sürətli. Bir az gözləyin.' } });

  // ---------- platform status (notifications, AI provider, daily AI usage) ----------
  router.get('/status', requireAdmin, async (req, res) => {
    // Global AI usage is shown only when this is the only account on the platform; otherwise the
    // account sees its own usage (requests/tokens of its sites), not other tenants' activity.
    const accounts = (await db.one('SELECT COUNT(*) AS n FROM admins WHERE account_id IS NULL')).n;
    const ai = accounts <= 1
      ? ((await db.one('SELECT calls, tokens FROM ai_usage WHERE day = ?', sites.today())) || { calls: 0, tokens: 0 })
      : await db.one('SELECT COALESCE(SUM(u.requests), 0) AS calls, COALESCE(SUM(u.tokens), 0) AS tokens FROM usage u JOIN sites s ON s.id = u.site_id WHERE s.admin_id = ? AND u.day = ?', req.admin.acct, sites.today());
    const base = String(config.openai.baseURL || '');
    res.json({
      role: req.admin.role, email: req.admin.email, totp: req.admin.totp,
      telegram: !!config.telegramBotToken, smtp: !!config.smtp.host, handoffSecret: !!process.env.CHATBOT_WEBHOOK_SECRET,
      provider: /googleapis|gemini/i.test(base) ? 'Gemini' : base ? 'OpenAI-compatible' : 'OpenAI',
      model: config.openai.model, moderation: config.openai.moderationEnabled,
      ai: { calls: Number(ai.calls), tokens: Number(ai.tokens), dailyLimit: accounts <= 1 ? config.aiDailyCallLimit : 0 },
    });
  });

  // ---------- Telegram setup assistant ----------
  router.get('/telegram/info', requireAdmin, async (req, res) => {
    if (!config.telegramBotToken) return res.json({ configured: false });
    try {
      const me = await telegramApi('getMe');
      res.json({ configured: true, username: me.username });
    } catch (e) { res.json({ configured: true, error: e.message }); }
  });
  // Pairing: the platform bot is shared by all accounts, so only chats that sent THIS site's code are shown.
  const pairCode = (site) => 'p' + hmac('tg-pair:' + site.id, 'telegram').replace(/[^A-Za-z0-9]/g, '').slice(0, 10);
  router.get('/sites/:id/telegram/chats', requireAdmin, role('owner'), async (req, res) => {
    const site = await siteParam(req, res); if (!site) return;
    const code = pairCode(site);
    try {
      const updates = await telegramApi('getUpdates', { limit: 100, timeout: 0, allowed_updates: ['message', 'channel_post'] });
      const chats = new Map();
      for (const u of updates || []) {
        const m = u.message || u.channel_post || {};
        const c = m.chat;
        if (c && c.id && typeof m.text === 'string' && m.text.includes(code)) {
          chats.set(c.id, { id: String(c.id), type: c.type, name: cleanText(c.title || [c.first_name, c.last_name].filter(Boolean).join(' ') || c.username || '', 100) });
        }
      }
      res.json({ code, chats: [...chats.values()].reverse() });
    } catch (e) { res.status(400).json({ error: e.message, code }); }
  });

  // ---------- two-factor authentication (TOTP) ----------
  router.post('/2fa/setup', requireAdmin, async (req, res) => {
    if (req.admin.totp) return res.status(400).json({ error: 'İki mərhələli giriş artıq aktivdir' });
    if (await guardLocked(req, res)) return;
    const pw = await db.one('SELECT pass_hash FROM admins WHERE id = ?', req.admin.id);
    if (!verifyPassword(String(req.body?.password || '').slice(0, 256), pw.pass_hash)) { await fail(req); return res.status(400).json({ error: 'Cari şifrə yanlışdır' }); }
    const secret = totp.newSecret();
    await db.run('UPDATE admins SET totp_secret = ? WHERE id = ?', totp.encrypt(secret), req.admin.id);
    res.json({ secret: secret.replace(/(.{4})/g, '$1 ').trim(), uri: totp.otpauthUri(secret, req.admin.email) });
  });
  router.post('/2fa/enable', requireAdmin, async (req, res) => {
    const row = await db.one('SELECT totp_secret, totp_last, totp_enabled FROM admins WHERE id = ?', req.admin.id);
    if (row.totp_enabled) return res.status(400).json({ error: 'Artıq aktivdir' });
    if (!row.totp_secret) return res.status(400).json({ error: 'Əvvəlcə "Quraşdır" düyməsini basın' });
    let ctr = 0;
    try { ctr = totp.verify(totp.decrypt(row.totp_secret), req.body?.code, row.totp_last); } catch { ctr = 0; }
    if (!ctr) return res.status(400).json({ error: 'Kod yanlışdır. Telefonun saatının dəqiq olduğunu yoxlayın.' });
    await db.run('UPDATE admins SET totp_enabled = 1, totp_last = ? WHERE id = ?', ctr, req.admin.id);
    await db.run('DELETE FROM admin_sessions WHERE admin_id = ? AND id_hash != ?', req.admin.id, req.admin.sessionHash);
    await audit(req, '2fa_enabled');
    res.json({ ok: true });
  });
  router.post('/2fa/disable', requireAdmin, async (req, res) => {
    const row = await db.one('SELECT pass_hash, totp_secret, totp_last, totp_enabled FROM admins WHERE id = ?', req.admin.id);
    if (!row.totp_enabled) return res.status(400).json({ error: 'İki mərhələli giriş aktiv deyil' });
    if (await guardLocked(req, res)) return;
    if (!verifyPassword(String(req.body?.password || '').slice(0, 256), row.pass_hash)) { await fail(req); return res.status(400).json({ error: 'Şifrə yanlışdır' }); }
    let ctr = 0;
    try { ctr = totp.verify(totp.decrypt(row.totp_secret), req.body?.code, row.totp_last); } catch { ctr = 0; }
    if (!ctr) { await fail(req); return res.status(400).json({ error: 'Kod yanlışdır' }); }
    await db.run('UPDATE admins SET totp_enabled = 0, totp_secret = NULL, totp_last = ? WHERE id = ?', ctr, req.admin.id);
    await audit(req, '2fa_disabled');
    res.json({ ok: true });
  });

  // ---------- team & roles ----------
  router.get('/team', requireAdmin, role('owner'), async (req, res) => {
    const rows = await db.all('SELECT id, email, role, totp_enabled, account_id, created_at FROM admins WHERE id = ? OR account_id = ? ORDER BY id', req.admin.acct, req.admin.acct);
    res.json({ members: rows.map((r) => ({ ...r, primary: !r.account_id, totp_enabled: !!r.totp_enabled, me: r.id === req.admin.id })) });
  });
  router.post('/team', requireAdmin, role('owner'), async (req, res) => {
    const email = cleanText(req.body?.email, 254).toLowerCase();
    const r = String(req.body?.role || '');
    const password = typeof req.body?.password === 'string' ? req.body.password.slice(0, 256) : '';
    if (!EMAIL_RE.test(email)) return res.status(400).json({ error: 'E-poçt yanlışdır' });
    if (!ROLE_NAMES.includes(r)) return res.status(400).json({ error: 'Rol: owner, editor və ya viewer' });
    const probs = passwordProblems(password);
    if (probs.length) return res.status(400).json({ error: probs.join(' ') });
    const n = (await db.one('SELECT COUNT(*) AS n FROM admins WHERE account_id = ?', req.admin.acct)).n;
    if (n >= 20) return res.status(400).json({ error: 'Maksimum 20 komanda üzvü' });
    if (await db.one('SELECT id FROM admins WHERE email = ?', email)) return res.status(400).json({ error: 'Bu e-poçtla üzv əlavə etmək mümkün olmadı' });
    const ins = await db.run('INSERT INTO admins (email, pass_hash, created_at, account_id, role) VALUES (?, ?, ?, ?, ?) RETURNING id', email, hashPassword(password), db.now(), req.admin.acct, r);
    await audit(req, 'team_added', `${email} (${r})`);
    res.status(201).json({ id: Number(ins.rows[0].id) });
  });
  async function member(req, res) {
    const id = Number(req.params.mid);
    const m = Number.isInteger(id) ? await db.one('SELECT id, email, role FROM admins WHERE id = ? AND account_id = ?', id, req.admin.acct) : null;
    if (!m) { res.status(404).json({ error: 'Üzv tapılmadı (əsas sahibi dəyişmək olmaz)' }); return null; }
    if (m.id === req.admin.id) { res.status(400).json({ error: 'Öz rolunuzu dəyişə və ya özünüzü silə bilməzsiniz' }); return null; }
    return m;
  }
  router.patch('/team/:mid', requireAdmin, role('owner'), async (req, res) => {
    const m = await member(req, res); if (!m) return;
    const r = String(req.body?.role || '');
    if (!ROLE_NAMES.includes(r)) return res.status(400).json({ error: 'Rol: owner, editor və ya viewer' });
    await db.run('UPDATE admins SET role = ? WHERE id = ?', r, m.id);
    await audit(req, 'team_role', `${m.email}: ${m.role} → ${r}`);
    res.json({ ok: true });
  });
  router.delete('/team/:mid', requireAdmin, role('owner'), async (req, res) => {
    const m = await member(req, res); if (!m) return;
    await db.run('DELETE FROM admins WHERE id = ?', m.id);
    await audit(req, 'team_removed', m.email);
    res.json({ ok: true });
  });

  // ---------- tickets ----------
  router.get('/sites/:id/tickets', requireAdmin, async (req, res) => {
    const site = await siteParam(req, res); if (!site) return;
    const { where, params } = ticketFilter(site, req.query);
    const { limit, offset } = paging(req.query);
    const rows = await db.all(`SELECT t.*, (SELECT COUNT(*) FROM ticket_notes n WHERE n.ticket_id = t.id) AS notes_count
      FROM tickets t WHERE ${where} ORDER BY t.id DESC LIMIT ? OFFSET ?`, ...params, limit, offset);
    const total = (await db.one(`SELECT COUNT(*) AS n FROM tickets t WHERE ${where}`, ...params)).n;
    res.json({ tickets: rows, total });
  });

  async function ticketParam(req, res, site) {
    const t = await db.one('SELECT * FROM tickets WHERE id = ? AND site_id = ?', idParam(req.params.tid), site.id);
    if (!t) res.status(404).json({ error: 'Bilet tapılmadı' });
    return t;
  }

  router.get('/sites/:id/tickets/:tid', requireAdmin, async (req, res) => {
    const site = await siteParam(req, res); if (!site) return;
    const t = await ticketParam(req, res, site); if (!t) return;
    const notes = await db.all('SELECT id, author, kind, body, delivery, created_at FROM ticket_notes WHERE ticket_id = ? ORDER BY id', t.id);
    const conv = t.conversation_id ? await db.one('SELECT id FROM conversations WHERE id = ? AND site_id = ?', t.conversation_id, site.id) : null;
    const messages = conv ? await db.all('SELECT role, content, created_at FROM messages WHERE conversation_id = ? ORDER BY id LIMIT 200', conv.id) : [];
    res.json({ ticket: t, notes: notes.map((n) => ({ ...n, delivery: n.delivery ? JSON.parse(n.delivery) : null })), messages, can_email: !!(config.smtp.host && EMAIL_RE.test(t.customer_contact || '')) });
  });

  router.patch('/sites/:id/tickets/:tid', requireAdmin, role('editor'), async (req, res) => {
    const site = await siteParam(req, res); if (!site) return;
    const { status, archived } = req.body || {};
    if (status === undefined && archived === undefined) return res.status(400).json({ error: 'status: open|closed' });
    if (status !== undefined && !['open', 'closed'].includes(status)) return res.status(400).json({ error: 'status: open|closed' });
    const sets = [], vals = [];
    if (status !== undefined) { sets.push('status = ?'); vals.push(status); }
    if (archived !== undefined) { sets.push('archived = ?'); vals.push(archived ? 1 : 0); }
    const r = await db.run(`UPDATE tickets SET ${sets.join(', ')} WHERE id = ? AND site_id = ?`, ...vals, idParam(req.params.tid), site.id);
    if (!r.changes) return res.status(404).json({ error: 'Bilet tapılmadı' });
    res.json({ ok: true });
  });

  router.delete('/sites/:id/tickets/:tid', requireAdmin, role('owner'), async (req, res) => {
    const site = await siteParam(req, res); if (!site) return;
    const r = await db.run('DELETE FROM tickets WHERE id = ? AND site_id = ?', idParam(req.params.tid), site.id);
    if (!r.changes) return res.status(404).json({ error: 'Bilet tapılmadı' });
    await audit(req, 'ticket_deleted', `${site.id}#${req.params.tid}`);
    res.json({ ok: true });
  });

  router.post('/sites/:id/tickets/bulk', requireAdmin, role('editor'), async (req, res) => {
    const site = await siteParam(req, res); if (!site) return;
    const ids = idList(req.body?.ids, 'int');
    const action = req.body?.action;
    if (!ids.length) return res.status(400).json({ error: 'Heç nə seçilməyib' });
    const sql = {
      close: "UPDATE tickets SET status = 'closed'", open: "UPDATE tickets SET status = 'open'",
      archive: 'UPDATE tickets SET archived = 1', unarchive: 'UPDATE tickets SET archived = 0', delete: 'DELETE FROM tickets',
    }[action];
    if (!sql) return res.status(400).json({ error: 'action: close|open|archive|unarchive|delete' });
    if (action === 'delete' && req.admin.role !== 'owner') return res.status(403).json({ error: 'Silmək yalnız sahib (owner) üçündür' });
    const r = await db.run(`${sql} WHERE site_id = ? AND id IN (${marks(ids.length)})`, site.id, ...ids);
    if (action === 'delete') await audit(req, 'tickets_deleted', `${site.id}: ${ids.join(',')}`.slice(0, 500));
    res.json({ ok: true, changed: r.changes });
  });

  // Internal note, or a reply to the customer (into the chat history and, if possible, by e-mail).
  router.post('/sites/:id/tickets/:tid/notes', requireAdmin, role('editor'), async (req, res) => {
    const site = await siteParam(req, res); if (!site) return;
    const t = await ticketParam(req, res, site); if (!t) return;
    const kind = req.body?.kind === 'reply' ? 'reply' : 'note';
    const body = cleanText(req.body?.body, 4000);
    if (!body) return res.status(400).json({ error: 'Mətn boşdur' });
    let delivery = null;
    if (kind === 'reply') {
      delivery = { chat: 'skipped', email: 'skipped' };
      const conv = t.conversation_id ? await db.one('SELECT * FROM conversations WHERE id = ? AND site_id = ?', t.conversation_id, site.id) : null;
      if (conv?.channel === 'whatsapp') {
        try { await whatsapp.operatorReply(site, conv, body); delivery.chat = 'sent'; } catch (e) {
          if (!(e instanceof whatsapp.WhatsAppError)) throw e;
          return res.status(400).json({ error: e.message });
        }
      } else if (conv) { await bot.saveMessage(conv.id, 'assistant', '👤 ' + body); delivery.chat = 'saved'; }
      if (EMAIL_RE.test(t.customer_contact || '')) {
        try {
          delivery.email = await sendEmail(t.customer_contact, `${site.name}: müraciətinizə cavab (#${t.id})`,
            `${body}\n\n—\n${site.name}\n(Bu, saytdakı chat vasitəsilə göndərdiyiniz müraciətə cavabdır.)`);
        } catch (e) { delivery.email = 'error'; console.error('[reply email]', e.message); }
      }
    }
    await db.run('INSERT INTO ticket_notes (ticket_id, author, kind, body, delivery, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      t.id, req.admin.email, kind, body, delivery ? JSON.stringify(delivery) : null, db.now());
    if (kind === 'reply') await audit(req, 'ticket_reply', `${site.id}#${t.id}`);
    res.status(201).json({ ok: true, delivery });
  });

  // ---------- conversations ----------
  router.get('/sites/:id/conversations', requireAdmin, async (req, res) => {
    const site = await siteParam(req, res); if (!site) return;
    const { where, params } = convFilter(site, req.query);
    const { limit, offset } = paging(req.query);
    const rows = await db.all(`SELECT c.id, c.channel, c.origin, c.bot_paused_until, c.lang, c.archived, c.message_count, c.created_at, c.last_at,
        (SELECT m.content FROM messages m WHERE m.conversation_id = c.id AND m.role = 'user' ORDER BY m.id LIMIT 1) AS preview,
        (SELECT COUNT(*) FROM tickets t WHERE t.conversation_id = c.id) AS tickets
      FROM conversations c WHERE ${where} ORDER BY c.last_at DESC LIMIT ? OFFSET ?`, ...params, limit, offset);
    const total = (await db.one(`SELECT COUNT(*) AS n FROM conversations c WHERE ${where}`, ...params)).n;
    res.json({ conversations: rows.map((r) => ({ ...r, preview: r.preview ? String(r.preview).slice(0, 140) : '' })), total });
  });

  router.get('/sites/:id/conversations/:cid/messages', requireAdmin, async (req, res) => {
    const site = await siteParam(req, res); if (!site) return;
    const conv = (await db.one('SELECT id, bot_paused_until FROM conversations WHERE id = ? AND site_id = ?', String(req.params.cid).slice(0, 120), site.id));
    if (!conv) return res.status(404).json({ error: 'Tapılmadı' });
    const msgs = (await db.all('SELECT role, content, created_at FROM messages WHERE conversation_id = ? ORDER BY id', conv.id));
    res.json({ messages: msgs, bot_paused_until: conv.bot_paused_until });
  });

  router.delete('/sites/:id/conversations/:cid', requireAdmin, role('owner'), async (req, res) => {
    const site = await siteParam(req, res); if (!site) return;
    const cid = String(req.params.cid).slice(0, 120);
    const r = await db.run('DELETE FROM conversations WHERE id = ? AND site_id = ?', cid, site.id);
    if (!r.changes) return res.status(404).json({ error: 'Tapılmadı' });
    await db.run('DELETE FROM unanswered WHERE conversation_id = ? AND site_id = ?', cid, site.id);
    await audit(req, 'conversation_deleted', `${site.id}: ${cid}`);
    res.json({ ok: true });
  });

  router.post('/sites/:id/conversations/bulk', requireAdmin, role('editor'), async (req, res) => {
    const site = await siteParam(req, res); if (!site) return;
    const ids = idList(req.body?.ids, 'str');
    const action = req.body?.action;
    if (!ids.length) return res.status(400).json({ error: 'Heç nə seçilməyib' });
    const sql = { archive: 'UPDATE conversations SET archived = 1', unarchive: 'UPDATE conversations SET archived = 0', delete: 'DELETE FROM conversations' }[action];
    if (!sql) return res.status(400).json({ error: 'action: archive|unarchive|delete' });
    if (action === 'delete' && req.admin.role !== 'owner') return res.status(403).json({ error: 'Silmək yalnız sahib (owner) üçündür' });
    const r = await db.run(`${sql} WHERE site_id = ? AND id IN (${marks(ids.length)})`, site.id, ...ids);
    if (action === 'delete') {
      await db.run(`DELETE FROM unanswered WHERE site_id = ? AND conversation_id IN (${marks(ids.length)})`, site.id, ...ids);
      await audit(req, 'conversations_deleted', `${site.id}: ${ids.length}`);
    }
    res.json({ ok: true, changed: r.changes });
  });

  // GDPR / personal-data erasure: every ticket and conversation that contains this e-mail or phone.
  router.post('/sites/:id/gdpr-delete', requireAdmin, role('owner'), async (req, res) => {
    const site = await siteParam(req, res); if (!site) return;
    const contact = cleanText(req.body?.contact, 200);
    if (contact.length < 5) return res.status(400).json({ error: 'E-poçt və ya telefon daxil edin (ən azı 5 simvol)' });
    const l = like(contact);
    const convs = await db.all(`SELECT DISTINCT c.id FROM conversations c WHERE c.site_id = ? AND (
        LOWER(COALESCE(c.origin, '')) ${LIKE}
        OR EXISTS (SELECT 1 FROM appointments a WHERE a.conversation_id = c.id AND LOWER(a.customer_phone) ${LIKE})
        OR EXISTS (SELECT 1 FROM messages m WHERE m.conversation_id = c.id AND LOWER(m.content) ${LIKE})
        OR EXISTS (SELECT 1 FROM tickets t WHERE t.conversation_id = c.id AND LOWER(COALESCE(t.customer_contact, '')) ${LIKE}))`, site.id, l, l, l, l);
    const ids = convs.map((c) => c.id);
    let tickets = (await db.run(`DELETE FROM tickets WHERE site_id = ? AND (LOWER(COALESCE(customer_contact, '')) ${LIKE} OR LOWER(summary) ${LIKE})`, site.id, l, l)).changes;
    let appointments = (await db.run(`DELETE FROM appointments WHERE site_id = ? AND LOWER(customer_phone) ${LIKE}`, site.id, l)).changes;
    let conversations = 0;
    for (let i = 0; i < ids.length; i += 200) {
      const part = ids.slice(i, i + 200);
      tickets += (await db.run(`DELETE FROM tickets WHERE site_id = ? AND conversation_id IN (${marks(part.length)})`, site.id, ...part)).changes;
      appointments += (await db.run(`DELETE FROM appointments WHERE site_id = ? AND conversation_id IN (${marks(part.length)})`, site.id, ...part)).changes;
      await db.run(`DELETE FROM unanswered WHERE site_id = ? AND conversation_id IN (${marks(part.length)})`, site.id, ...part);
      conversations += (await db.run(`DELETE FROM conversations WHERE site_id = ? AND id IN (${marks(part.length)})`, site.id, ...part)).changes;
    }
    await audit(req, 'gdpr_delete', `${site.id}: ${conversations} conv, ${tickets} tickets`);
    res.json({ ok: true, conversations, tickets, appointments });
  });

  // ---------- unanswered questions ----------
  router.get('/sites/:id/unanswered', requireAdmin, async (req, res) => {
    const site = await siteParam(req, res); if (!site) return;
    const st = req.query.status === 'resolved' ? 1 : req.query.status === 'all' ? null : 0;
    const rows = await db.all(`SELECT id, conversation_id, question, resolved, created_at FROM unanswered WHERE site_id = ? ${st === null ? '' : 'AND resolved = ?'}
      ORDER BY id DESC LIMIT 500`, ...(st === null ? [site.id] : [site.id, st]));
    res.json({ questions: rows });
  });
  router.patch('/sites/:id/unanswered/:uid', requireAdmin, role('editor'), async (req, res) => {
    const site = await siteParam(req, res); if (!site) return;
    const r = await db.run('UPDATE unanswered SET resolved = ? WHERE id = ? AND site_id = ?', req.body?.resolved ? 1 : 0, idParam(req.params.uid), site.id);
    if (!r.changes) return res.status(404).json({ error: 'Tapılmadı' });
    res.json({ ok: true });
  });
  router.delete('/sites/:id/unanswered/:uid', requireAdmin, role('editor'), async (req, res) => {
    const site = await siteParam(req, res); if (!site) return;
    const r = await db.run('DELETE FROM unanswered WHERE id = ? AND site_id = ?', idParam(req.params.uid), site.id);
    if (!r.changes) return res.status(404).json({ error: 'Tapılmadı' });
    res.json({ ok: true });
  });

  // ---------- statistics ----------
  router.get('/sites/:id/stats', requireAdmin, async (req, res) => {
    const site = await siteParam(req, res); if (!site) return;
    const days = Math.min(Math.max(parseInt(req.query.days, 10) || 30, 1), 90);
    const todayStart = dayStart(sites.today());
    const since = todayStart - (days - 1) * 86400;
    const convs = await db.all("SELECT created_at, lang, channel FROM conversations WHERE site_id = ? AND created_at >= ? AND channel != 'test' LIMIT 50000", site.id, since);
    const msgs = await db.all(`SELECT m.content, m.created_at FROM messages m JOIN conversations c ON c.id = m.conversation_id
      WHERE c.site_id = ? AND c.channel != 'test' AND m.role = 'user' AND m.created_at >= ? ORDER BY m.id DESC LIMIT 20000`, site.id, since);
    const tickets = await db.all("SELECT t.created_at, t.status, t.category FROM tickets t LEFT JOIN conversations c ON c.id = t.conversation_id WHERE t.site_id = ? AND t.created_at >= ? AND COALESCE(c.channel, '') != 'test'", site.id, since);
    const usage = await db.all('SELECT day, tokens, requests FROM usage WHERE site_id = ? AND day >= ?', site.id, dayKey(since));
    const unanswered = (await db.one('SELECT COUNT(*) AS n FROM unanswered WHERE site_id = ? AND resolved = 0', site.id)).n;
    const openTickets = (await db.one("SELECT COUNT(*) AS n FROM tickets WHERE site_id = ? AND status = 'open' AND archived = 0", site.id)).n;

    const daily = [];
    const byDay = new Map();
    for (let i = 0; i < days; i++) {
      const d = { day: dayKey(since + i * 86400), conversations: 0, messages: 0, tickets: 0, tokens: 0 };
      daily.push(d); byDay.set(d.day, d);
    }
    const count = (map, k) => map.set(k, (map.get(k) || 0) + 1);
    const langs = new Map(), channels = new Map(), categories = new Map();
    for (const c of convs) { const d = byDay.get(dayKey(c.created_at)); if (d) d.conversations++; count(langs, c.lang || '?'); count(channels, c.channel); }
    for (const m of msgs) { const d = byDay.get(dayKey(m.created_at)); if (d) d.messages++; }
    for (const t of tickets) { const d = byDay.get(dayKey(t.created_at)); if (d) d.tickets++; count(categories, t.category); }
    for (const u of usage) { const d = byDay.get(u.day); if (d) d.tokens = u.tokens; }

    // Most frequent questions: normalised user messages (punctuation/case ignored).
    const freq = new Map();
    for (const m of msgs) {
      const text = String(m.content).trim();
      const norm = text.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, ' ').replace(/\s+/g, ' ').trim();
      if (norm.length < 3 || norm.length > 160) continue;
      const e = freq.get(norm) || { text: text.slice(0, 160), n: 0 };
      e.n++; freq.set(norm, e);
    }
    const top = [...freq.values()].filter((e) => e.n > 1).sort((a, b) => b.n - a.n).slice(0, 10);
    const toObj = (m) => Object.fromEntries([...m.entries()].sort((a, b) => b[1] - a[1]));
    res.json({
      days, daily, langs: toObj(langs), channels: toObj(channels), categories: toObj(categories), top,
      totals: { conversations: convs.length, messages: msgs.length, tickets: tickets.length, openTickets, unanswered, tokens: usage.reduce((s, u) => s + u.tokens, 0) },
    });
  });

  // ---------- CSV export ----------
  router.get('/sites/:id/export/:kind', requireAdmin, async (req, res) => {
    const site = await siteParam(req, res); if (!site) return;
    const fmt = (ts) => (ts ? new Date(ts * 1000).toISOString().replace('T', ' ').slice(0, 19) : '');
    let csv;
    if (req.params.kind === 'tickets') {
      const { where, params } = ticketFilter(site, { archived: 'all', ...req.query });
      const rows = await db.all(`SELECT t.* FROM tickets t WHERE ${where} ORDER BY t.id DESC LIMIT 20000`, ...params);
      csv = toCsv(rows, [['id', 'ID'], [(r) => fmt(r.created_at), 'Tarix (UTC)'], ['category', 'Növ'], ['urgency', 'Təcililik'], ['status', 'Status'],
        [(r) => (r.archived ? 'bəli' : ''), 'Arxiv'], ['customer_name', 'Ad'], ['customer_contact', 'Əlaqə'], ['summary', 'Xülasə'], ['conversation_id', 'Söhbət ID']]);
    } else if (req.params.kind === 'conversations') {
      const { where, params } = convFilter(site, { archived: 'all', ...req.query });
      const rows = await db.all(`SELECT c.id AS cid, c.channel, c.lang, c.origin, m.role, m.content, m.created_at FROM conversations c
        JOIN messages m ON m.conversation_id = c.id WHERE ${where} ORDER BY c.last_at DESC, m.id LIMIT 50000`, ...params);
      csv = toCsv(rows, [['cid', 'Söhbət ID'], [(r) => fmt(r.created_at), 'Tarix (UTC)'], ['channel', 'Kanal'], ['lang', 'Dil'], ['origin', 'Mənbə'],
        [(r) => (r.role === 'user' ? 'Müştəri' : 'Bot'), 'Kim'], ['content', 'Mesaj']]);
    } else if (req.params.kind === 'unanswered') {
      const rows = await db.all('SELECT * FROM unanswered WHERE site_id = ? ORDER BY id DESC LIMIT 20000', site.id);
      csv = toCsv(rows, [[(r) => fmt(r.created_at), 'Tarix (UTC)'], ['question', 'Sual'], [(r) => (r.resolved ? 'həll edilib' : 'açıq'), 'Status'], ['conversation_id', 'Söhbət ID']]);
    } else return res.status(404).json({ error: 'Tapılmadı' });
    await audit(req, 'export', `${site.id}: ${req.params.kind}`);
    res.set({ 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="${req.params.kind}-site${site.id}-${sites.today()}.csv"` });
    res.send(csv);
  });

  // ---------- "test the bot" from the panel (uses the saved settings, not shown in stats) ----------
  router.post('/sites/:id/test-chat', requireAdmin, role('editor'), testChatLimiter, async (req, res) => {
    const site = await siteParam(req, res); if (!site) return;
    const message = req.body?.message;
    if (typeof message !== 'string') return res.status(400).json({ error: 'message is required' });
    let cid = req.body?.conversation_id;
    if (typeof cid !== 'string' || !/^[A-Za-z0-9_-]{8,40}$/.test(cid)) cid = randomToken(12);
    try {
      const out = await bot.chat({ site, conversationId: `t${site.id}:${cid}`, message, channel: 'test', meta: {}, langHint: req.body?.lang, acceptLanguage: req.get('accept-language') });
      res.json({ reply: out.reply, conversation_id: cid, lang: out.lang, ticket_id: out.ticketId });
    } catch (e) {
      if (e instanceof bot.ChatError) return res.status(e.status).json({ error: e.message, code: e.code });
      throw e;
    }
  });

  // ---------- import a website into the knowledge base (returns text; the admin reviews and saves) ----------
  router.post('/sites/:id/import-url', requireAdmin, role('editor'), importLimiter, async (req, res) => {
    const site = await siteParam(req, res); if (!site) return;
    let url = cleanText(req.body?.url, 500);
    if (!url) return res.status(400).json({ error: 'Ünvan daxil edin' });
    if (!/^[a-z]+:\/\//i.test(url)) url = 'https://' + url;
    const maxPages = Math.min(Math.max(parseInt(req.body?.maxPages, 10) || 1, 1), 100);
    try {
      const out = await importSite(url, { maxPages, deadlineMs: 50_000 });
      if (!out.text) return res.status(400).json({ error: 'Səhifədə mətn tapılmadı (sayt JavaScript ilə yüklənirsə, mətni əl ilə köçürün)' });
      await audit(req, 'kb_import', `${site.id}: ${url} (${out.pages.length} səhifə, ${out.source})`);
      res.json(out);
    } catch (e) {
      const code = e.code || e.cause?.code;
      const msg = code === 'EBLOCKED' ? 'Bu ünvan daxili şəbəkəyə aiddir'
        : /fetch failed|ENOTFOUND|ECONNREFUSED|ECONNRESET|certificate/i.test(`${e.message} ${code || ''}`) ? 'Sayta qoşulmaq alınmadı (ünvanı yoxlayın)'
          : e.message || 'Səhifə açılmadı';
      res.status(400).json({ error: msg });
    }
  });
};
