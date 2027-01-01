'use strict';
const { config, validateConfig } = require('./config');
const db = require('./db');
const { createApp } = require('./app');
const { purge } = require('./maintenance');
const { sendReminders } = require('./whatsapp');

(async () => {
  const problems = validateConfig();
  if (problems.length) {
    for (const p of problems) console.error('✖ ' + p);
    if (problems.some((p) => !p.includes('OPENAI_API_KEY')) || config.isProd) process.exit(1);
  }

  await db.init(config.databasePath);

  const runPurge = () => purge()
    .then((r) => { if (r.conversationsDeleted) console.log(`[retention] ${r.conversationsDeleted} köhnə söhbət silindi`); })
    .catch((e) => console.error('[retention]', e.message));
  runPurge();
  setInterval(runPurge, 24 * 3600 * 1000).unref();

  // Hourly; each appointment is reminded at most once.
  setInterval(() => sendReminders().catch((e) => console.error('[reminders]', e.message)), 3600 * 1000).unref();

  const app = createApp();
  const server = app.listen(config.port, () => {
    console.log(`✔ Chatbot server: ${config.publicUrl} (port ${config.port})`);
    console.log(`  Admin panel:    ${config.publicUrl}/admin/`);
  });
  server.headersTimeout = 20_000;
  server.requestTimeout = 60_000;

  const shutdown = () => {
    server.close(() => { db.close().finally(() => process.exit(0)); });
    setTimeout(() => process.exit(0), 5000).unref();
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
})().catch((e) => { console.error('✖ Start alınmadı:', e.message); process.exit(1); });
