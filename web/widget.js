/*!
 * Secure Chatbot widget loader.
 *
 *   <script src="https://BOT-SERVER/widget.js" data-site-key="pk_..." async></script>
 *
 * Optional attributes on the script tag:
 *   data-lang="az|tr|en|de|fr|es|ru"   widget language (default: the site's setting / visitor's browser)
 *   data-open="true"                   open the chat automatically after the page loads
 *   data-open-delay="5"                ...after N seconds (with data-open)
 *   data-button="false"                hide the round button (open the chat from your own buttons)
 *   data-position="left|right"         button side (default: admin panel setting)
 *
 * No-code buttons anywhere on the page:
 *   <a href="#" data-chatbot-open>Bizə yazın</a>
 *   <button data-chatbot-ask="Çatdırılma neçə günə olur?">Çatdırılma?</button>
 *
 * JavaScript API (window.SecureChatbot):
 *   open(), close(), toggle(), isOpen(), ask("text"), setLanguage("en"),
 *   on("ready"|"open"|"close"|"message"|"ticket", fn), off(event, fn)
 *   Calls made before the script has loaded can be queued:
 *     window.SecureChatbot = window.SecureChatbot || []; SecureChatbot.push(["open"]);
 *
 * The chat runs inside a sandboxed iframe on the bot server: the host page never sees tokens or
 * message text, and the bot never touches the host page's DOM or cookies.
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

  var LANGS = ['az', 'tr', 'en', 'de', 'fr', 'es', 'ru'];
  var COLOR_RE = /^#[0-9a-fA-F]{6}$/;
  var attr = function (n) { return script.getAttribute(n); };
  var color = COLOR_RE.test(attr('data-color') || '') ? attr('data-color') : '#2563eb';
  var sideFixed = attr('data-position') === 'left' || attr('data-position') === 'right';
  var side = attr('data-position') === 'left' ? 'left' : 'right';
  var lang = LANGS.indexOf(String(attr('data-lang') || '').toLowerCase()) >= 0 ? String(attr('data-lang')).toLowerCase() : '';
  var showButton = attr('data-button') !== 'false';

  var host = document.createElement('div');
  host.setAttribute('data-secure-chatbot', '');
  var root = host.attachShadow ? host.attachShadow({ mode: 'closed' }) : host;

  var style = document.createElement('style');
  style.textContent =
    ':host{all:initial}' +
    '.btn{position:fixed;bottom:20px;width:60px;height:60px;border-radius:50%;border:0;cursor:pointer;' +
    'box-shadow:0 6px 24px rgba(0,0,0,.25);display:flex;align-items:center;justify-content:center;z-index:2147483646;transition:transform .2s}' +
    '.btn:hover{transform:scale(1.07)}.btn:focus-visible{outline:3px solid #fff;outline-offset:2px}' +
    '.btn svg{width:28px;height:28px;fill:#fff}.btn.hidden{display:none}' +
    '.frame{position:fixed;bottom:92px;width:380px;height:600px;max-height:calc(100vh - 110px);max-width:calc(100vw - 24px);' +
    'border:0;border-radius:16px;box-shadow:0 12px 48px rgba(0,0,0,.28);z-index:2147483647;background:#fff;display:none}' +
    '.frame.open{display:block}.frame.nobtn{bottom:20px;max-height:calc(100vh - 40px)}' +
    '@media (max-width:480px){.frame,.frame.nobtn{bottom:0;left:0!important;right:0!important;width:100vw;height:100%;max-height:100vh;max-width:100vw;border-radius:0}}';
  root.appendChild(style);

  var btn = document.createElement('button');
  btn.className = 'btn' + (showButton ? '' : ' hidden');
  btn.type = 'button';
  btn.setAttribute('aria-label', 'Chat');
  btn.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3C6.5 3 2 6.9 2 11.6c0 2.5 1.3 4.8 3.4 6.4L4.6 22l4.3-2.3c1 .3 2 .4 3.1.4 5.5 0 10-3.9 10-8.6S17.5 3 12 3z"/></svg>';

  var frame = document.createElement('iframe');
  frame.className = 'frame' + (showButton ? '' : ' nobtn');
  frame.title = 'Chat';
  frame.setAttribute('sandbox', 'allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox');
  frame.setAttribute('referrerpolicy', 'strict-origin');
  frame.setAttribute('allow', '');

  function applyLook() {
    btn.style.background = color;
    btn.style[side] = '20px';
    btn.style[side === 'left' ? 'right' : 'left'] = 'auto';
    frame.style[side] = '20px';
    frame.style[side === 'left' ? 'right' : 'left'] = 'auto';
  }
  applyLook();

  // ---- events ----
  var handlers = {};
  function emit(name, data) {
    (handlers[name] || []).slice().forEach(function (fn) { try { fn(data || {}); } catch (e) { console.error(e); } });
    try { document.dispatchEvent(new CustomEvent('securechatbot:' + name, { detail: data || {} })); } catch (e) { /* old browser */ }
  }

  // ---- iframe ----
  var loaded = false, ready = false, outbox = [];
  function load() {
    if (loaded) return;
    loaded = true;
    frame.src = base + '/embed/' + encodeURIComponent(siteKey) + (lang ? '?lang=' + lang : '');
  }
  function post(msg) {
    if (ready && frame.contentWindow) frame.contentWindow.postMessage(msg, base);
    else { outbox.push(msg); load(); }
  }
  function isOpen() { return frame.classList.contains('open'); }
  function toggle(open) {
    load();
    var willOpen = typeof open === 'boolean' ? open : !isOpen();
    if (willOpen === isOpen()) return;
    frame.classList.toggle('open', willOpen);
    btn.setAttribute('aria-expanded', String(willOpen));
    emit(willOpen ? 'open' : 'close');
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
      if (!sideFixed && (d.position === 'left' || d.position === 'right')) side = d.position;
      applyLook();
    }
    if (d.type === 'cb:ready') {
      ready = true;
      // Page the visitor is on (no query/hash), so an operator knows the context of a handoff.
      frame.contentWindow.postMessage({ type: 'cb:page', url: location.origin + location.pathname }, base);
      var q = outbox; outbox = [];
      q.forEach(function (m) { frame.contentWindow.postMessage(m, base); });
      emit('ready');
    }
    // Only the fact that a message was exchanged is shared with the page, never its text.
    if (d.type === 'cb:message' && (d.role === 'user' || d.role === 'bot')) emit('message', { role: d.role });
    if (d.type === 'cb:ticket') emit('ticket', { id: Number(d.id) || null });
  });

  root.appendChild(frame);
  root.appendChild(btn);
  (document.body || document.documentElement).appendChild(host);

  // ---- public API ----
  var api = {
    open: function () { toggle(true); },
    close: function () { toggle(false); },
    toggle: function () { toggle(); },
    isOpen: isOpen,
    ask: function (text) {
      text = String(text == null ? '' : text).trim().slice(0, 2000);
      toggle(true);
      if (text) post({ type: 'cb:ask', text: text });
    },
    setLanguage: function (l) {
      l = String(l || '').toLowerCase();
      if (LANGS.indexOf(l) < 0) return;
      lang = l;
      if (loaded) post({ type: 'cb:lang', lang: l });
    },
    on: function (name, fn) { if (typeof fn === 'function') (handlers[name] = handlers[name] || []).push(fn); return api; },
    off: function (name, fn) { handlers[name] = (handlers[name] || []).filter(function (f) { return f !== fn; }); return api; },
    push: function (cmd) { run(cmd); },
    version: 2,
  };
  function run(cmd) {
    if (!cmd || !cmd.length || typeof api[cmd[0]] !== 'function' || cmd[0] === 'push') return;
    api[cmd[0]].apply(null, Array.prototype.slice.call(cmd, 1));
  }
  var queued = Array.isArray(window.SecureChatbot) ? window.SecureChatbot : [];
  window.SecureChatbot = api;
  queued.forEach(run);

  // ---- no-code buttons: data-chatbot-open / data-chatbot-ask ----
  document.addEventListener('click', function (e) {
    var el = e.target && e.target.closest ? e.target.closest('[data-chatbot-open],[data-chatbot-ask],a[href="#chatbot"]') : null;
    if (!el) return;
    e.preventDefault();
    var q = el.getAttribute('data-chatbot-ask');
    if (q) api.ask(q); else api.open();
  });

  if (attr('data-open') === 'true') {
    var delay = Math.min(Math.max(parseInt(attr('data-open-delay'), 10) || 0, 0), 600);
    setTimeout(function () { toggle(true); }, delay * 1000);
  }
})();
