'use strict';
// WhatsApp Business (Meta Cloud API) channel.
// One Meta app serves the whole platform (WHATSAPP_APP_SECRET, WHATSAPP_VERIFY_TOKEN); every site connects
// its own phone number with its own access token, which is stored encrypted (AES-256-GCM, SESSION_SECRET).
const crypto = require('node:crypto');
const db = require('./db');
const sites = require('./sites');
const bot = require('./bot');
const booking = require('./booking');
const i18n = require('./i18n');
const totp = require('./totp');
const { notifyText } = require('./notify');
const { DbStore } = require('./ratelimit');
const { hmac, safeEqual, cleanText } = require('./security');

const PAUSE_SEC = 12 * 3600; // the bot stays silent this long after an operator writes
const graphUrl = () => (process.env.WHATSAPP_GRAPH_URL || 'https://graph.facebook.com/v26.0').replace(/\/+$/, '');
const configured = () => !!(process.env.WHATSAPP_APP_SECRET && process.env.WHATSAPP_VERIFY_TOKEN);

// ---------- Graph API ----------
class WhatsAppError extends Error {}
function explain(err, status) {
  const code = Number(err?.code);
  if (code === 131047) return 'Müştəri son 24 saatda yazmayıb, WhatsApp adi mesaj göndərməyə icazə vermir.';
  if (code === 190) return 'WhatsApp giriş tokeni etibarsızdır və ya vaxtı bitib. Yeni token daxil edin.';
  if (code === 131026) return 'Mesaj çatdırılmadı: bu nömrədə WhatsApp olmaya bilər.';
  if (code === 131042) return 'Meta hesabında ödəniş problemi var. WhatsApp Manager-də ödəniş üsulunu yoxlayın.';
  return `WhatsApp xətası${code ? ' ' + code : ''}: ${cleanText(err?.message || 'HTTP ' + status, 200)}`;
}
async function graph(token, method, path, body) {
  let res, data;
  try {
    res = await fetch(graphUrl() + '/' + path, {
      method, redirect: 'error', signal: AbortSignal.timeout(10_000),
      headers: { authorization: 'Bearer ' + token, ...(body ? { 'content-type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    data = await res.json().catch(() => ({}));
  } catch { throw new WhatsAppError('WhatsApp serverinə qoşulmaq alınmadı'); }
  if (!res.ok || data.error) throw new WhatsAppError(explain(data.error, res.status));
  return data;
}

const account = (siteId) => db.one('SELECT * FROM whatsapp_accounts WHERE site_id = ?', siteId);
const noteError = (siteId, msg) => db.run('UPDATE whatsapp_accounts SET last_error = ?, last_error_at = ? WHERE site_id = ?', msg ? cleanText(msg, 300) : null, msg ? db.now() : null, siteId);

// People without a visible phone number are addressed by their business-scoped user ID ("AZ.123…").
const address = (who) => (/^\+\d{6,15}$/.test(who) ? { to: who } : { recipient: who });
async function post(acc, who, message) {
  try {
    await graph(totp.decrypt(acc.token_enc), 'POST', `${acc.phone_number_id}/messages`, { messaging_product: 'whatsapp', recipient_type: 'individual', ...address(who), ...message });
  } catch (e) {
    await noteError(acc.site_id, e.message);
    throw e;
  }
  if (acc.last_error) await noteError(acc.site_id, null);
}

// The bot writes simple markdown; WhatsApp has its own.
function format(text) {
  return String(text)
    .replace(/\[([^\]\n]+)\]\((https?:\/\/[^)\s]+)\)/g, (m, label, url) => (label === url ? url : `${label}: ${url}`))
    .replace(/^#{1,6}\s+(.+)$/gm, '*$1*')
    .replace(/\*\*([^*\n]+)\*\*/g, '*$1*')
    .replace(/^\s*\*\s+/gm, '- ');
}
async function sendText(acc, who, text) {
  const body = format(text);
  for (let i = 0; i < body.length; i += 4000) await post(acc, who, { type: 'text', text: { body: body.slice(i, i + 4000), preview_url: false } });
}

// ---------- connecting a number ----------
async function connect(site, { phoneNumberId, wabaId, token, reminderTemplate, reminderLang }) {
  const old = await account(site.id);
  const id = cleanText(String(phoneNumberId || ''), 30), waba = cleanText(String(wabaId || ''), 30);
  const secret = cleanText(token, 1000) || (old ? totp.decrypt(old.token_enc) : '');
  const tpl = cleanText(reminderTemplate, 512), lang = cleanText(reminderLang, 10) || 'az';
  if (!/^\d{5,30}$/.test(id) || !/^\d{5,30}$/.test(waba)) throw new WhatsAppError('Phone number ID və WABA ID yalnız rəqəmlərdən ibarətdir');
  if (!/^[\x21-\x7e]{20,}$/.test(secret)) throw new WhatsAppError('Giriş tokenini daxil edin');
  if (tpl && !/^[a-z0-9_]+$/.test(tpl)) throw new WhatsAppError('Şablon adı yalnız kiçik latın hərfi, rəqəm və _ ola bilər');
  if (!/^[a-z]{2,3}(_[A-Z]{2})?$/.test(lang)) throw new WhatsAppError('Şablon dili yanlışdır (nümunə: az)');
  // The token must really open this number, so nobody can attach a number that is not theirs.
  const list = await graph(secret, 'GET', `${waba}/phone_numbers?fields=id,display_phone_number,verified_name&limit=100`);
  const num = (list.data || []).find((n) => String(n.id) === id);
  if (!num) throw new WhatsAppError('Bu WABA-da belə nömrə tapılmadı');
  const taken = await db.one('SELECT site_id FROM whatsapp_accounts WHERE phone_number_id = ?', id);
  if (taken && taken.site_id !== site.id) throw new WhatsAppError('Bu nömrə artıq başqa sayta qoşulub');
  await graph(secret, 'POST', `${waba}/subscribed_apps`);
  const vals = [id, waba, totp.encrypt(secret), cleanText(num.display_phone_number, 40), cleanText(num.verified_name, 120), tpl, lang];
  await db.run(`INSERT INTO whatsapp_accounts (phone_number_id, waba_id, token_enc, display_phone, verified_name, reminder_template, reminder_lang, site_id, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (site_id) DO UPDATE SET phone_number_id = excluded.phone_number_id, waba_id = excluded.waba_id, token_enc = excluded.token_enc,
      display_phone = excluded.display_phone, verified_name = excluded.verified_name, reminder_template = excluded.reminder_template, reminder_lang = excluded.reminder_lang, last_error = NULL`,
  ...vals, site.id, db.now());
}
async function view(site) {
  const a = await account(site.id);
  return {
    server_ready: configured(),
    account: a ? { phone_number_id: a.phone_number_id, waba_id: a.waba_id, display_phone: a.display_phone, verified_name: a.verified_name, reminder_template: a.reminder_template, reminder_lang: a.reminder_lang, last_error: a.last_error, last_error_at: a.last_error_at } : null,
  };
}
const disconnect = (site) => db.run('DELETE FROM whatsapp_accounts WHERE site_id = ?', site.id);

// ---------- incoming messages ----------
function validSignature(raw, header) {
  const secret = process.env.WHATSAPP_APP_SECRET;
  if (!secret || !Buffer.isBuffer(raw)) return false;
  return safeEqual(String(header || ''), 'sha256=' + crypto.createHmac('sha256', secret).update(raw).digest('hex'));
}
function textOf(m) {
  return m.text?.body || m.button?.text || m.interactive?.button_reply?.title || m.interactive?.list_reply?.title || '';
}

async function allowed(name, windowMs, limit, key) {
  const store = new DbStore(name);
  store.init({ windowMs });
  return (await store.increment(key)).totalHits <= limit;
}

const chains = new Map(); // one customer's messages are answered one after another (per instance)
function inOrder(key, job) {
  const p = (chains.get(key) || Promise.resolve()).then(job).catch((e) => console.error('[whatsapp]', e.message));
  chains.set(key, p);
  return p.finally(() => { if (chains.get(key) === p) chains.delete(key); });
}

/** Handles a verified webhook body. Resolves when every message in it has been answered. */
async function receive(body) {
  const jobs = [];
  for (const change of (body?.entry || []).flatMap((e) => e.changes || [])) {
    const v = change.value;
    if (change.field !== 'messages' || !v) continue;
    const acc = await db.one('SELECT * FROM whatsapp_accounts WHERE phone_number_id = ?', String(v.metadata?.phone_number_id || ''));
    if (!acc) continue;
    for (const s of v.statuses || []) if (s.status === 'failed' && s.errors?.[0]) await noteError(acc.site_id, explain(s.errors[0]));
    for (const m of v.messages || []) {
      if (!m.id || ['reaction', 'system'].includes(m.type)) continue;
      const contact = (v.contacts || []).find((c) => (m.from_user_id && c.user_id === m.from_user_id) || (m.from && c.wa_id === m.from)) || {};
      const phone = /^\d{6,15}$/.test(m.from || '') ? '+' + m.from : '';
      const userId = String(m.from_user_id || '');
      if (!phone && !/^[A-Z]{2}\.[A-Za-z0-9.]{1,140}$/.test(userId)) continue;
      if (Number(m.timestamp) < db.now() - 86400) continue; // too old to answer
      // Meta repeats deliveries: each message is handled once.
      const fresh = await db.run('INSERT INTO whatsapp_seen (message_id, created_at) VALUES (?, ?) ON CONFLICT DO NOTHING', String(m.id).slice(0, 300), db.now());
      if (!fresh.changes) continue;
      const key = hmac(acc.site_id + ':' + (userId || phone), 'whatsapp').slice(0, 32);
      jobs.push(inOrder(key, () => answer(acc, m, { key, phone, who: phone || userId, // The profile name goes into the system prompt and anyone can set it: letters only.
        name: cleanText(contact.profile?.name, 40).replace(/[^\p{L}\p{M} .'-]/gu, '') })));
    }
  }
  await Promise.all(jobs);
}

async function answer(acc, m, from) {
  const site = sites.parseSite(await db.one('SELECT * FROM sites WHERE id = ?', acc.site_id));
  if (!site?.active) return;
  if (!(await allowed('wa-burst', 300_000, 20, from.key)) || !(await allowed('wa-day', 86400_000, 200, from.key))) return;
  const conversationId = `w${site.id}:${from.key}`;
  const meta = { origin: from.who, ipHash: from.key };
  const text = textOf(m);
  const conv = await bot.ensureConversation(conversationId, site, 'whatsapp', meta);

  if (conv.bot_paused_until > db.now()) { // an operator is talking to this customer
    await bot.saveMessage(conversationId, 'user', cleanText(text, 2000) || `[${cleanText(m.type, 20)}]`);
    if (await allowed('wa-paused-alert', 600_000, 1, from.key)) {
      await notifyText(site, `${site.name}: müştəri cavab yazdı`, `💬 ${site.name}: WhatsApp müştərisi (${from.who}) operatora yazdı. Cavab üçün admin panel → Söhbətlər bölməsini açın.`);
    }
    return;
  }
  graph(totp.decrypt(acc.token_enc), 'POST', `${acc.phone_number_id}/messages`, { messaging_product: 'whatsapp', status: 'read', message_id: m.id, typing_indicator: { type: 'text' } }).catch(() => {});
  if (!text) return sendText(acc, from.who, i18n.t('wa_text_only', i18n.normalizeLang(site.settings.language) || conv.lang || 'az'));

  let reply;
  try {
    reply = (await bot.chat({ site, conversationId, message: text, channel: 'whatsapp', meta, customer: { phone: from.phone, name: from.name }, langHint: conv.lang || 'az' })).reply;
  } catch (e) {
    if (!(e instanceof bot.ChatError)) throw e;
    reply = e.message;
  }
  await sendText(acc, from.who, reply);
}

// ---------- operator ----------
/** Sends an operator's message to the customer and silences the bot. Throws WhatsAppError when it was not sent. */
async function operatorReply(site, conv, body) {
  const acc = await account(site.id);
  if (!acc) throw new WhatsAppError('WhatsApp bu sayta qoşulmayıb');
  // Silence the bot first, so it cannot answer while the operator's message is on its way.
  await pause(conv.id, true);
  try { await sendText(acc, conv.origin, body); } catch (e) {
    await db.run('UPDATE conversations SET bot_paused_until = ? WHERE id = ?', conv.bot_paused_until, conv.id);
    throw e;
  }
  await bot.saveMessage(conv.id, 'assistant', '👤 ' + body);
}
const pause = (conversationId, on) => db.run('UPDATE conversations SET bot_paused_until = ? WHERE id = ?', on ? db.now() + PAUSE_SEC : 0, conversationId);

// ---------- reminders (a day before, needs a template approved by Meta) ----------
function international(phone, tz) {
  const p = String(phone || '').replace(/[^\d+]/g, '');
  if (/^\+\d{8,15}$/.test(p)) return p;
  if (/^994\d{9}$/.test(p)) return '+' + p;
  return tz === 'Asia/Baku' && /^0\d{9}$/.test(p) ? '+994' + p.slice(1) : '';
}
async function sendReminders(now = db.now()) {
  let sent = 0;
  for (const acc of await db.all("SELECT * FROM whatsapp_accounts WHERE reminder_template != ''")) {
    const site = sites.parseSite(await db.one('SELECT * FROM sites WHERE id = ?', acc.site_id));
    if (!site?.active) continue;
    const tz = booking.tzOf(site);
    const l = booking.local(now, tz);
    if (l.min < 10 * 60 || l.min >= 21 * 60) continue; // never at night
    const tomorrow = booking.addDays(l.date, 1);
    // Only numbers that wrote to us on WhatsApp or were entered by the owner: a website visitor could type anyone's.
    const due = await db.all(`SELECT a.*, c.origin AS wa FROM appointments a LEFT JOIN conversations c ON c.id = a.conversation_id AND c.channel = 'whatsapp'
      WHERE a.site_id = ? AND a.status = 'confirmed' AND a.reminded_at IS NULL AND a.source IN ('whatsapp', 'admin') AND a.starts_at >= ? AND a.starts_at < ? ORDER BY a.starts_at LIMIT 200`,
    site.id, booking.toTs(tomorrow, 0, tz), booking.toTs(booking.addDays(tomorrow, 1), 0, tz));
    for (const a of due) {
      const who = a.wa || international(a.customer_phone, tz);
      if (!who) continue;
      const claim = await db.run('UPDATE appointments SET reminded_at = ? WHERE id = ? AND reminded_at IS NULL', now, a.id);
      if (!claim.changes) continue;
      const params = [a.customer_name || '-', a.service_name, booking.describeTime(a.starts_at, tz)].map((t) => ({ type: 'text', text: t.replace(/\s+/g, ' ') }));
      try {
        await post(acc, who, { type: 'template', template: { name: acc.reminder_template, language: { code: acc.reminder_lang }, components: [{ type: 'body', parameters: params }] } });
        sent++;
      } catch (e) { console.error(`[reminder] site ${site.id} #${a.id}: ${e.message}`); }
    }
  }
  return { remindersSent: sent };
}

module.exports = { WhatsAppError, configured, connect, view, disconnect, account, validSignature, receive, sendText, operatorReply, pause, sendReminders, format, international };
