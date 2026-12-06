(function () {
  'use strict';
  var cfg;
  try { cfg = JSON.parse(document.querySelector('meta[name="cb-config"]').getAttribute('content')); } catch (e) { return; }

  var $messages = document.getElementById('messages');
  var $form = document.getElementById('form');
  var $input = document.getElementById('input');
  var $send = document.getElementById('send');
  var STORE_KEY = 'cb:' + cfg.pk;
  var busy = false;

  document.getElementById('botName').textContent = cfg.botName;
  if (/^#[0-9a-f]{6}$/i.test(cfg.primaryColor)) document.documentElement.style.setProperty('--c', cfg.primaryColor);
  document.getElementById('closeBtn').addEventListener('click', function () { parent.postMessage({ type: 'cb:close' }, '*'); });
  // Non-sensitive look & feel for the loader button.
  parent.postMessage({ type: 'cb:config', primaryColor: cfg.primaryColor, position: cfg.position }, '*');

  // --- Token handling: reuse a still-valid token from a previous visit to keep history ---
  function tokenExp(t) {
    try {
      var b = t.split('.')[0].replace(/-/g, '+').replace(/_/g, '/');
      return JSON.parse(atob(b)).exp || 0;
    } catch (e) { return 0; }
  }
  var token = cfg.token;
  var resumed = false;
  try {
    var stored = localStorage.getItem(STORE_KEY);
    if (stored && tokenExp(stored) > Date.now() / 1000 + 300) { token = stored; resumed = true; }
    else localStorage.setItem(STORE_KEY, token);
  } catch (e) { /* storage blocked: fine, history just won't persist */ }

  // --- Safe rendering: build DOM nodes only, never innerHTML with model output ---
  function appendInline(parent, text) {
    var re = /(\*\*[^*]+\*\*)|\[([^\]]{1,200})\]\((https?:\/\/[^\s)]+)\)|(https?:\/\/[^\s<>()]+[^\s<>().,!?;:])/g;
    var last = 0, m;
    while ((m = re.exec(text))) {
      if (m.index > last) parent.appendChild(document.createTextNode(text.slice(last, m.index)));
      if (m[1]) {
        var b = document.createElement('strong'); b.textContent = m[1].slice(2, -2); parent.appendChild(b);
      } else {
        var href = m[3] || m[4];
        var a = document.createElement('a');
        try { var u = new URL(href); if (u.protocol !== 'https:' && u.protocol !== 'http:') throw 0; a.href = u.href; } catch (e) { parent.appendChild(document.createTextNode(m[0])); last = re.lastIndex; continue; }
        a.textContent = m[2] || href; a.target = '_blank'; a.rel = 'noopener noreferrer nofollow';
        parent.appendChild(a);
      }
      last = re.lastIndex;
    }
    if (last < text.length) parent.appendChild(document.createTextNode(text.slice(last)));
  }
  function render(el, text) {
    var lines = String(text).split('\n');
    var list = null;
    lines.forEach(function (line, i) {
      var li = /^\s*(?:[-*•]|\d+[.)])\s+(.*)$/.exec(line);
      if (li) {
        if (!list) { list = document.createElement('ul'); el.appendChild(list); }
        var item = document.createElement('li'); appendInline(item, li[1]); list.appendChild(item);
        return;
      }
      list = null;
      var h = /^#{1,4}\s+(.*)$/.exec(line);
      if (h) { var s = document.createElement('strong'); s.textContent = h[1]; el.appendChild(s); }
      else appendInline(el, line);
      if (i < lines.length - 1) el.appendChild(document.createTextNode('\n'));
    });
  }
  function add(role, text) {
    var div = document.createElement('div');
    div.className = 'msg ' + role;
    if (role === 'bot') render(div, text); else div.textContent = text;
    $messages.appendChild(div);
    $messages.scrollTop = $messages.scrollHeight;
    return div;
  }
  function typing() {
    var div = document.createElement('div');
    div.className = 'msg bot';
    var span = document.createElement('span');
    span.className = 'typing';
    for (var i = 0; i < 3; i++) span.appendChild(document.createElement('i'));
    div.appendChild(span);
    $messages.appendChild(div);
    $messages.scrollTop = $messages.scrollHeight;
    return div;
  }

  function api(method, path, body) {
    return fetch(path, {
      method: method,
      headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + token, 'X-Site-Key': cfg.pk },
      body: body ? JSON.stringify(body) : undefined,
      credentials: 'omit',
      cache: 'no-store',
    }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (data) { return { ok: r.ok, status: r.status, data: data }; });
    });
  }

  function resetToken() {
    token = cfg.token;
    try { localStorage.setItem(STORE_KEY, token); } catch (e) { /* ignore */ }
  }

  // --- Init ---
  if (cfg.welcomeMessage) add('bot', cfg.welcomeMessage);
  if (resumed) {
    api('GET', '/api/widget/history').then(function (r) {
      if (!r.ok) { resetToken(); return; }
      (r.data.messages || []).forEach(function (m) { add(m.role === 'user' ? 'user' : 'bot', m.content); });
    }).catch(function () {});
  }

  function send(text) {
    if (busy) return;
    busy = true; $send.disabled = true;
    add('user', text);
    var t = typing();
    api('POST', '/api/widget/chat', { message: text }).then(function (r) {
      t.remove();
      if (r.ok) { add('bot', r.data.reply); return; }
      if (r.data && r.data.code === 'token') { resetToken(); add('err', 'Sessiya yeniləndi, mesajı bir daha göndərin.'); return; }
      add('err', (r.data && r.data.error) || 'Xəta baş verdi.');
    }).catch(function () {
      t.remove(); add('err', 'Bağlantı xətası. İnterneti yoxlayın.');
    }).then(function () {
      busy = false; $send.disabled = false; $input.focus();
    });
  }

  $form.addEventListener('submit', function (e) {
    e.preventDefault();
    var text = $input.value.trim();
    if (!text) return;
    $input.value = ''; $input.style.height = '';
    send(text.slice(0, 2000));
  });
  $input.addEventListener('keydown', function (e) {
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); $form.requestSubmit(); }
  });
  $input.addEventListener('input', function () {
    $input.style.height = 'auto';
    $input.style.height = Math.min($input.scrollHeight, 120) + 'px';
  });
})();
