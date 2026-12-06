'use strict';
// Vercel serverless entry: every request is rewritten here (see vercel.json).
const { config, validateConfig } = require('../src/config');
const db = require('../src/db');
const { createApp } = require('../src/app');

const problems = validateConfig();
if (problems.length) console.error('[config] ' + problems.join(' | '));

const app = createApp();
let ready = null;

module.exports = async (req, res) => {
  if (problems.some((p) => !p.includes('OPENAI_API_KEY'))) {
    res.statusCode = 503;
    res.setHeader('Content-Type', 'application/json');
    return res.end(JSON.stringify({ error: 'Server is not configured' }));
  }
  if (!process.env.DATABASE_URL && !process.env.POSTGRES_URL) {
    res.statusCode = 503;
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    return res.end('Verilənlər bazası qoşulmayıb. Vercel → Storage → Neon (Postgres) yaradıb bu layihəyə qoşun, sonra Redeploy edin.\nDatabase not connected.');
  }
  try {
    ready = ready || db.init(config.databasePath);
    await ready;
  } catch (e) {
    ready = null;
    console.error('[db] init failed:', e.message);
    res.statusCode = 503;
    res.setHeader('Content-Type', 'application/json');
    return res.end(JSON.stringify({ error: 'Database unavailable' }));
  }
  return app(req, res);
};
