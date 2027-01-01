'use strict';
// Meta webhook for all connected WhatsApp numbers: /api/whatsapp/webhook
const express = require('express');
const { asyncRouter } = require('../ratelimit');
const { safeEqual } = require('../security');
const { background } = require('../bot');
const whatsapp = require('../whatsapp');

const router = asyncRouter(express.Router());

router.get('/webhook', (req, res) => {
  const token = req.query['hub.verify_token'], challenge = req.query['hub.challenge'];
  if (!whatsapp.configured() || req.query['hub.mode'] !== 'subscribe' || typeof token !== 'string' || !safeEqual(token, process.env.WHATSAPP_VERIFY_TOKEN)
    || !/^[A-Za-z0-9_-]{1,200}$/.test(String(challenge))) return res.status(403).json({ error: 'Forbidden' });
  res.type('text/plain').send(String(challenge));
});

// The signature covers the exact bytes, so the body is read raw and parsed only after the check.
router.post('/webhook', express.raw({ type: () => true, limit: '3mb' }), (req, res) => {
  if (!whatsapp.configured() || !whatsapp.validSignature(req.body, req.get('x-hub-signature-256'))) return res.status(401).json({ error: 'Invalid signature' });
  let body;
  try { body = JSON.parse(req.body.toString('utf8')); } catch { return res.status(400).json({ error: 'Invalid JSON' }); }
  background(whatsapp.receive(body).catch((e) => console.error('[whatsapp]', e.message)));
  res.json({ ok: true }); // answer Meta at once; the replies are sent in the background
});

module.exports = router;
