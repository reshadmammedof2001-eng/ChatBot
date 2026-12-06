'use strict';
const fs = require('node:fs');
const path = require('node:path');

// Minimal .env loader (no extra dependency). Real env vars take precedence.
function loadDotEnv() {
  const file = path.resolve(process.cwd(), '.env');
  if (!fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (!m || line.trim().startsWith('#')) continue;
    let val = m[2];
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (process.env[m[1]] === undefined) process.env[m[1]] = val;
  }
}
loadDotEnv();

const env = process.env;
const isProd = env.NODE_ENV === 'production';

function int(name, def) {
  const v = parseInt(env[name], 10);
  return Number.isFinite(v) ? v : def;
}

const config = {
  isProd,
  port: int('PORT', 3000),
  isVercel: !!env.VERCEL,
  publicUrl: (env.PUBLIC_URL
    || (env.VERCEL_PROJECT_PRODUCTION_URL ? `https://${env.VERCEL_PROJECT_PRODUCTION_URL}` : '')
    || `http://localhost:${int('PORT', 3000)}`).replace(/\/+$/, ''),
  sessionSecret: env.SESSION_SECRET || '',
  databasePath: env.DATABASE_PATH || './data/chatbot.db',
  // Vercel's edge is exactly one trusted hop that sets X-Forwarded-For to the client IP.
  trustProxy: int('TRUST_PROXY', env.VERCEL ? 1 : 0),
  // One-time token that allows creating the FIRST admin from the browser (/admin → "İlk quraşdırma").
  // Ignored as soon as any admin exists.
  setupToken: env.SETUP_TOKEN || '',
  // Vercel Cron sends "Authorization: Bearer <CRON_SECRET>" to the retention endpoint.
  cronSecret: env.CRON_SECRET || '',

  openai: {
    apiKey: env.OPENAI_API_KEY || '',
    model: env.OPENAI_MODEL || 'gpt-4o-mini',
    moderationModel: env.OPENAI_MODERATION_MODEL || 'omni-moderation-latest',
    baseURL: env.OPENAI_BASE_URL || undefined,
    // Moderation needs OpenAI's /moderations endpoint. OpenAI-compatible providers (e.g. Gemini)
    // don't have it, so it is only on for the default OpenAI API or when a model is set explicitly.
    moderationEnabled: !env.OPENAI_BASE_URL || !!env.OPENAI_MODERATION_MODEL,
  },

  telegramBotToken: env.TELEGRAM_BOT_TOKEN || '',
  smtp: {
    host: env.SMTP_HOST || '',
    port: int('SMTP_PORT', 587),
    user: env.SMTP_USER || '',
    pass: env.SMTP_PASS || '',
    from: env.SMTP_FROM || 'Chatbot <no-reply@localhost>',
  },

  retentionDays: int('RETENTION_DAYS', 90),
  // Platform-wide daily token cap across all sites (0 = off). Protects your OpenAI bill.
  globalDailyTokenLimit: int('GLOBAL_DAILY_TOKEN_LIMIT', 0),
  // Shown in the admin panel as "AI calls today / limit". Gemini's free tier caps requests per day
  // (the exact number depends on the model and changes over time), so this is an estimate you can override.
  aiDailyCallLimit: int('AI_DAILY_CALL_LIMIT', /googleapis|gemini/i.test(env.OPENAI_BASE_URL || '') ? 1000 : 0),

  limits: {
    widgetPerMinutePerIp: int('WIDGET_RATE_PER_MIN', 20),
    widgetPerMinutePerConversation: int('WIDGET_RATE_PER_MIN_CONVERSATION', 10),
    maxMessageChars: 2000,
    maxHistoryMessages: 20,
    maxMessagesPerConversation: 200,
    maxToolIterations: 4,
    maxReplyTokens: 800,
    knowledgeMaxChars: 500_000,
    widgetTokenTtlSec: 12 * 60 * 60,
    adminSessionTtlSec: 8 * 60 * 60,
  },
};

config.publicOrigin = new URL(config.publicUrl).origin;

function validateConfig() {
  const problems = [];
  if (!config.sessionSecret || config.sessionSecret.length < 32) {
    problems.push('SESSION_SECRET ən azı 32 simvol olmalıdır.');
  }
  if (isProd && !config.publicUrl.startsWith('https://')) {
    problems.push('Productionda PUBLIC_URL https:// ilə başlamalıdır.');
  }
  if (config.setupToken && config.setupToken.length < 20) {
    problems.push('SETUP_TOKEN ən azı 20 simvol olmalıdır.');
  }
  if (!config.openai.apiKey) {
    problems.push('OPENAI_API_KEY təyin edilməyib.');
  }
  return problems;
}

module.exports = { config, validateConfig };
