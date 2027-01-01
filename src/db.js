'use strict';
// Async database layer with two interchangeable backends:
//   - PostgreSQL when DATABASE_URL (or POSTGRES_URL) is set  → production / Vercel (Neon)
//   - SQLite (node:sqlite) otherwise                         → local development & tests
// SQL is written once using "?" placeholders and portable syntax (RETURNING, ON CONFLICT).

const fs = require('node:fs');
const path = require('node:path');

let backend = null;
let initPromise = null;

const now = () => Math.floor(Date.now() / 1000);

// ---------------- schema ----------------
function schema(dialect) {
  const pg = dialect === 'pg';
  const ID = pg ? 'BIGSERIAL PRIMARY KEY' : 'INTEGER PRIMARY KEY AUTOINCREMENT';
  const BIG = pg ? 'BIGINT' : 'INTEGER';
  return `
    CREATE TABLE IF NOT EXISTS admins (
      id ${ID},
      email TEXT NOT NULL UNIQUE,
      pass_hash TEXT NOT NULL,
      created_at ${BIG} NOT NULL
    );
    CREATE TABLE IF NOT EXISTS admin_sessions (
      id_hash TEXT PRIMARY KEY,
      admin_id ${BIG} NOT NULL REFERENCES admins(id) ON DELETE CASCADE,
      csrf TEXT NOT NULL,
      expires_at ${BIG} NOT NULL
    );
    CREATE TABLE IF NOT EXISTS sites (
      id ${ID},
      admin_id ${BIG} NOT NULL REFERENCES admins(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      public_key TEXT NOT NULL UNIQUE,
      secret_key_hash TEXT,
      allowed_origins TEXT NOT NULL DEFAULT '[]',
      business_info TEXT NOT NULL DEFAULT '',
      knowledge TEXT NOT NULL DEFAULT '',
      settings TEXT NOT NULL DEFAULT '{}',
      daily_token_limit ${BIG} NOT NULL DEFAULT 200000,
      active INTEGER NOT NULL DEFAULT 1,
      created_at ${BIG} NOT NULL,
      updated_at ${BIG} NOT NULL
    );
    CREATE TABLE IF NOT EXISTS conversations (
      id TEXT PRIMARY KEY,
      site_id ${BIG} NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
      channel TEXT NOT NULL,
      origin TEXT,
      ip_hash TEXT,
      message_count INTEGER NOT NULL DEFAULT 0,
      created_at ${BIG} NOT NULL,
      last_at ${BIG} NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_conv_site ON conversations(site_id, last_at);
    CREATE TABLE IF NOT EXISTS messages (
      id ${ID},
      conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
      role TEXT NOT NULL CHECK (role IN ('user','assistant')),
      content TEXT NOT NULL,
      created_at ${BIG} NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_msg_conv ON messages(conversation_id, id);
    CREATE TABLE IF NOT EXISTS tickets (
      id ${ID},
      site_id ${BIG} NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
      conversation_id TEXT,
      category TEXT NOT NULL,
      urgency TEXT NOT NULL,
      summary TEXT NOT NULL,
      customer_name TEXT,
      customer_contact TEXT,
      status TEXT NOT NULL DEFAULT 'open',
      created_at ${BIG} NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_ticket_site ON tickets(site_id, created_at);
    CREATE TABLE IF NOT EXISTS usage (
      site_id ${BIG} NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
      day TEXT NOT NULL,
      tokens ${BIG} NOT NULL DEFAULT 0,
      requests ${BIG} NOT NULL DEFAULT 0,
      PRIMARY KEY (site_id, day)
    );
    CREATE TABLE IF NOT EXISTS audit_log (
      id ${ID},
      admin_id ${BIG},
      action TEXT NOT NULL,
      detail TEXT,
      ip_hash TEXT,
      created_at ${BIG} NOT NULL
    );
    CREATE TABLE IF NOT EXISTS rate_limits (
      key TEXT PRIMARY KEY,
      hits INTEGER NOT NULL,
      reset_at ${BIG} NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_rate_reset ON rate_limits(reset_at);
    CREATE TABLE IF NOT EXISTS login_failures (
      key TEXT PRIMARY KEY,
      n INTEGER NOT NULL,
      first_at ${BIG} NOT NULL,
      until_at ${BIG} NOT NULL
    );
    CREATE TABLE IF NOT EXISTS ticket_notes (
      id ${ID},
      ticket_id ${BIG} NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
      author TEXT NOT NULL,
      kind TEXT NOT NULL CHECK (kind IN ('note','reply')),
      body TEXT NOT NULL,
      delivery TEXT,
      created_at ${BIG} NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_notes_ticket ON ticket_notes(ticket_id, id);
    CREATE TABLE IF NOT EXISTS unanswered (
      id ${ID},
      site_id ${BIG} NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
      conversation_id TEXT,
      question TEXT NOT NULL,
      resolved INTEGER NOT NULL DEFAULT 0,
      created_at ${BIG} NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_unans_site ON unanswered(site_id, created_at);
    CREATE TABLE IF NOT EXISTS handoffs (
      conversation_id TEXT PRIMARY KEY REFERENCES conversations(id) ON DELETE CASCADE,
      site_id ${BIG} NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
      handoff_id TEXT NOT NULL,
      status TEXT NOT NULL,
      http_status INTEGER NOT NULL DEFAULT 0,
      attempts INTEGER NOT NULL DEFAULT 0,
      created_at ${BIG} NOT NULL,
      updated_at ${BIG} NOT NULL
    );
    CREATE TABLE IF NOT EXISTS ai_usage (
      day TEXT PRIMARY KEY,
      calls ${BIG} NOT NULL DEFAULT 0,
      tokens ${BIG} NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS services (
      id ${ID},
      site_id ${BIG} NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      duration_min INTEGER NOT NULL,
      price TEXT NOT NULL DEFAULT '',
      active INTEGER NOT NULL DEFAULT 1
    );
    CREATE INDEX IF NOT EXISTS idx_services_site ON services(site_id);
    CREATE TABLE IF NOT EXISTS staff (
      id ${ID},
      site_id ${BIG} NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      schedule TEXT NOT NULL DEFAULT '{}',
      service_ids TEXT NOT NULL DEFAULT '[]',
      active INTEGER NOT NULL DEFAULT 1
    );
    CREATE INDEX IF NOT EXISTS idx_staff_site ON staff(site_id);
    CREATE TABLE IF NOT EXISTS closures (
      site_id ${BIG} NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
      day TEXT NOT NULL,
      staff_id ${BIG} NOT NULL DEFAULT 0,
      PRIMARY KEY (site_id, day, staff_id)
    );
    CREATE TABLE IF NOT EXISTS appointments (
      id ${ID},
      site_id ${BIG} NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
      service_id ${BIG} NOT NULL,
      staff_id ${BIG} NOT NULL,
      service_name TEXT NOT NULL,
      staff_name TEXT NOT NULL,
      conversation_id TEXT,
      customer_name TEXT NOT NULL,
      customer_phone TEXT NOT NULL,
      note TEXT NOT NULL DEFAULT '',
      source TEXT NOT NULL,
      starts_at ${BIG} NOT NULL,
      ends_at ${BIG} NOT NULL,
      status TEXT NOT NULL,
      reminded_at ${BIG},
      created_at ${BIG} NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_appt_site ON appointments(site_id, starts_at);
    CREATE INDEX IF NOT EXISTS idx_appt_conv ON appointments(conversation_id);
    CREATE TABLE IF NOT EXISTS booking_slots (
      staff_id ${BIG} NOT NULL,
      slot ${BIG} NOT NULL,
      appointment_id ${BIG} NOT NULL REFERENCES appointments(id) ON DELETE CASCADE,
      PRIMARY KEY (staff_id, slot)
    );
    CREATE INDEX IF NOT EXISTS idx_slots_appt ON booking_slots(appointment_id);
    CREATE TABLE IF NOT EXISTS whatsapp_accounts (
      site_id ${BIG} PRIMARY KEY REFERENCES sites(id) ON DELETE CASCADE,
      phone_number_id TEXT NOT NULL UNIQUE,
      waba_id TEXT NOT NULL,
      token_enc TEXT NOT NULL,
      display_phone TEXT,
      verified_name TEXT,
      reminder_template TEXT NOT NULL DEFAULT '',
      reminder_lang TEXT NOT NULL DEFAULT 'az',
      last_error TEXT,
      last_error_at ${BIG},
      created_at ${BIG} NOT NULL
    );
    CREATE TABLE IF NOT EXISTS whatsapp_seen (
      message_id TEXT PRIMARY KEY,
      created_at ${BIG} NOT NULL
    );
  `;
}

// Columns added after the first release. Applied idempotently on every start.
function migrations(dialect) {
  const BIG = dialect === 'pg' ? 'BIGINT' : 'INTEGER';
  return [
    ['admins', 'account_id', `${BIG} REFERENCES admins(id) ON DELETE CASCADE`],
    ['admins', 'role', "TEXT NOT NULL DEFAULT 'owner'"],
    ['admins', 'totp_secret', 'TEXT'],
    ['admins', 'totp_enabled', 'INTEGER NOT NULL DEFAULT 0'],
    ['admins', 'totp_last', `${BIG} NOT NULL DEFAULT 0`],
    ['sites', 'faq', "TEXT NOT NULL DEFAULT '[]'"],
    ['conversations', 'lang', 'TEXT'],
    ['conversations', 'archived', 'INTEGER NOT NULL DEFAULT 0'],
    ['tickets', 'archived', 'INTEGER NOT NULL DEFAULT 0'],
    ['conversations', 'bot_paused_until', `${BIG} NOT NULL DEFAULT 0`],
  ];
}

async function migrate(be) {
  const existing = new Set();
  if (be.dialect === 'pg') {
    for (const r of await be.all("SELECT table_name t, column_name c FROM information_schema.columns WHERE table_schema = current_schema()", [])) existing.add(r.t + '.' + r.c);
  } else {
    for (const t of ['admins', 'sites', 'conversations', 'tickets']) {
      for (const r of await be.all(`PRAGMA table_info(${t})`, [])) existing.add(t + '.' + r.name);
    }
  }
  for (const [table, col, def] of migrations(be.dialect)) {
    if (existing.has(table + '.' + col)) continue;
    try {
      await be.exec(`ALTER TABLE ${table} ADD COLUMN ${be.dialect === 'pg' ? 'IF NOT EXISTS ' : ''}${col} ${def}`);
    } catch (e) {
      if (!/duplicate|already exists/i.test(e.message)) throw e; // a concurrent cold start added it first
    }
  }
}

// ---------------- SQLite backend ----------------
function sqliteBackend(dbPath) {
  const origEmit = process.emitWarning;
  process.emitWarning = function (warning, ...args) {
    const msg = typeof warning === 'string' ? warning : warning?.message;
    if (msg && msg.includes('SQLite is an experimental feature')) return;
    return origEmit.call(process, warning, ...args);
  };
  const { DatabaseSync } = require('node:sqlite');
  if (dbPath !== ':memory:') fs.mkdirSync(path.dirname(path.resolve(dbPath)), { recursive: true });
  const d = new DatabaseSync(dbPath);
  d.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
  const cache = new Map();
  const stmt = (sql) => {
    let s = cache.get(sql);
    if (!s) { s = d.prepare(sql); cache.set(sql, s); }
    return s;
  };
  return {
    dialect: 'sqlite',
    async exec(sql) { d.exec(sql); },
    async all(sql, params) { return stmt(sql).all(...params); },
    async run(sql, params) {
      if (/\bRETURNING\b/i.test(sql)) {
        const rows = stmt(sql).all(...params);
        return { changes: rows.length, rows };
      }
      const info = stmt(sql).run(...params);
      return { changes: Number(info.changes), rows: [] };
    },
    async close() { d.close(); },
  };
}

// ---------------- PostgreSQL backend ----------------
function toPg(sql) {
  let i = 0;
  return sql.replace(/\?/g, () => '$' + (++i));
}
function pgBackend(url) {
  const pg = require('pg');
  pg.types.setTypeParser(20, (v) => Number(v)); // int8 → number (timestamps, counts)
  pg.types.setTypeParser(1700, (v) => Number(v)); // numeric → number (SUM)
  const local = /@(localhost|127\.0\.0\.1)[:/]/.test(url);
  const pool = new pg.Pool({
    connectionString: url,
    max: Number(process.env.PG_POOL_MAX || 3),
    idleTimeoutMillis: 10_000,
    connectionTimeoutMillis: 10_000,
    ssl: local || /sslmode=disable/.test(url) ? false : { rejectUnauthorized: true },
  });
  pool.on('error', (e) => console.error('[pg] pool error:', e.message));
  return {
    dialect: 'pg',
    async exec(sql) { await pool.query(sql); },
    async all(sql, params) { return (await pool.query(toPg(sql), params)).rows; },
    async run(sql, params) {
      const r = await pool.query(toPg(sql), params);
      return { changes: r.rowCount || 0, rows: r.rows || [] };
    },
    async close() { await pool.end(); },
  };
}

// ---------------- public API ----------------
function databaseUrl() {
  return process.env.DATABASE_URL || process.env.POSTGRES_URL || '';
}

async function init(sqlitePath) {
  if (initPromise) return initPromise;
  initPromise = (async () => {
    const url = databaseUrl();
    backend = url ? pgBackend(url) : sqliteBackend(sqlitePath);
    await backend.exec(schema(backend.dialect));
    await migrate(backend);
    return backend;
  })().catch((e) => { initPromise = null; backend = null; throw e; });
  return initPromise;
}

function b() {
  if (!backend) throw new Error('DB not initialised');
  return backend;
}

const all = (sql, ...params) => b().all(sql, params);
const one = async (sql, ...params) => (await b().all(sql, params))[0];
const run = (sql, ...params) => b().run(sql, params);
const exec = (sql) => b().exec(sql);
const dialect = () => b().dialect;

async function close() {
  if (backend) await backend.close();
  backend = null;
  initPromise = null;
}

module.exports = { init, all, one, run, exec, close, now, dialect };
