/*!
 * Secure Chatbot widget loader.
 * Usage:  <script src="https://BOT-SERVER/widget.js" data-site-key="pk_..." async></script>
 * The chat itself runs inside a sandboxed iframe served from the bot server, so the host
 * page never touches tokens, and the bot never touches the host page's DOM or cookies.
 */
(function () {
  'use strict';
  if (window.__secureChatbotLoaded) return;
  window.__secureChatbotLoaded = true;

  var script = document.currentScript || (function () {
    var s = document.querySelectorAll('script[data-site-key]');
    return s[s.length - 1];
  })();
  if (!script) return;
  var siteKey = script.getAttribute('data-site-key') || '';
  if (!/^pk_[A-Za-z0-9_-]{10,64}$/.test(siteKey)) { console.warn('[chatbot] invalid data-site-key'); return; }
  var base;
  try { base = new URL(script.src).origin; } catch (e) { return; }

  var COLOR_RE = /^#[0-9a-fA-F]{6}$/;
  var color = COLOR_RE.test(script.getAttribute('data-color') || '') ? script.getAttribute('data-color') : '#2563eb';
  var side = script.getAttribute('data-position') === 'left' ? 'left' : 'right';

  var host = document.createElement('div');
  host.setAttribute('data-secure-chatbot', '');
  var root = host.attachShadow ? host.attachShadow({ mode: 'closed' }) : host;

  var style = document.createElement('style');
  style.textContent =
    ':host{all:initial}' +
    '.btn{position:fixed;bottom:20px;width:60px;height:60px;border-radius:50%;border:0;cursor:pointer;' +
    'box-shadow:0 6px 24px rgba(0,0,0,.25);display:flex;align-items:center;justify-content:center;z-index:2147483646;transition:transform .2s}' +
    '.btn:hover{transform:scale(1.07)}.btn:focus-visible{outline:3px solid #fff;outline-offset:2px}' +
    '.btn svg{width:28px;height:28px;fill:#fff}' +
    '.frame{position:fixed;bottom:92px;width:380px;height:600px;max-height:calc(100vh - 110px);max-width:calc(100vw - 24px);' +
    'border:0;border-radius:16px;box-shadow:0 12px 48px rgba(0,0,0,.28);z-index:2147483647;background:#fff;display:none}' +
    '.frame.open{display:block}' +
    '@media (max-width:480px){.frame{bottom:0;left:0!important;right:0!important;width:100vw;height:100%;max-height:100vh;max-width:100vw;border-radius:0}}';
  root.appendChild(style);

  var btn = document.createElement('button');
  btn.className = 'btn';
  btn.type = 'button';
  btn.setAttribute('aria-label', 'Chat');
  btn.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3C6.5 3 2 6.9 2 11.6c0 2.5 1.3 4.8 3.4 6.4L4.6 22l4.3-2.3c1 .3 2 .4 3.1.4 5.5 0 10-3.9 10-8.6S17.5 3 12 3z"/></svg>';

  var frame = document.createElement('iframe');
  frame.className = 'frame';
  frame.title = 'Chat';
  frame.setAttribute('sandbox', 'allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox');
  frame.setAttribute('referrerpolicy', 'strict-origin');
  frame.setAttribute('allow', '');
  frame.setAttribute('loading', 'lazy');

  function applyLook() {
    btn.style.background = color;
    btn.style[side] = '20px';
    btn.style[side === 'left' ? 'right' : 'left'] = 'auto';
    frame.style[side] = '20px';
    frame.style[side === 'left' ? 'right' : 'left'] = 'auto';
  }
  applyLook();

  var loaded = false;
  function toggle(open) {
    if (!loaded) { frame.src = base + '/embed/' + encodeURIComponent(siteKey); loaded = true; }
    var willOpen = typeof open === 'boolean' ? open : !frame.classList.contains('open');
    frame.classList.toggle('open', willOpen);
    btn.setAttribute('aria-expanded', String(willOpen));
  }
  btn.addEventListener('click', function () { toggle(); });

  // Only accept messages from our own iframe & origin.
  window.addEventListener('message', function (ev) {
    if (ev.origin !== base || ev.source !== frame.contentWindow) return;
    var d = ev.data;
    if (!d || typeof d !== 'object') return;
    if (d.type === 'cb:close') toggle(false);
    if (d.type === 'cb:config') {
      if (COLOR_RE.test(d.primaryColor)) color = d.primaryColor;
      if (d.position === 'left' || d.position === 'right') side = d.position;
      applyLook();
    }
  });

  root.appendChild(frame);
  root.appendChild(btn);
  (document.body || document.documentElement).appendChild(host);

  // Small public API: window.SecureChatbot.open() / .close()
  window.SecureChatbot = { open: function () { toggle(true); }, close: function () { toggle(false); } };
})();
