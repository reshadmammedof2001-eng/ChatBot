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
};

const COLOR_RE = /^#[0-9a-f]{6}$/i;

function parseSite(row) {
  if (!row) return null;
  const settings = { ...DEFAULT_SETTINGS, ...JSON.parse(row.settings || '{}') };
  delete settings.allowGeneralHelp; // removed option: the bot always answers only from site info
  return {
    ...row,
    allowed_origins: JSON.parse(row.allowed_origins || '[]'),
    settings,
    active: !!row.active,
  };
}

function byPublicKey(pk) {
  if (typeof pk !== 'string' || !/^pk_[A-Za-z0-9_-]{10,64}$/.test(pk)) return null;
  return parseSite(db.get().prepare('SELECT * FROM sites WHERE public_key = ? AND active = 1').get(pk));
}

function bySecretHash(hash) {
  return parseSite(db.get().prepare('SELECT * FROM sites WHERE secret_key_hash = ? AND active = 1').get(hash));
}

function byId(id, adminId) {
  return parseSite(db.get().prepare('SELECT * FROM sites WHERE id = ? AND admin_id = ?').get(id, adminId));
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

function usageToday(siteId) {
  const r = db.get().prepare('SELECT tokens, requests FROM usage WHERE site_id = ? AND day = ?').get(siteId, today());
  return r || { tokens: 0, requests: 0 };
}

// Atomic (synchronous SQLite) reservation against the per-site and optional global daily cap.
function reserveTokens(site, amount) {
  const d = db.get();
  const day = today();
  d.prepare('INSERT OR IGNORE INTO usage (site_id, day, tokens, requests) VALUES (?, ?, 0, 0)').run(site.id, day);
  const globalCap = config.globalDailyTokenLimit;
  if (globalCap > 0) {
    const total = d.prepare('SELECT COALESCE(SUM(tokens), 0) AS t FROM usage WHERE day = ?').get(day).t;
    if (total + amount > globalCap) return false;
  }
  const r = d.prepare('UPDATE usage SET tokens = tokens + ?, requests = requests + 1 WHERE site_id = ? AND day = ? AND tokens + ? <= ?')
    .run(amount, site.id, day, amount, site.daily_token_limit);
  return r.changes === 1;
}
function settleTokens(siteId, reserved, actual) {
  db.get().prepare('UPDATE usage SET tokens = MAX(0, tokens + ?) WHERE site_id = ? AND day = ?')
    .run((actual | 0) - (reserved | 0), siteId, today());
}

function addUsage(siteId, tokens) {
  db.get().prepare(`INSERT INTO usage (site_id, day, tokens, requests) VALUES (?, ?, ?, 1)
    ON CONFLICT(site_id, day) DO UPDATE SET tokens = tokens + excluded.tokens, requests = requests + 1`)
    .run(siteId, today(), Math.max(0, tokens | 0));
}

module.exports = { DEFAULT_SETTINGS, COLOR_RE, parseSite, byPublicKey, bySecretHash, byId, publicConfig, adminView, usageToday, addUsage, reserveTokens, settleTokens };
