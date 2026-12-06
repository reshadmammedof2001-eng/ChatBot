'use strict';
const { config, validateConfig } = require('./config');
const db = require('./db');
const { createApp } = require('./app');

const problems = validateConfig();
if (problems.length) {
  for (const p of problems) console.error('✖ ' + p);
  if (problems.some((p) => !p.includes('OPENAI_API_KEY')) || config.isProd) process.exit(1);
}

db.open(config.databasePath);

// Data retention: purge old conversations daily.
function purge() {
  const cutoff = db.now() - config.retentionDays * 86400;
  const r = db.get().prepare('DELETE FROM conversations WHERE last_at < ?').run(cutoff);
  db.get().prepare('DELETE FROM admin_sessions WHERE expires_at < ?').run(db.now());
  if (r.changes) console.log(`[retention] ${r.changes} köhnə söhbət silindi`);
}
purge();
setInterval(purge, 24 * 3600 * 1000).unref();

const app = createApp();
const server = app.listen(config.port, () => {
  console.log(`✔ Chatbot server: ${config.publicUrl} (port ${config.port})`);
  console.log(`  Admin panel:    ${config.publicUrl}/admin/`);
});
server.headersTimeout = 20_000;
server.requestTimeout = 60_000;

function shutdown() {
  server.close(() => { db.close(); process.exit(0); });
  setTimeout(() => process.exit(0), 5000).unref();
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
