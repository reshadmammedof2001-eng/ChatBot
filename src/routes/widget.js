'use strict';
const express = require('express');
const fs = require('node:fs');
const path = require('node:path');
const { rateLimit, ipKeyGenerator, asyncRouter } = require('../ratelimit');
const { config } = require('../config');
const sites = require('../sites');
const bot = require('../bot');
const { signToken, verifyToken, originAllowed, normalizeOrigin, randomToken, ipHash } = require('../security');

const router = asyncRouter(express.Router());
const PUBLIC_DIR = path.join(__dirname, '..', '..', 'web');
const { stamp } = require('../assets');
const EMBED_TEMPLATE = stamp(fs.readFileSync(path.join(PUBLIC_DIR, 'embed', 'embed.html'), 'utf8'), '/static/embed/', 'embed');

function escapeHtmlAttr(s) {
  return String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/'/g, '&#39;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

// Loader script: can be included from any site.
router.get('/widget.js', (req, res) => {
  res.set({
    'Content-Type': 'application/javascript; charset=utf-8',
    'Cache-Control': 'public, max-age=300',
    'Cross-Origin-Resource-Policy': 'cross-origin',
    'Access-Control-Allow-Origin': '*',
  });
  res.sendFile(path.join(PUBLIC_DIR, 'widget.js'));
});

// Token minting is cheap to script, so limit it per IP and per IP+site.
const embedLimiter = rateLimit({
  name: 'w-embed',
  windowMs: 10 * 60_000, limit: 30, standardHeaders: 'draft-7', legacyHeaders: false,
  keyGenerator: (req) => ipKeyGenerator(req.ip) + '|' + String(req.params.pk).slice(0, 80),
  message: 'Too many requests',
});

// The chat UI, loaded inside an iframe on the customer's site.
// Browser-enforced protection: CSP frame-ancestors = the site's allowed origins.
// The loader sets referrerpolicy="strict-origin" on the iframe, so real browsers always send the parent origin.
router.get('/embed/:pk', embedLimiter, async (req, res, next) => {
  try {
  const site = await sites.byPublicKey(req.params.pk);
  if (!site) return res.status(404).type('text').send('Not found');
  if (!site.allowed_origins.length) {
    return res.status(403).type('text').send('Bu sayt üçün icazəli domen təyin edilməyib (admin paneldə "İcazəli domenlər").');
  }

  const fetchDest = req.get('sec-fetch-dest');
  if (fetchDest && fetchDest !== 'iframe') return res.status(403).type('text').send('Yalnız iframe daxilində işləyir.');

  const referer = req.get('referer');
  const parentOrigin = referer ? normalizeOrigin(referer) : null;
  if (!parentOrigin || !originAllowed(parentOrigin, site.allowed_origins)) {
    return res.status(403).type('text').send('Bu domen üçün icazə yoxdur.');
  }

  let cfg;
  if (!site.active) {
    // Deactivated: show a clear message inside the widget; no chat token is issued.
    cfg = { ...sites.publicConfig(site), inactive: true, token: '', pk: site.public_key, po: parentOrigin };
  } else {
    const conversationId = 'w' + site.id + ':' + randomToken(18);
    const token = signToken({
      s: site.id,
      c: conversationId,
      o: parentOrigin,
      exp: Math.floor(Date.now() / 1000) + config.limits.widgetTokenTtlSec,
    });
    cfg = { ...sites.publicConfig(site), token, pk: site.public_key, po: parentOrigin };
  }

  const frameAncestors = site.allowed_origins.join(' ');
  res.set({
    'Content-Security-Policy': [
      "default-src 'none'",
      "script-src 'self'",
      "style-src 'self'",
      "img-src 'self' data:",
      "connect-src 'self'",
      "base-uri 'none'",
      "form-action 'none'",
      `frame-ancestors ${frameAncestors}`,
    ].join('; '),
    'Cache-Control': 'no-store',
    'Referrer-Policy': 'no-referrer',
  });
  res.removeHeader('X-Frame-Options');
  const attr = escapeHtmlAttr(JSON.stringify(cfg));
  res.type('html').send(EMBED_TEMPLATE.replace('__CONFIG__', () => attr));
  } catch (e) { next(e); }
});

// ---- Widget JSON API (called only from our own iframe => same origin) ----
const ipLimiter = rateLimit({
  name: 'w-ip',
  windowMs: 60_000, limit: config.limits.widgetPerMinutePerIp, keyGenerator: (req) => ipKeyGenerator(req.ip), standardHeaders: 'draft-7', legacyHeaders: false,
  message: { error: 'Too many requests', code: 'rate' },
});
const convLimiter = rateLimit({
  name: 'w-conv',
  windowMs: 60_000, limit: config.limits.widgetPerMinutePerConversation, standardHeaders: 'draft-7', legacyHeaders: false,
  keyGenerator: (req) => 'c:' + (req.widget?.c || 'none'),
  message: { error: 'Too many requests', code: 'rate' },
});

// Only a page on the conversation's own (allowed) origin, without query string or fragment.
function pageUrlFor(raw, origin) {
  if (typeof raw !== 'string' || raw.length > 500) return origin || null;
  try {
    const u = new URL(raw);
    if (u.origin !== origin) return origin || null;
    return u.origin + u.pathname;
  } catch { return origin || null; }
}

async function requireWidget(req, res, next) {
  try {
  const origin = req.get('origin');
  if (origin !== config.publicOrigin) return res.status(403).json({ error: 'Forbidden', code: 'forbidden' });
  const auth = req.get('authorization') || '';
  const payload = verifyToken(auth.startsWith('Bearer ') ? auth.slice(7) : '');
  if (!payload) return res.status(401).json({ error: 'Session expired', code: 'token' });
  const site = await sites.byPublicKey(req.get('x-site-key'));
  if (!site || site.id !== payload.s) return res.status(401).json({ error: 'Invalid session', code: 'token' });
  if (!site.active) return res.status(403).json({ error: 'This chat is temporarily unavailable', code: 'inactive' });
  if (!payload.o || !originAllowed(payload.o, site.allowed_origins)) {
    return res.status(403).json({ error: 'This domain is no longer allowed', code: 'forbidden' });
  }
  req.widget = payload;
  req.site = site;
  } catch (e) { return next(e); }
  next();
}

router.post('/api/widget/chat', ipLimiter, requireWidget, convLimiter, async (req, res) => {
  const message = req.body?.message;
  if (typeof message !== 'string') return res.status(400).json({ error: 'message is required', code: 'empty' });
  try {
    const out = await bot.chat({
      site: req.site, conversationId: req.widget.c, message, channel: 'widget',
      meta: { origin: req.widget.o, ipHash: ipHash(req), pageUrl: pageUrlFor(req.body?.pageUrl, req.widget.o) },
      langHint: req.body?.lang, acceptLanguage: req.get('accept-language'),
    });
    res.json({ reply: out.reply, ticketId: out.ticketId, lang: out.lang });
  } catch (e) {
    if (e instanceof bot.ChatError) return res.status(e.status).json({ error: e.message, code: e.code });
    console.error('[widget/chat]', e);
    res.status(500).json({ error: 'Internal error', code: 'internal' });
  }
});

router.post('/api/widget/history', ipLimiter, requireWidget, async (req, res, next) => {
  try { res.json({ messages: await bot.history(req.widget.c, 50) }); } catch (e) { next(e); }
});

module.exports = router;
