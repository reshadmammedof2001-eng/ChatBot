'use strict';
const db = require('./db');
const { config } = require('./config');

const DEFAULT_SETTINGS = {
  botName: 'Köməkçi',
  welcomeMessage: 'Salam! 👋 Sizə necə kömək edə bilərəm?',
  primaryColor: '#2563eb',
  position: 'right', // right | left
  language: 'auto', // auto | az | tr | en | de | fr | es | ru
  welcomeMessages: {}, // per-language welcome text: { en: 'Hello!', tr: 'Merhaba!' }
  moderation: true,
  notifyTelegramChatId: '',
  notifyEmail: '',
  webhookUrl: '',
  webhookSecret: '',
  workingHours: { enabled: false, timezone: 'Asia/Baku', days: ['mon', 'tue', 'wed', 'thu', 'fri'], from: '09:00', to: '18:00', offlineMessage: '' },
};

const COLOR_RE = /^#[0-9a-f]{6}$/i;

function parseSite(row) {
  if (!row) return null;
  const settings = { ...DEFAULT_SETTINGS, ...JSON.parse(row.settings || '{}') };
  delete settings.allowGeneralHelp; // removed option: the bot always answers only from site info
  return {
    ...row,
    allowed_origins: JSON.parse(row.allowed_origins || '[]'),
    faq: parseFaq(row.faq),
    settings,
    active: !!row.active,
  };
}

function parseFaq(v) {
  try {
    const a = JSON.parse(v || '[]');
    return Array.isArray(a) ? a.filter((x) => x && typeof x.q === 'string' && typeof x.a === 'string') : [];
  } catch { return []; }
}

// Deactivated sites are returned too (active: false) so callers can give a clear "deactivated" answer
// instead of pretending the key is wrong.
async function byPublicKey(pk) {
  if (typeof pk !== 'string' || !/^pk_[A-Za-z0-9_-]{10,64}$/.test(pk)) return null;
  return parseSite((await db.one('SELECT * FROM sites WHERE public_key = ?', pk)));
}

async function bySecretHash(hash) {
  return parseSite((await db.one('SELECT * FROM sites WHERE secret_key_hash = ?', hash)));
}

// Text the bot searches: the free-form knowledge plus the FAQ entries.
function knowledgeText(site) {
  const faq = (site.faq || []).map((f) => `Sual: ${f.q}\nCavab: ${f.a}`).join('\n\n');
  return [site.knowledge || '', faq].filter(Boolean).join('\n\n');
}

async function byId(id, adminId) {
  return parseSite((await db.one('SELECT * FROM sites WHERE id = ? AND admin_id = ?', id, adminId)));
}

// Public, non-sensitive fields for the widget.
function publicConfig(site) {
  const s = site.settings;
  const { normalizeLang } = require('./i18n');
  return {
    botName: s.botName,
    welcomeMessage: s.welcomeMessage,
    welcomeMessages: s.welcomeMessages && typeof s.welcomeMessages === 'object' ? s.welcomeMessages : {},
    language: normalizeLang(s.language), // null = auto
    primaryColor: COLOR_RE.test(s.primaryColor) ? s.primaryColor : DEFAULT_SETTINGS.primaryColor,
    position: s.position === 'left' ? 'left' : 'right',
    offline: !require('./hours').isOpen(s.workingHours),
    offlineMessage: s.workingHours && s.workingHours.enabled ? (s.workingHours.offlineMessage || '') : '',
  };
}

// Admin view: never expose secret hashes or webhook secrets.
function adminView(site) {
  const { secret_key_hash, ...rest } = site;
  const settings = { ...site.settings, webhookSecret: site.settings.webhookSecret ? '••••••' : '' };
  return { ...rest, settings, has_secret_key: !!secret_key_hash };
}

function today() {
  return new Date().toISOString().slice(0, 10);
}

async function usageToday(siteId) {
  const r = (await db.one('SELECT tokens, requests FROM usage WHERE site_id = ? AND day = ?', siteId, today()));
  return r || { tokens: 0, requests: 0 };
}

// Atomic reservation against the per-site daily cap (single UPDATE = row-level atomic in both SQLite and Postgres)
// and the optional platform-wide cap.
async function reserveTokens(site, amount) {
  const day = today();
  await db.run('INSERT INTO usage (site_id, day, tokens, requests) VALUES (?, ?, 0, 0) ON CONFLICT (site_id, day) DO NOTHING', site.id, day);
  const cap = config.globalDailyTokenLimit;
  const r = await db.run(`UPDATE usage SET tokens = tokens + ?, requests = requests + 1
    WHERE site_id = ? AND day = ? AND tokens + ? <= ?
      AND (? = 0 OR (SELECT COALESCE(SUM(u2.tokens), 0) FROM usage u2 WHERE u2.day = ?) + ? <= ?)`,
  amount, site.id, day, amount, site.daily_token_limit, cap, day, amount, cap);
  return r.changes === 1;
}
async function settleTokens(siteId, reserved, actual) {
  (await db.run('UPDATE usage SET tokens = CASE WHEN tokens + ? < 0 THEN 0 ELSE tokens + ? END WHERE site_id = ? AND day = ?', (actual | 0) - (reserved | 0), (actual | 0) - (reserved | 0), siteId, today()));
}

module.exports = { today, DEFAULT_SETTINGS, COLOR_RE, parseSite, parseFaq, knowledgeText, byPublicKey, bySecretHash, byId, publicConfig, adminView, usageToday, reserveTokens, settleTokens };
