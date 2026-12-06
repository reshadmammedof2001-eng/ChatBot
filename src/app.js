'use strict';
const express = require('express');
const helmet = require('helmet');
const path = require('node:path');
const { config } = require('./config');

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

  app.use('/api/widget', express.json({ limit: '16kb', strict: true }));
  app.use('/', require('./routes/widget'));
  app.use('/api/v1', express.json({ limit: '32kb', strict: true }), require('./routes/api'));
  app.use('/admin/api', express.json({ limit: '1mb', strict: true }), require('./routes/admin'));

  const staticOpts = { index: 'index.html', dotfiles: 'deny', maxAge: config.isProd ? '1h' : 0 };
  app.use('/admin', express.static(path.join(__dirname, '..', 'public', 'admin'), staticOpts));
  app.use('/static/embed', express.static(path.join(__dirname, '..', 'public', 'embed'), { ...staticOpts, index: false }));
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
