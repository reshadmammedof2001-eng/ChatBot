'use strict';
// Server-to-server REST API. Authenticated with the site's SECRET key (sk_...).
// The secret key must NEVER be placed in browser code.
const express = require('express');
const { rateLimit, ipKeyGenerator } = require('express-rate-limit');
const sites = require('../sites');
const bot = require('../bot');
const { sha256, randomToken, ipHash } = require('../security');

const router = express.Router();

const limiter = rateLimit({
  windowMs: 60_000, limit: 60, standardHeaders: 'draft-7', legacyHeaders: false,
  keyGenerator: (req) => (req.get('authorization') ? 'k:' + sha256(req.get('authorization')).slice(0, 32) : 'ip:' + ipKeyGenerator(req.ip)),
  message: { error: 'Rate limit exceeded' },
});

function requireSecretKey(req, res, next) {
  // Explicitly refuse browser calls carrying the secret key: it would mean the key is exposed.
  if (req.get('origin')) return res.status(403).json({ error: 'Secret key must not be used from a browser. Use the widget instead.' });
  const auth = req.get('authorization') || '';
  const key = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
  if (!/^sk_[A-Za-z0-9_-]{30,80}$/.test(key)) return res.status(401).json({ error: 'Invalid API key' });
  const site = sites.bySecretHash(sha256(key));
  if (!site) return res.status(401).json({ error: 'Invalid API key' });
  req.site = site;
  next();
}

// Per-IP limit BEFORE auth so rotating fake keys cannot bypass limiting.
const ipLimiter = rateLimit({
  windowMs: 60_000, limit: 120, standardHeaders: 'draft-7', legacyHeaders: false,
  keyGenerator: (req) => 'ip:' + ipKeyGenerator(req.ip), message: { error: 'Rate limit exceeded' },
});

router.use(ipLimiter, limiter, requireSecretKey);

/**
 * POST /api/v1/chat
 * body: { "message": "…", "conversation_id": "optional-your-id", "language": "optional az|tr|en|de|fr|es|ru" }
 * returns: { "reply": "…", "conversation_id": "…", "language": "en", "ticket_id"?: number }
 */
router.post('/chat', async (req, res) => {
  const { message } = req.body || {};
  let cid = req.body?.conversation_id;
  if (typeof message !== 'string') return res.status(400).json({ error: '"message" (string) is required' });
  if (cid !== undefined && (typeof cid !== 'string' || !/^[A-Za-z0-9_-]{8,64}$/.test(cid))) {
    return res.status(400).json({ error: '"conversation_id" must match ^[A-Za-z0-9_-]{8,64}$' });
  }
  cid = cid || randomToken(16);
  try {
    const out = await bot.chat({
      site: req.site,
      conversationId: `a${req.site.id}:${cid}`,
      message,
      channel: 'api',
      meta: { ipHash: ipHash(req) },
      langHint: req.body?.language, acceptLanguage: req.get('accept-language'),
    });
    res.json({ reply: out.reply, conversation_id: cid, language: out.lang, ticket_id: out.ticketId });
  } catch (e) {
    if (e instanceof bot.ChatError) return res.status(e.status).json({ error: e.message, code: e.code });
    console.error('[api/chat]', e);
    res.status(500).json({ error: 'Internal error' });
  }
});

/** GET /api/v1/conversations/:id/messages */
router.get('/conversations/:id/messages', (req, res) => {
  if (!/^[A-Za-z0-9_-]{8,64}$/.test(req.params.id)) return res.status(400).json({ error: 'bad id' });
  const full = `a${req.site.id}:${req.params.id}`;
  res.json({ messages: bot.history(full, 200) });
});

module.exports = router;
