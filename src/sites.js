'use strict';
const db = require('./db');

const DEFAULT_SETTINGS = {
  botName: 'Köməkçi',
  welcomeMessage: 'Salam! 👋 Sizə necə kömək edə bilərəm?',
  primaryColor: '#2563eb',
  position: 'right', // right | left
  language: 'auto',
  allowGeneralHelp: true, // site mövzusundan kənar ümumi suallara da kömək etsin
  moderation: true,
  notifyTelegramChatId: '',
  notifyEmail: '',
  webhookUrl: '',
  webhookSecret: '',
};

const COLOR_RE = /^#[0-9a-f]{6}$/i;

function parseSite(row) {
  if (!row) return null;
  return {
    ...row,
    allowed_origins: JSON.parse(row.allowed_origins || '[]'),
    settings: { ...DEFAULT_SETTINGS, ...JSON.parse(row.settings || '{}') },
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
  return {
    botName: s.botName,
    welcomeMessage: s.welcomeMessage,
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

function addUsage(siteId, tokens) {
  db.get().prepare(`INSERT INTO usage (site_id, day, tokens, requests) VALUES (?, ?, ?, 1)
    ON CONFLICT(site_id, day) DO UPDATE SET tokens = tokens + excluded.tokens, requests = requests + 1`)
    .run(siteId, today(), Math.max(0, tokens | 0));
}

module.exports = { DEFAULT_SETTINGS, COLOR_RE, parseSite, byPublicKey, bySecretHash, byId, publicConfig, adminView, usageToday, addUsage };
