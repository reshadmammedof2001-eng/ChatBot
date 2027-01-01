'use strict';
const express = require('express');
const helmet = require('helmet');
const path = require('node:path');
const { config } = require('./config');
const { safeEqual } = require('./security');
const { purge } = require('./maintenance');
const { sendReminders } = require('./whatsapp');
const fs = require('node:fs');
const { stamp } = require('./assets');

function createApp() {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', config.trustProxy);

  // Strict defaults for everything; /embed overrides frame-ancestors per site.
  app.use(helmet({
    contentSecurityPolicy: {
      useDefaults: false,
      directives: {
        defaultSrc: ["'none'"],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'"],
        imgSrc: ["'self'", 'data:'],
        connectSrc: ["'self'"],
        baseUri: ["'none'"],
        formAction: ["'self'"],
        frameAncestors: ["'none'"],
      },
    },
    crossOriginResourcePolicy: { policy: 'same-origin' },
    crossOriginEmbedderPolicy: false,
    referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
    strictTransportSecurity: config.isProd ? { maxAge: 31536000, includeSubDomains: true } : false,
  }));
  let warnedProxy = false;
  app.use((req, res, next) => {
    if (!warnedProxy && config.trustProxy === 0 && req.get('x-forwarded-for')) {
      warnedProxy = true;
      console.warn('⚠ X-Forwarded-For gəldi, amma TRUST_PROXY=0. Reverse proxy arxasındasınızsa TRUST_PROXY-ni proxy hop sayına bərabər edin, əks halda rate-limit bütün istifadəçiləri bir IP kimi sayacaq.');
    }
    res.set('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=()');
    next();
  });

  app.get('/healthz', (req, res) => res.json({ ok: true }));

  // Retention job, called daily by Vercel Cron with "Authorization: Bearer <CRON_SECRET>".
  app.get('/api/cron/purge', (req, res, next) => {
    const auth = req.get('authorization') || '';
    if (!config.cronSecret || !safeEqual(auth, 'Bearer ' + config.cronSecret)) return res.status(404).json({ error: 'Not found' });
    purge().then((r) => res.json({ ok: true, ...r })).catch(next);
  });

  // Appointment reminders for tomorrow over WhatsApp (daily, see vercel.json).
  app.get('/api/cron/reminders', (req, res, next) => {
    if (!config.cronSecret || !safeEqual(req.get('authorization') || '', 'Bearer ' + config.cronSecret)) return res.status(404).json({ error: 'Not found' });
    sendReminders().then((r) => res.json({ ok: true, ...r })).catch(next);
  });

  app.use('/api/whatsapp', require('./routes/whatsapp'));
  app.use('/api/widget', express.json({ limit: '16kb', strict: true }));
  app.use('/', require('./routes/widget'));
  app.use('/', require('./routes/install'));
  app.use('/api/v1', express.json({ limit: '32kb', strict: true }), require('./routes/api'));
  app.use('/admin/api', express.json({ limit: '3mb', strict: true }), require('./routes/admin'));

  // Files are always revalidated; HTML references them with ?v=<content hash>, so a deploy shows at once.
  const staticOpts = { index: false, dotfiles: 'deny', maxAge: 0 };
  const adminIndex = stamp(fs.readFileSync(path.join(__dirname, '..', 'web', 'admin', 'index.html'), 'utf8'), '/admin/', 'admin');
  app.get(['/admin', '/admin/', '/admin/index.html'], (req, res) => {
    if (req.path === '/admin') return res.redirect(301, '/admin/');
    res.set('Cache-Control', 'no-cache').type('html').send(adminIndex);
  });
  app.use('/admin', express.static(path.join(__dirname, '..', 'web', 'admin'), staticOpts));
  app.use('/static/install', express.static(path.join(__dirname, '..', 'web', 'install'), { ...staticOpts, index: false }));
  app.use('/static/embed', express.static(path.join(__dirname, '..', 'web', 'embed'), { ...staticOpts, index: false }));
  app.get('/', (req, res) => res.redirect('/admin/'));

  app.use((req, res) => res.status(404).json({ error: 'Not found' }));
  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    if (err.type === 'entity.too.large') return res.status(413).json({ error: 'Sorğu çox böyükdür' });
    if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'JSON yanlışdır' });
    console.error('[error]', err);
    res.status(500).json({ error: 'Daxili xəta' });
  });
  return app;
}

module.exports = { createApp };
