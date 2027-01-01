'use strict';
// "Hand over to an operator": server → server POST to the site's handoff endpoint (FDSHOLIDAY format).
//   X-Chatbot-Timestamp: <unix seconds>
//   X-Chatbot-Signature: v1=hex(HMAC-SHA256(secret, timestamp + "." + raw body))
// The signature is computed over the exact bytes that are sent. The secret comes from the
// CHATBOT_WEBHOOK_SECRET environment variable and is never logged.
const crypto = require('node:crypto');
const { safeFetch, assertPublicHttpsUrl, cleanText } = require('./security');

const LOCALES = ['de', 'tr', 'en'];
const EMAIL_RE = /^[^\s@<>,;"]+@[^\s@<>,;"]+\.[^\s@<>,;"]+$/;

function secret() { return process.env.CHATBOT_WEBHOOK_SECRET || ''; }

function sign(sec, timestamp, rawBody) {
  return 'v1=' + crypto.createHmac('sha256', sec).update(String(timestamp) + '.' + rawBody).digest('hex');
}

// Stable per conversation: retries (and a repeated request in the same chat) reuse it,
// so the receiver creates at most one request (idempotent).
function handoffId(conversationId) {
  return 'conv_' + crypto.createHash('sha256').update('handoff:' + conversationId).digest('hex').slice(0, 24);
}

function toLocale(lang) { return LOCALES.includes(lang) ? lang : 'en'; }

function normPhone(v) {
  const s = cleanText(v, 40);
  return /^\+?[\d\s().-]{6,40}$/.test(s) && (s.match(/\d/g) || []).length >= 6 ? s : '';
}

/** Validates the collected contact data; returns { errors, contact }. */
function validateContact({ name, email, phone, consent }) {
  const errors = [];
  const c = { name: cleanText(name, 120), email: cleanText(email, 254).toLowerCase(), phone: normPhone(phone) };
  if (!c.name) errors.push('name');
  if (c.email && !EMAIL_RE.test(c.email)) { c.email = ''; }
  if (!c.email && !c.phone) errors.push('email_or_phone');
  if (consent !== true) errors.push('consent');
  return { errors, contact: c };
}

// Explicit consent must be in the visitor's own latest message (not just inferred by the model).
const YES_RE = /(^|[^\p{L}])(ja|jawohl|einverstanden|gerne|klar|yes|yeah|yep|sure|agree|i agree|ok|okay|evet|tamam|olur|kabul|onaylıyorum|bəli|hə|razıyam|razı|да|согласен|согласна|oui|d'accord|sí|si|vale|de acuerdo)([^\p{L}]|$)/iu;
const NO_RE = /(^|[^\p{L}])(nein|nicht|no|not|hayır|istemiyorum|xeyr|yox|нет|не согласен|non)([^\p{L}]|$)/iu;
function saysYes(text) {
  const t = String(text || '').trim();
  return YES_RE.test(t) && !NO_RE.test(t);
}

function buildPayload({ id, contact, locale, pageUrl, transcript }) {
  const body = { handoffId: id, name: contact.name };
  if (contact.email) body.email = contact.email;
  if (contact.phone) body.phone = contact.phone;
  body.locale = toLocale(locale);
  if (pageUrl) body.pageUrl = pageUrl;
  body.consent = true;
  body.transcript = (transcript || [])
    .filter((m) => m.role === 'user' || m.role === 'assistant')
    .slice(-20)
    .map((m) => ({ role: m.role, text: cleanText(m.content ?? m.text, 1000) }))
    .filter((m) => m.text);
  return body;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const RETRYABLE = (status) => status === 429 || status >= 500;

/**
 * POST with up to `retries` retries (429, 5xx, network error / timeout), same handoffId and body,
 * a fresh timestamp + signature per attempt. 400/401/403 are final.
 * Returns { ok, status, attempts, error? }. Never throws.
 */
async function send(url, payload, { retries = 3, timeoutMs = 8000, fetchImpl, sleepImpl = sleep, now = () => Date.now(), backoffMs = [1000, 3000, 7000] } = {}) {
  const sec = secret();
  if (!sec) return { ok: false, status: 0, attempts: 0, error: 'CHATBOT_WEBHOOK_SECRET is not set' };
  const raw = JSON.stringify(payload);
  const doFetch = fetchImpl || ((u, init) => safeFetch(u, init));
  let last = { ok: false, status: 0, attempts: 0, error: 'not sent' };
  for (let attempt = 1; attempt <= retries + 1; attempt++) {
    const ts = Math.floor(now() / 1000);
    let status = 0, retryAfter = 0;
    try {
      if (!fetchImpl) await assertPublicHttpsUrl(url, 'Handoff URL');
      const res = await doFetch(url, {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(timeoutMs),
        headers: {
          'content-type': 'application/json',
          'user-agent': 'SecureChatbot-Handoff/1.0',
          'x-chatbot-timestamp': String(ts),
          'x-chatbot-signature': sign(sec, ts, raw),
        },
        body: raw,
      });
      status = res.status;
      retryAfter = Math.min(Number(res.headers?.get?.('retry-after')) || 0, 10) * 1000;
      if (res.body?.cancel) await res.body.cancel().catch(() => {});
      if (res.ok) return { ok: true, status, attempts: attempt };
      last = { ok: false, status, attempts: attempt, error: `HTTP ${status}` };
      if (!RETRYABLE(status)) return last;
    } catch (e) {
      last = { ok: false, status: 0, attempts: attempt, error: e.name === 'TimeoutError' ? 'timeout' : 'network error' };
    }
    if (attempt <= retries) await sleepImpl(Math.max(retryAfter, backoffMs[attempt - 1] ?? 7000));
  }
  return last;
}

module.exports = { normPhone, saysYes, sign, handoffId, validateContact, buildPayload, send, toLocale, secret };
