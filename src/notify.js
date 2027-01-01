'use strict';
const crypto = require('node:crypto');
const { config } = require('./config');
const { assertPublicHttpsUrl, safeFetch } = require('./security');

let transporter = null;
function mailer() {
  if (!config.smtp.host) return null;
  if (!transporter) {
    const nodemailer = require('nodemailer');
    transporter = nodemailer.createTransport({
      host: config.smtp.host,
      port: config.smtp.port,
      secure: config.smtp.port === 465,
      requireTLS: config.smtp.port !== 465,
      auth: config.smtp.user ? { user: config.smtp.user, pass: config.smtp.pass } : undefined,
    });
  }
  return transporter;
}

const URGENCY_LABEL = { low: '🟢 Aşağı', normal: '🟡 Normal', high: '🔴 Yüksək' };
const CATEGORY_LABEL = {
  problem: 'Problem / texniki xəta',
  complaint: 'Şikayət',
  sales_lead: 'Potensial müştəri / sifariş',
  callback: 'Geri zəng / əlaqə tələbi',
  question: 'Cavabsız sual',
  other: 'Digər',
};

function defang(text) {
  return String(text || '')
    .replace(/\b(?:https?|ftp):\/\/\S+/gi, '[link silindi]')
    .replace(/\bwww\.\S+/gi, '[link silindi]');
}

function formatText(site, ticket) {
  return [
    `🔔 Yeni bildiriş — ${site.name}`,
    '⚠️ Aşağıdakı mətn ziyarətçinin sözlərinə əsaslanır, yoxlanmayıb. Ödəniş/link tələblərinə etibar etməyin.',
    `Növ: ${CATEGORY_LABEL[ticket.category] || ticket.category}`,
    `Təcililik: ${URGENCY_LABEL[ticket.urgency] || ticket.urgency}`,
    ticket.customer_name ? `Ad: ${defang(ticket.customer_name)}` : null,
    ticket.customer_contact ? `Əlaqə: ${defang(ticket.customer_contact)}` : null,
    '',
    '« ' + defang(ticket.summary) + ' »',
    '',
    `Bilet #${ticket.id}`,
  ].filter((l) => l !== null).join('\n');
}

async function withTimeout(promise, ms = 8000) {
  let t;
  return Promise.race([promise, new Promise((_, rej) => { t = setTimeout(() => rej(new Error('timeout')), ms); })])
    .finally(() => clearTimeout(t));
}

async function sendTelegram(chatId, text) {
  if (!config.telegramBotToken || !chatId) return 'skipped';
  if (!/^-?\d{1,20}$|^@[A-Za-z0-9_]{5,64}$/.test(String(chatId))) throw new Error('Telegram chat ID düzgün deyil');
  const res = await withTimeout(fetch(`https://api.telegram.org/bot${config.telegramBotToken}/sendMessage`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ chat_id: chatId, text, disable_web_page_preview: true }),
    redirect: 'error',
  }));
  if (!res.ok) throw new Error(`Telegram HTTP ${res.status}`);
  return 'sent';
}

// Small Telegram Bot API helper (getMe / getUpdates) for the admin panel's setup assistant.
async function telegramApi(method, params = {}) {
  if (!config.telegramBotToken) throw new Error('TELEGRAM_BOT_TOKEN serverdə təyin edilməyib');
  const res = await withTimeout(fetch(`https://api.telegram.org/bot${config.telegramBotToken}/${method}`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(params), redirect: 'error',
  }));
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.ok) throw new Error(`Telegram: ${String(data.description || 'HTTP ' + res.status).slice(0, 200)}`);
  return data.result;
}

async function sendEmail(to, subject, text) {
  const m = mailer();
  if (!m || !to) return 'skipped';
  await withTimeout(m.sendMail({ from: config.smtp.from, to, subject: subject.replace(/[\r\n]+/g, ' '), text }), 15000);
  return 'sent';
}

async function sendWebhook(url, secret, payload) {
  if (!url) return 'skipped';
  await assertPublicHttpsUrl(url);
  const body = JSON.stringify(payload);
  const ts = Math.floor(Date.now() / 1000).toString();
  const headers = { 'content-type': 'application/json', 'user-agent': 'SecureChatbot-Webhook/1.0', 'x-chatbot-timestamp': ts };
  if (secret) {
    headers['x-chatbot-signature'] = 'sha256=' + crypto.createHmac('sha256', secret).update(ts + '.' + body).digest('hex');
  }
  // Redirects are never followed (SSRF), but a 3xx answer means the receiver got the POST:
  // e.g. Google Apps Script runs doPost and then answers 302 to googleusercontent.com.
  const res = await withTimeout(safeFetch(url, { method: 'POST', headers, body, redirect: 'manual' }));
  if (res.status >= 300 && res.status < 400) {
    await res.body?.cancel().catch(() => {});
    let loc = null;
    try { loc = new URL(res.headers.get('location') || '', url); } catch { /* no location */ }
    if (loc && /(^|\.)accounts\.google\.com$/.test(loc.hostname)) {
      throw new Error('Google giriş istəyir: Apps Script-də "Who has access" = "Anyone" seçin və yenidən Deploy edin');
    }
    // Google Apps Script answers from script.googleusercontent.com: read it once to see the script's own reply.
    if (loc && loc.protocol === 'https:' && loc.hostname === 'script.googleusercontent.com') {
      const r2 = await withTimeout(safeFetch(loc.href, { method: 'GET', redirect: 'manual' }));
      const txt = (await r2.text().catch(() => '')).slice(0, 2000);
      if (txt.trim() === 'forbidden') throw new Error('Açar (key) uyğun gəlmir: linkdəki ?key= skriptdəki KEY ilə eyni olmalıdır');
      if (/doPost/.test(txt)) throw new Error('Skriptdə doPost tapılmadı: kodu yapışdırıb Save edin, sonra Deploy → New deployment');
      if (/<html/i.test(txt) && !r2.ok) throw new Error(`Google skript xətası (HTTP ${r2.status}) — skripti yoxlayın`);
    }
    return 'sent';
  }
  if (!res.ok) {
    const txt = (await res.text().catch(() => '')).slice(0, 2000);
    if (res.status === 404 && /google\.com$/.test(new URL(url).hostname)) throw new Error('Link tapılmadı (404): Web app URL-i düzgün kopyalayın (sonu /exec olmalıdır)');
    if (/doPost/.test(txt)) throw new Error('Skriptdə doPost tapılmadı: kodu yapışdırıb Save edin, sonra yenidən Deploy edin');
    throw new Error(`Webhook HTTP ${res.status}`);
  }
  await res.body?.cancel().catch(() => {});
  return 'sent';
}

// Fire all configured channels; never throws (failures are logged and returned).
async function dispatch(site, { subject, text, payload }) {
  const s = site.settings;
  const results = {};
  const errors = {};
  const jobs = [
    ['telegram', () => sendTelegram(s.notifyTelegramChatId, text)],
    ['email', () => sendEmail(s.notifyEmail, subject, text)],
  ];
  if (payload) jobs.push(['webhook', () => sendWebhook(s.webhookUrl, s.webhookSecret, { ...payload, site: { id: site.id, name: site.name } })]);
  await Promise.all(jobs.map(async ([name, fn]) => {
    try { results[name] = await fn(); } catch (e) {
      results[name] = 'error';
      errors[name] = String(e.message || e).slice(0, 300);
      console.error(`[notify] ${name} failed for site ${site.id}: ${e.message}`);
    }
  }));
  Object.defineProperty(results, 'errors', { value: errors, enumerable: false });
  return results;
}

const notifyOwner = (site, ticket) => dispatch(site, {
  subject: `[${site.name}] ${CATEGORY_LABEL[ticket.category] || 'Bildiriş'} (#${ticket.id})`,
  text: formatText(site, ticket),
  payload: { event: 'ticket.created', ticket },
});

// Short text to Telegram and e-mail only.
const notifyText = (site, subject, text) => dispatch(site, { subject, text });

function notifyAppointment(site, a, what, tz) {
  const title = what === 'cancelled' ? 'Randevu ləğv edildi' : 'Yeni randevu';
  const when = require('./booking').describeTime(a.starts_at, tz);
  const { id, service_name, staff_name, starts_at, ends_at, source, note } = a;
  return dispatch(site, {
    subject: `[${site.name}] ${title}: ${when}`,
    text: [
      `${what === 'cancelled' ? '❌' : '📅'} ${title} — ${site.name}`,
      `Vaxt: ${when}`, `Xidmət: ${service_name}`, `İşçi: ${staff_name}`,
      `Müştəri: ${defang(a.customer_name)}`, `Telefon: ${defang(a.customer_phone)}`,
      note ? `Qeyd: « ${defang(note)} »` : null, `Randevu #${id}`,
    ].filter(Boolean).join('\n'),
    payload: {
      event: 'appointment.' + what,
      appointment: { id, service: service_name, staff: staff_name, starts_at, ends_at, source, note, customer_name: a.customer_name, customer_phone: a.customer_phone },
      // Same shape as a ticket, so the Google Sheets script from the panel writes a row for it too.
      ticket: { id: 'R-' + id, category: title, urgency: 'normal', customer_name: a.customer_name, customer_contact: a.customer_phone, summary: `${when}, ${service_name}, ${staff_name}` },
    },
  });
}

module.exports = { notifyOwner, notifyText, notifyAppointment, formatText, defang, CATEGORY_LABEL, sendEmail, telegramApi };
