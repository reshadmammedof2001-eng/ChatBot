'use strict';
// Rate limiting backed by the database, so limits hold across serverless instances (Vercel)
// and process restarts. Keys are hashed: raw IP addresses are never stored.
const base = require('express-rate-limit');
const db = require('./db');
const { sha256 } = require('./security');

class DbStore {
  constructor(name) {
    this.name = name;
    this.localKeys = false;
    this.prefix = name + ':';
  }

  init(options) { this.windowMs = options.windowMs; }

  key(k) { return this.prefix + sha256(String(k)).slice(0, 40); }

  async get(key) {
    const row = await db.one('SELECT hits, reset_at FROM rate_limits WHERE key = ?', this.key(key));
    if (!row || row.reset_at <= Date.now()) return undefined;
    return { totalHits: Number(row.hits), resetTime: new Date(Number(row.reset_at)) };
  }

  async increment(key) {
    const now = Date.now();
    const reset = now + this.windowMs;
    // Atomic upsert: starts a new window when the previous one has expired.
    const r = await db.run(`INSERT INTO rate_limits (key, hits, reset_at) VALUES (?, 1, ?)
      ON CONFLICT (key) DO UPDATE SET
        hits = CASE WHEN rate_limits.reset_at <= ? THEN 1 ELSE rate_limits.hits + 1 END,
        reset_at = CASE WHEN rate_limits.reset_at <= ? THEN ? ELSE rate_limits.reset_at END
      RETURNING hits, reset_at`, this.key(key), reset, now, now, reset);
    const row = r.rows[0];
    return { totalHits: Number(row.hits), resetTime: new Date(Number(row.reset_at)) };
  }

  async decrement(key) {
    await db.run('UPDATE rate_limits SET hits = hits - 1 WHERE key = ? AND hits > 0', this.key(key));
  }

  async resetKey(key) {
    await db.run('DELETE FROM rate_limits WHERE key = ?', this.key(key));
  }
}

/** rateLimit({ name: 'unique-name', ...express-rate-limit options }) */
function rateLimit({ name, ...opts }) {
  if (!name) throw new Error('rateLimit: name is required');
  return base.rateLimit({ standardHeaders: 'draft-7', legacyHeaders: false, ...opts, store: new DbStore(name) });
}

// Express 4 does not forward rejected promises to the error handler; wrap every handler.
function wrap(fn) {
  if (typeof fn !== 'function' || fn.length === 4) return fn;
  return function wrapped(req, res, next) {
    try {
      const r = fn(req, res, next);
      if (r && typeof r.then === 'function') r.catch(next);
    } catch (e) { next(e); }
  };
}
function asyncRouter(router) {
  for (const m of ['get', 'post', 'put', 'patch', 'delete', 'use']) {
    const orig = router[m].bind(router);
    router[m] = (...args) => orig(...args.map(wrap));
  }
  return router;
}

module.exports = { rateLimit, ipKeyGenerator: base.ipKeyGenerator, DbStore, asyncRouter, wrap };
