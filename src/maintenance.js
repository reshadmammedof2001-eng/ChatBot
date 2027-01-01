'use strict';
const { config } = require('./config');
const db = require('./db');

// Data retention + cleanup of expired security records. Runs daily (setInterval locally, Vercel Cron in prod).
async function purge() {
  const t = db.now();
  const r = await db.run('DELETE FROM conversations WHERE last_at < ?', t - config.retentionDays * 86400);
  await db.run('DELETE FROM admin_sessions WHERE expires_at < ?', t);
  await db.run('DELETE FROM rate_limits WHERE reset_at < ?', Date.now());
  await db.run('DELETE FROM login_failures WHERE until_at < ? AND first_at < ?', t, t - 3600);
  await db.run('DELETE FROM usage WHERE day < ?', new Date((t - 400 * 86400) * 1000).toISOString().slice(0, 10));
  await db.run('DELETE FROM audit_log WHERE created_at < ?', t - 365 * 86400);
  await db.run('DELETE FROM whatsapp_seen WHERE created_at < ?', t - 8 * 86400);
  await db.run("DELETE FROM appointments WHERE status = 'pending' AND created_at < ?", t - 600);
  await db.run('DELETE FROM appointments WHERE starts_at < ?', t - 365 * 86400);
  return { conversationsDeleted: r.changes };
}

module.exports = { purge };
