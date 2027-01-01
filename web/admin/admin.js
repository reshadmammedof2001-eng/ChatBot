(function () {
  'use strict';
  var app = document.getElementById('app');
  var state = { email: null, csrf: null, role: 'owner', totp: false, status: null, sites: [], site: null, tab: 'settings', tf: { status: 'open' }, cf: {}, testCid: null, testLog: [], faqDraft: null };
  var LANG_OPTIONS = [
    ['auto', '🌍 Avtomatik (müştərinin dili)'], ['az', '🇦🇿 Azərbaycan'], ['tr', '🇹🇷 Türk'], ['en', '🇬🇧 İngilis'],
    ['de', '🇩🇪 Alman'], ['fr', '🇫🇷 Fransız'], ['es', '🇪🇸 İspan'], ['ru', '🇷🇺 Rus'],
  ];
  var WELCOME_LANGS = [
    ['tr', '🇹🇷 Türk', 'Merhaba! 👋 Size nasıl yardımcı olabilirim?'],
    ['en', '🇬🇧 İngilis', 'Hi! 👋 How can I help you?'],
    ['de', '🇩🇪 Alman', 'Hallo! 👋 Wie kann ich Ihnen helfen?'],
    ['fr', '🇫🇷 Fransız', 'Bonjour ! 👋 Comment puis-je vous aider ?'],
    ['es', '🇪🇸 İspan', '¡Hola! 👋 ¿En qué puedo ayudarte?'],
    ['ru', '🇷🇺 Rus', 'Здравствуйте! 👋 Чем могу помочь?'],
  ];
  var DAYS = [['mon', 'B.e'], ['tue', 'Ç.a'], ['wed', 'Ç'], ['thu', 'C.a'], ['fri', 'C'], ['sat', 'Ş'], ['sun', 'B']];
  var CATS = { problem: 'Problem', complaint: 'Şikayət', sales_lead: 'Sifariş / lead', callback: 'Geri zəng', question: 'Sual', other: 'Digər' };
  var URG = { low: 'Aşağı', normal: 'Normal', high: 'Yüksək' };
  var ROLE_LABEL = { owner: 'Sahib', editor: 'Redaktor', viewer: 'İzləyici' };
  var LANG_SHORT = { az: '🇦🇿 az', tr: '🇹🇷 tr', en: '🇬🇧 en', de: '🇩🇪 de', fr: '🇫🇷 fr', es: '🇪🇸 es', ru: '🇷🇺 ru' };

  // ---------- tiny DOM helper (textContent only — no innerHTML anywhere) ----------
  function h(tag, attrs) {
    var el = document.createElement(tag);
    var children = Array.prototype.slice.call(arguments, 2);
    if (attrs) Object.keys(attrs).forEach(function (k) {
      var v = attrs[k];
      if (v === null || v === undefined || v === false) return;
      if (k.slice(0, 2) === 'on') el.addEventListener(k.slice(2), v);
      else if (k === 'class') el.className = v;
      else if (k === 'style') el.style.cssText = v; // CSSOM: allowed by the strict CSP (style attributes are not)
      else if (k === 'value') el.value = v;
      else if (k === 'checked') el.checked = !!v;
      else el.setAttribute(k, v === true ? '' : v);
    });
    children.flat(Infinity).forEach(function (c) {
      if (c === null || c === undefined || c === false) return;
      el.appendChild(typeof c === 'string' || typeof c === 'number' ? document.createTextNode(String(c)) : c);
    });
    return el;
  }
  function mount(node) { app.replaceChildren(node); }
  // replaceChildren that accepts nested arrays / strings / nulls (the native one does not flatten arrays)
  function put(el) {
    var kids = Array.prototype.slice.call(arguments, 1).flat(Infinity).filter(function (c) { return c !== null && c !== undefined && c !== false; })
      .map(function (c) { return typeof c === 'string' || typeof c === 'number' ? document.createTextNode(String(c)) : c; });
    el.replaceChildren.apply(el, kids);
  }
  function fmtDate(ts) { return ts ? new Date(ts * 1000).toLocaleString() : ''; }
  function can(min) { var r = { owner: 3, editor: 2, viewer: 1 }; return (r[state.role] || 0) >= r[min]; }
  function opts(list, cur) {
    return list.map(function (o) { return h('option', { value: o[0], selected: String(cur || '') === o[0] ? true : null }, o[1]); });
  }
  // ---------- time zones (select instead of free text) ----------
  var TZ_POPULAR = [['Asia/Baku', 'Bakı'], ['Europe/Istanbul', 'İstanbul'], ['Europe/Moscow', 'Moskva'], ['Asia/Tbilisi', 'Tbilisi'], ['Asia/Dubai', 'Dubay'],
    ['Asia/Tashkent', 'Daşkənd'], ['Asia/Almaty', 'Almatı'], ['Europe/Kyiv', 'Kiyev'], ['Europe/London', 'London'], ['Europe/Berlin', 'Berlin'], ['Europe/Paris', 'Paris'],
    ['America/New_York', 'Nyu-York'], ['America/Los_Angeles', 'Los-Anceles'], ['UTC', 'UTC']];
  function tzOffset(tz) {
    try {
      var p = new Intl.DateTimeFormat('en-US', { timeZone: tz, timeZoneName: 'shortOffset' }).formatToParts(new Date());
      var n = p.filter(function (x) { return x.type === 'timeZoneName'; })[0];
      return n ? n.value.replace('GMT', 'UTC').replace(/^UTC$/, 'UTC+0') : '';
    } catch (e) { return ''; }
  }
  function tzNow(tz) {
    try {
      var p = new Intl.DateTimeFormat('en-US', { timeZone: tz, weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date());
      var g = function (t) { return (p.filter(function (x) { return x.type === t; })[0] || {}).value || ''; };
      var az = { Mon: 'Bazar ertəsi', Tue: 'Çərşənbə axşamı', Wed: 'Çərşənbə', Thu: 'Cümə axşamı', Fri: 'Cümə', Sat: 'Şənbə', Sun: 'Bazar' };
      return (az[g('weekday')] || g('weekday')) + ', ' + g('hour') + ':' + g('minute');
    } catch (e) { return ''; }
  }
  function tzSelect(cur) {
    cur = cur || 'Asia/Baku';
    var all = [];
    try { all = Intl.supportedValuesOf('timeZone'); } catch (e) { all = TZ_POPULAR.map(function (t) { return t[0]; }); }
    var known = TZ_POPULAR.map(function (t) { return t[0]; }).concat(all);
    var sel = h('select', null,
      known.indexOf(cur) < 0 ? h('option', { value: cur, selected: true }, cur + ' (' + tzOffset(cur) + ')') : null,
      h('optgroup', { label: 'Populyar' }, TZ_POPULAR.map(function (t) { return h('option', { value: t[0], selected: cur === t[0] ? true : null }, t[1] + ' (' + tzOffset(t[0]) + ')'); })),
      h('optgroup', { label: 'Bütün saat qurşaqları' }, all.filter(function (z) { return !TZ_POPULAR.some(function (t) { return t[0] === z; }); })
        .map(function (z) { return h('option', { value: z, selected: cur === z ? true : null }, z.replace(/_/g, ' ') + ' (' + tzOffset(z) + ')'); })));
    return sel;
  }

  function qs(obj) {
    return Object.keys(obj).filter(function (k) { return obj[k] !== '' && obj[k] !== undefined && obj[k] !== null; })
      .map(function (k) { return encodeURIComponent(k) + '=' + encodeURIComponent(obj[k]); }).join('&');
  }

  function api(method, path, body) {
    var headers = { 'Content-Type': 'application/json' };
    if (state.csrf) headers['X-CSRF-Token'] = state.csrf;
    return fetch('/admin/api' + path, {
      method: method, headers: headers, credentials: 'same-origin', cache: 'no-store',
      body: body ? JSON.stringify(body) : undefined,
    }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (data) {
        if (r.status === 401 && path !== '/login' && path !== '/setup') { state.email = null; state.csrf = null; renderLogin(); }
        if (!r.ok) { var err = new Error(data.error || ('HTTP ' + r.status)); err.data = data; throw err; }
        return data;
      });
    });
  }

  function download(path, filename) {
    return fetch('/admin/api' + path, { credentials: 'same-origin', cache: 'no-store' }).then(function (r) {
      if (!r.ok) return r.json().catch(function () { return {}; }).then(function (d) { throw new Error(d.error || 'HTTP ' + r.status); });
      return r.blob();
    }).then(function (b) {
      var url = URL.createObjectURL(b);
      var a = h('a', { href: url, download: filename });
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(function () { URL.revokeObjectURL(url); }, 5000);
    });
  }

  function showErr(e) {
    var wrap = app.querySelector('.wrap');
    if (wrap) flash(wrap, e && e.message ? e.message : String(e)); else alert(e && e.message ? e.message : String(e));
  }

  function flash(container, text, ok) {
    var m = h('div', { class: 'msg ' + (ok ? 'ok' : 'err') }, text);
    container.prepend(m);
    if (m.scrollIntoView) m.scrollIntoView({ block: 'nearest' });
    setTimeout(function () { m.remove(); }, 7000);
  }

  function afterLogin(d) {
    state.email = d.email; state.csrf = d.csrf; state.role = d.role || 'owner'; state.totp = !!d.totp;
    loadSites();
  }

  // ---------- Login (with optional 2FA code) ----------
  function renderLogin() {
    var email = h('input', { type: 'email', required: true, autocomplete: 'username' });
    var pass = h('input', { type: 'password', required: true, autocomplete: 'current-password' });
    var code = h('input', { type: 'text', inputmode: 'numeric', autocomplete: 'one-time-code', maxlength: '7', placeholder: '123456' });
    var codeBox = h('div', { class: 'hidden' }, h('label', null, '🔐 Autentifikator kodu (6 rəqəm)'), code);
    var card = h('form', { class: 'card login', onsubmit: function (e) {
      e.preventDefault();
      var body = { email: email.value, password: pass.value };
      if (code.value) body.code = code.value;
      api('POST', '/login', body).then(afterLogin).catch(function (err) {
        if (err.data && err.data.need2fa) {
          codeBox.classList.remove('hidden'); code.focus();
          if (code.value) { flash(card, err.message); code.value = ''; }
          return;
        }
        flash(card, err.message); pass.value = '';
      });
    } },
      h('h2', null, '🔐 Admin girişi'),
      h('label', null, 'E-poçt'), email,
      h('label', null, 'Şifrə'), pass,
      codeBox,
      h('div', { class: 'actions' }, h('button', { class: 'primary', type: 'submit' }, 'Daxil ol')));
    mount(card);
  }

  // ---------- First-run setup (only shown while no admin exists) ----------
  function renderSetup() {
    var token = h('input', { type: 'password', required: true, autocomplete: 'off' });
    var email = h('input', { type: 'email', required: true, autocomplete: 'username' });
    var pass = h('input', { type: 'password', required: true, autocomplete: 'new-password', minlength: '12' });
    var card = h('form', { class: 'card login', onsubmit: function (e) {
      e.preventDefault();
      api('POST', '/setup', { token: token.value, email: email.value, password: pass.value }).then(afterLogin)
        .catch(function (err) { flash(card, err.message); });
    } },
      h('h2', null, '🛠 İlk quraşdırma'),
      h('p', { class: 'hint' }, 'Hələ admin yoxdur. Serverdə təyin edilmiş SETUP_TOKEN kodunu daxil edib ilk admin hesabını yaradın.'),
      h('label', null, 'Quraşdırma kodu (SETUP_TOKEN)'), token,
      h('label', null, 'E-poçt'), email,
      h('label', null, 'Şifrə (ən azı 12 simvol, hərf + rəqəm)'), pass,
      h('div', { class: 'actions' }, h('button', { class: 'primary', type: 'submit' }, 'Admin yarat')));
    mount(card);
  }

  // ---------- top bar with AI usage indicator ----------
  function aiIndicator() {
    var st = state.status;
    if (!st) return null;
    var ai = st.ai || {};
    var lim = ai.dailyLimit || 0;
    var pct = lim ? Math.min(100, Math.round(ai.calls * 100 / lim)) : 0;
    var cls = pct >= 90 ? 'red' : pct >= 70 ? 'yellow' : 'green';
    return h('span', { class: 'ai ' + (lim ? cls : ''), title: st.provider + ' · ' + st.model + ' · bu gün ' + ai.tokens + ' token' + (lim ? ' · limit təxminidir (AI_DAILY_CALL_LIMIT)' : '') },
      '🧠 ' + st.provider + ': ', h('b', null, String(ai.calls)), lim ? ' / ~' + lim + ' sorğu bu gün' : ' sorğu bu gün',
      lim ? h('span', { class: 'bar' }, h('i', { style: 'width:' + pct + '%' })) : null);
  }
  function loadStatus() {
    return api('GET', '/status').then(function (d) { state.status = d; state.role = d.role; state.totp = d.totp; var el = app.querySelector('.top .ai-slot'); if (el) put(el, aiIndicator() || ''); }).catch(function () {});
  }

  function topbar() {
    return h('div', { class: 'top' },
      h('h1', null, '🤖 Chatbot Admin'),
      h('div', { class: 'right' },
        h('span', { class: 'ai-slot' }, aiIndicator()),
        h('span', null, state.email, ' ', h('span', { class: 'role' }, ROLE_LABEL[state.role] || state.role)),
        can('owner') ? h('button', { class: 'link', onclick: renderTeam }, '👥 Komanda') : null,
        h('button', { class: 'link', onclick: renderSecurity }, '🔐 Təhlükəsizlik'),
        h('button', { class: 'link', onclick: function () {
          api('POST', '/logout').catch(function () {}).finally(function () { state.csrf = null; renderLogin(); });
        } }, 'Çıxış')));
  }
  function page(cards) { mount(h('div', null, topbar(), h('div', { class: 'wrap' }, cards))); }

  // ---------- security: password + 2FA ----------
  function renderSecurity() {
    var cur = h('input', { type: 'password', autocomplete: 'current-password' });
    var nw = h('input', { type: 'password', autocomplete: 'new-password' });
    var pw = h('div', { class: 'card' },
      h('h2', null, '🔑 Şifrəni dəyiş'),
      h('label', null, 'Cari şifrə'), cur,
      h('label', null, 'Yeni şifrə ', h('span', { class: 'hint' }, '(ən azı 12 simvol, hərf + rəqəm)')), nw,
      h('div', { class: 'actions' },
        h('button', { class: 'primary', onclick: function () {
          api('POST', '/password', { current: cur.value, next: nw.value })
            .then(function () { flash(pw, 'Şifrə dəyişdirildi. Digər cihazlardakı sessiyalar bağlandı.', true); cur.value = nw.value = ''; })
            .catch(function (e) { flash(pw, e.message); });
        } }, 'Yadda saxla')));

    var tfa = h('div', { class: 'card' });
    function drawTfa() {
      if (state.totp) {
        var p = h('input', { type: 'password', autocomplete: 'current-password' });
        var c = h('input', { type: 'text', inputmode: 'numeric', maxlength: '7' });
        put(tfa, h('h2', null, '📱 İki mərhələli giriş (2FA)'),
          h('p', { class: 'okline' }, '✅ Aktivdir. Hər girişdə şifrədən əlavə telefonunuzdakı 6 rəqəmli kod soruşulur.'),
          h('details', null, h('summary', null, 'Söndür'),
            h('label', null, 'Şifrə'), p, h('label', null, 'Kod'), c,
            h('div', { class: 'actions' }, h('button', { class: 'danger', onclick: function () {
              api('POST', '/2fa/disable', { password: p.value, code: c.value }).then(function () { state.totp = false; drawTfa(); flash(tfa, '2FA söndürüldü', true); })
                .catch(function (e) { flash(tfa, e.message); });
            } }, '2FA-nı söndür'))));
        return;
      }
      var setupPw = h('input', { type: 'password', autocomplete: 'current-password' });
      put(tfa, h('h2', null, '📱 İki mərhələli giriş (2FA)'),
        h('p', null, 'Şifrəniz oğurlansa belə, telefonunuz olmadan heç kim panelə girə bilməz. Google Authenticator, Microsoft Authenticator və ya Authy tətbiqi lazımdır.'),
        h('label', null, 'Cari şifrə'), setupPw,
        h('div', { class: 'actions' }, h('button', { class: 'primary', onclick: function () {
          api('POST', '/2fa/setup', { password: setupPw.value }).then(function (d) {
            var c = h('input', { type: 'text', inputmode: 'numeric', maxlength: '7', placeholder: '123456' });
            put(tfa, h('h2', null, '📱 2FA quraşdırılması'),
              h('ol', null,
                h('li', null, 'Telefonda autentifikator tətbiqini açın → "+" → "Quraşdırma açarını daxil et" (Enter a setup key).'),
                h('li', null, 'Hesab adı: "Chatbot Admin", açar:'),
              ),
              h('pre', { class: 'code big' }, d.secret),
              h('p', { class: 'hint' }, 'Növ: vaxta əsaslanan (Time based). Bu açarı heç kimə göstərməyin. Telefonda açsanız bu link birbaşa tətbiqə əlavə edir: '),
              h('a', { href: d.uri }, 'Autentifikatora əlavə et'),
              h('label', null, '3. Tətbiqdə görünən 6 rəqəmli kodu yazın'), c,
              h('div', { class: 'actions' }, h('button', { class: 'primary', onclick: function () {
                api('POST', '/2fa/enable', { code: c.value }).then(function () { state.totp = true; drawTfa(); flash(tfa, '✅ 2FA aktiv edildi', true); })
                  .catch(function (e) { flash(tfa, e.message); });
              } }, 'Aktiv et'), h('button', { onclick: drawTfa }, 'Ləğv et')));
          }).catch(function (e) { flash(tfa, e.message); });
        } }, '2FA-nı quraşdır')));
    }
    drawTfa();
    page([h('div', { class: 'actions headrow' }, h('h2', { class: 'nomargin' }, 'Təhlükəsizlik'), h('button', { onclick: loadSites }, '← Geri')), pw, tfa]);
  }

  // ---------- team & roles ----------
  function renderTeam() {
    var list = h('div', null, h('p', null, 'Yüklənir…'));
    var email = h('input', { type: 'email', autocomplete: 'off' });
    var role = h('select', null, opts([['editor', 'Redaktor — ayarlar, bilik bazası, biletlər'], ['viewer', 'İzləyici — yalnız baxır'], ['owner', 'Sahib — hər şey (açarlar, silmə, komanda)']], 'editor'));
    var pass = h('input', { type: 'text', autocomplete: 'off', placeholder: 'ən azı 12 simvol, hərf + rəqəm' });
    var add = h('div', { class: 'card' },
      h('h2', null, '➕ Komandaya üzv əlavə et'),
      h('div', { class: 'row' }, h('div', null, h('label', null, 'E-poçt'), email), h('div', null, h('label', null, 'Rol'), role)),
      h('label', null, 'Müvəqqəti şifrə ', h('span', { class: 'hint' }, '— üzvə özünüz çatdırın; ilk girişdən sonra "Təhlükəsizlik" bölməsindən dəyişsin')), pass,
      h('div', { class: 'actions' }, h('button', { class: 'primary', onclick: function () {
        api('POST', '/team', { email: email.value, role: role.value, password: pass.value }).then(function () { email.value = pass.value = ''; flash(add, 'Üzv əlavə edildi', true); load(); })
          .catch(function (e) { flash(add, e.message); });
      } }, 'Əlavə et')));
    function load() {
      api('GET', '/team').then(function (d) {
        put(list, h('table', null,
          h('thead', null, h('tr', null, ['E-poçt', 'Rol', '2FA', 'Əlavə olunub', ''].map(function (t) { return h('th', null, t); }))),
          h('tbody', null, d.members.map(function (m) {
            var sel = h('select', { disabled: m.primary || m.me ? true : null, onchange: function () {
              api('PATCH', '/team/' + m.id, { role: sel.value }).then(function () { flash(list, 'Rol dəyişdirildi', true); }).catch(function (e) { flash(list, e.message); load(); });
            } }, opts([['owner', 'Sahib'], ['editor', 'Redaktor'], ['viewer', 'İzləyici']], m.role));
            return h('tr', null, h('td', null, m.email, m.primary ? h('span', { class: 'hint' }, ' (əsas sahib)') : null, m.me ? h('span', { class: 'hint' }, ' (siz)') : null),
              h('td', null, sel), h('td', null, m.totp_enabled ? '✅' : '—'), h('td', null, fmtDate(m.created_at)),
              h('td', null, m.primary || m.me ? null : h('button', { class: 'danger', onclick: function () {
                if (!confirm(m.email + ' komandadan silinsin?')) return;
                api('DELETE', '/team/' + m.id).then(load).catch(function (e) { flash(list, e.message); });
              } }, 'Sil')));
          }))));
      }).catch(function (e) { put(list, h('div', { class: 'msg err' }, e.message)); });
    }
    load();
    page([h('div', { class: 'actions headrow' }, h('h2', { class: 'nomargin' }, '👥 Komanda və rollar'), h('button', { onclick: loadSites }, '← Geri')),
      h('div', { class: 'card' }, h('h2', null, 'Üzvlər'), h('p', { class: 'hint' }, 'Komanda üzvləri sizin bütün saytlarınızı görür. Redaktor açarları dəyişə, sayt və ya məlumat silə, komandanı idarə edə bilməz.'), list), add]);
  }

  // ---------- Sites list ----------
  function loadSites() {
    loadStatus();
    api('GET', '/sites').then(function (d) { state.sites = d.sites; renderSites(); }).catch(function () {});
  }

  function renderSites() {
    var name = h('input', { type: 'text', placeholder: 'məs. Mənim Saytım' });
    var origins = h('input', { type: 'text', placeholder: 'https://example.com, https://www.example.com' });
    var createCard = can('owner') ? h('div', { class: 'card' },
      h('h2', null, '➕ Yeni sayt əlavə et'),
      h('div', { class: 'row' },
        h('div', null, h('label', null, 'Saytın adı'), name),
        h('div', null, h('label', null, 'İcazəli domenlər ', h('span', { class: 'hint' }, '(vergüllə)')), origins)),
      h('div', { class: 'actions' }, h('button', { class: 'primary', onclick: function () {
        api('POST', '/sites', { name: name.value, allowed_origins: origins.value })
          .then(function (d) { state.sites.unshift(d.site); openSite(d.site.id, d.secret_key); })
          .catch(function (e) { flash(createCard, e.message); });
      } }, 'Yarat'))) : null;

    var list = h('div', { class: 'sites' }, state.sites.map(function (s) {
      return h('button', { class: 'site', onclick: function () { openSite(s.id); } },
        h('strong', null, s.name), h('br'),
        h('span', { class: 'muted' }, (s.allowed_origins[0] || 'domen yoxdur') + (s.active ? '' : ' • deaktiv')));
    }));
    var warn = state.status && !state.status.telegram && !state.status.smtp
      ? h('div', { class: 'msg warn' }, '🔔 Bildirişlər hələ qurulmayıb: müştəri problem yazanda yalnız paneldə görünəcək. Sayt → Ayarlar → "Bildirişlər" bölməsindəki təlimata baxın.') : null;
    page([warn, createCard, h('div', { class: 'card' }, h('h2', null, 'Saytlarım'), state.sites.length ? list : h('p', null, 'Hələ sayt yoxdur.'))]);
  }

  // ---------- Site detail ----------
  function openSite(id, newSecret) {
    api('GET', '/sites/' + id).then(function (d) {
      if (!state.site || state.site.id !== d.site.id) { state.tf = { status: 'open' }; state.cf = {}; state.testCid = null; state.testLog = []; state.faqDraft = null; state.faqResolve = []; }
      state.site = d.site; state.tab = newSecret ? 'install' : state.tab || 'settings'; renderSite(newSecret);
    }).catch(showErr);
  }

  var TABS = [['settings', '⚙️ Ayarlar'], ['knowledge', '📚 Bilik bazası'], ['faq', '❓ Sual-cavab'], ['test', '🧪 Botu yoxla'], ['tickets', '🎫 Biletlər'],
    ['booking', '📅 Randevular'], ['chats', '💬 Söhbətlər'], ['whatsapp', '🟢 WhatsApp'], ['unanswered', '🤷 Cavabsız suallar'], ['stats', '📊 Statistika'], ['install', '🔌 Quraşdırma']];

  function renderSite(newSecret) {
    var s = state.site;
    var body = h('div');
    var tabBar = h('div', { class: 'tabs' }, TABS.map(function (t) {
      return h('button', { class: state.tab === t[0] ? 'active' : '', onclick: function () { state.tab = t[0]; renderSite(); } }, t[1]);
    }));
    var header = h('div', { class: 'card' },
      h('div', { class: 'actions headrow' },
        h('h2', { class: 'nomargin' }, s.name, s.active ? null : h('span', { class: 'badge high' }, ' deaktiv')),
        h('button', { onclick: loadSites }, '← Bütün saytlar')),
      h('div', { class: 'stats' },
        h('span', { class: 'stat' }, h('b', null, (s.usage_today || {}).requests || 0), 'bu gün sorğu'),
        h('span', { class: 'stat' }, h('b', null, (s.usage_today || {}).tokens || 0), 'bu gün token / ' + s.daily_token_limit)),
      !s.business_info && !s.knowledge && !(s.faq || []).length ? h('div', { class: 'msg warn' }, '⚠️ Biznes məlumatı və bilik bazası boşdur — bot heç bir suala cavab verə bilməyəcək. "📚 Bilik bazası" bölməsini doldurun.') : null,
      newSecret ? h('div', { class: 'secret' },
        h('strong', null, '⚠️ Gizli API açarı (yalnız bir dəfə göstərilir, təhlükəsiz yerdə saxlayın):'), h('br'),
        h('code', null, newSecret)) : null);

    var fn = { settings: settingsTab, knowledge: knowledgeTab, faq: faqTab, test: testTab, tickets: ticketsTab, chats: chatsTab, booking: bookingTab, whatsapp: whatsappTab, unanswered: unansweredTab, stats: statsTab, install: installTab }[state.tab] || settingsTab;
    body.appendChild(fn(s));
    page([header, h('div', { class: 'card' }, tabBar, body)]);
  }

  function save(card, patch) {
    return api('PUT', '/sites/' + state.site.id, patch).then(function (d) {
      var usage = state.site.usage_today;
      state.site = d.site; state.site.usage_today = usage;
      renderSite();
      flash(app.querySelector('.wrap > .card:last-child') || card, 'Yadda saxlanıldı ✓', true);
      return true;
    }).catch(function (e) { flash(card, e.message); return false; });
  }
  function saveBtn(onclick, label) { return can('editor') ? h('button', { class: 'primary', onclick: onclick }, label || 'Yadda saxla') : h('span', { class: 'hint' }, '👁 Yalnız baxış rejimi'); }

  // ---------- Settings (+ live widget preview, working hours, notifications) ----------
  function settingsTab(s) {
    var st = s.settings;
    var wh = st.workingHours || {};
    var f = {
      name: h('input', { type: 'text', value: s.name }),
      origins: h('textarea', { rows: 3, value: s.allowed_origins.join('\n') }),
      botName: h('input', { type: 'text', value: st.botName }),
      welcome: h('input', { type: 'text', value: st.welcomeMessage }),
      color: h('input', { type: 'color', value: st.primaryColor }),
      position: h('select', null, opts([['right', 'Sağ'], ['left', 'Sol']], st.position)),
      language: h('select', null, opts(LANG_OPTIONS, st.language || 'auto')),
      moderation: h('input', { type: 'checkbox', checked: st.moderation }),
      active: h('input', { type: 'checkbox', checked: s.active }),
      limit: h('input', { type: 'number', value: s.daily_token_limit, min: 1000 }),
      tg: h('input', { type: 'text', value: st.notifyTelegramChatId, placeholder: 'məs. 123456789' }),
      email: h('input', { type: 'email', value: st.notifyEmail }),
      webhook: h('input', { type: 'url', value: st.webhookUrl, placeholder: 'https://...' }),
      webhookSecret: h('input', { type: 'password', value: st.webhookSecret, autocomplete: 'off' }),
      handoff: h('input', { type: 'url', value: st.handoffUrl || '', placeholder: 'https://example.com/api/v1/integrations/chatbot/handoff' }),
      whOn: h('input', { type: 'checkbox', checked: wh.enabled }),
      whTz: tzSelect(wh.timezone),
      whFrom: h('input', { type: 'time', value: wh.from || '09:00' }),
      whTo: h('input', { type: 'time', value: wh.to || '18:00' }),
      whMsg: h('input', { type: 'text', value: wh.offlineMessage || '', placeholder: 'məs. Hazırda iş saatı deyil. Nömrənizi qoyun, səhər sizə zəng edək.' }),
    };
    // Owner-only fields (where data goes, who can embed, on/off, cost) are read-only for editors.
    if (!can('owner')) ['origins', 'active', 'limit', 'tg', 'email', 'webhook', 'webhookSecret', 'handoff'].forEach(function (k) { f[k].disabled = true; f[k].title = 'Yalnız sahib dəyişə bilər'; });
    // ---- Google Sheets helper: the key is generated and put into the script, the URL is built automatically ----
    function sheetsHelper() {
      var m = /[?&]key=([A-Za-z0-9_-]{16,})/.exec(st.webhookUrl || '');
      var key = m ? m[1] : (function () { var a = new Uint8Array(18); crypto.getRandomValues(a); return Array.prototype.map.call(a, function (x) { return ('0' + x.toString(16)).slice(-2); }).join(''); })();
      var script = [
        "const KEY = '" + key + "';",
        '',
        'function doPost(e) {',
        "  if (!e || e.parameter.key !== KEY) return ContentService.createTextOutput('forbidden');",
        '  const data = JSON.parse(e.postData.contents);',
        '  const t = data.ticket || {};',
        '  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheets()[0];',
        '  if (sheet.getLastRow() === 0) {',
        "    sheet.appendRow(['Tarix', 'Sayt', 'Bilet №', 'Növ', 'Təcililik', 'Ad', 'Əlaqə', 'Xülasə']);",
        "    sheet.getRange(1, 1, 1, 8).setFontWeight('bold');",
        '    sheet.setFrozenRows(1);',
        '  }',
        "  const NOV = { problem: 'Problem', complaint: 'Şikayət', sales_lead: 'Satış', callback: 'Zəng istəyi', question: 'Sual', other: 'Digər' };",
        "  const TECIL = { low: 'Aşağı', normal: 'Normal', high: 'Yüksək' };",
        '  sheet.appendRow([',
        "    new Date(), (data.site || {}).name || '', t.id || '', NOV[t.category] || t.category || '',",
        "    TECIL[t.urgency] || t.urgency || '', t.customer_name || '',",
        "    t.customer_contact ? \"'\" + t.customer_contact : '', t.summary || ''",
        '  ]);',
        "  return ContentService.createTextOutput('ok');",
        '}'].join('\n');
      var urlIn = h('input', { type: 'url', placeholder: 'https://script.google.com/macros/s/.../exec' });
      if (/script\.google\.com/.test(st.webhookUrl || '')) urlIn.value = String(st.webhookUrl).split('?')[0];
      var out = h('div');
      var box = h('details', { class: 'guide' }, h('summary', null, '📊 Müraciətləri Google Sheets cədvəlinə yazmaq (asan qoşulma, ~3 dəqiqə)'),
        h('ol', null,
          h('li', null, 'sheets.google.com → yeni boş cədvəl yaradın.'),
          h('li', null, 'Cədvəldə menyudan: Extensions (Genişləndirmələr) → Apps Script. Açılan pəncərədəki bütün kodu silin.'),
          h('li', null, 'Aşağıdakı kodu kopyalayıb ora yapışdırın və 💾 (Save) basın. Gizli açar artıq kodun içindədir — heç nə dəyişməyin.')),
        h('pre', { class: 'code' }, script),
        h('div', { class: 'actions' }, h('button', { onclick: function () {
          navigator.clipboard.writeText(script).then(function () { flash(box, 'Kod kopyalandı ✓', true); }).catch(function () { flash(box, 'Kopyalanmadı — kodu əl ilə seçin'); });
        } }, '📋 Kodu kopyala')),
        h('ol', { start: 4 },
          h('li', null, 'Sağ yuxarıda mavi "Deploy" → "New deployment" → ⚙️ işarəsi → "Web app".'),
          h('li', null, '"Execute as": Me (siz). "Who has access": Anyone (Hər kəs) — bu mütləqdir. → "Deploy".'),
          h('li', null, 'Google icazə istəyəcək: "Authorize access" → hesabınız → "Advanced" (Ətraflı) → "Go to … (unsafe)" → "Allow". (Bu sizin öz skriptinizdir.)'),
          h('li', null, 'Göstərilən "Web app URL"-i (sonu /exec) kopyalayın, aşağıya yapışdırın və düyməni basın:')),
        urlIn,
        h('div', { class: 'actions' }, h('button', { class: 'primary', onclick: function () {
          var u = urlIn.value.trim().split('?')[0];
          if (!/^https:\/\/script\.google\.com\/macros\/s\/[A-Za-z0-9_-]+\/exec$/.test(u)) { flash(box, 'Link "https://script.google.com/macros/s/.../exec" formatında olmalıdır. "Deploy" sonrası göstərilən "Web app URL"-i kopyalayın (Library URL yox).'); return; }
          f.webhook.value = u + '?key=' + key;
          f.webhookSecret.value = '';
          put(out, h('p', { class: 'hint' }, '⏳ Yadda saxlanır və test göndərilir…'));
          // Saved without re-rendering the page, so the result stays visible here.
          api('PUT', '/sites/' + s.id, { settings: { webhookUrl: f.webhook.value, webhookSecret: '' } }).then(function (d) {
            var usage = state.site.usage_today; state.site = d.site; state.site.usage_today = usage;
            return api('POST', '/sites/' + s.id + '/test-notify').then(function (d) {
              var err = (d.errors || {}).webhook;
              put(out, err ? h('div', { class: 'msg warn' }, '❌ ' + err)
                : h('div', { class: 'msg ok' }, '✅ Qoşuldu! Cədvəlinizi açın — "Bu test bildirişidir" sətri görünməlidir. Bundan sonra hər yeni müraciət avtomatik cədvələ düşəcək.'));
            });
          }).catch(function (e) { put(out, h('div', { class: 'msg warn' }, '❌ ' + e.message)); });
        } }, '🔗 Qoş və yoxla')),
        out,
        h('p', { class: 'hint' }, 'Skripti sonradan dəyişsəniz: Deploy → Manage deployments → ✏️ → Version: New version → Deploy (link eyni qalır).'));
      return box;
    }

    var tzClock = h('p', { class: 'hint' });
    function drawClock() { tzClock.textContent = '🕒 Seçilmiş saat qurşağında indi: ' + tzNow(f.whTz.value) + ' (' + tzOffset(f.whTz.value) + ')'; }
    f.whTz.addEventListener('change', drawClock);
    drawClock();
    var dayBoxes = DAYS.map(function (d) { return h('input', { type: 'checkbox', checked: (wh.days || ['mon', 'tue', 'wed', 'thu', 'fri']).indexOf(d[0]) >= 0, 'data-day': d[0] }); });
    var wm = st.welcomeMessages || {};
    var wmInputs = {};
    WELCOME_LANGS.forEach(function (l) { wmInputs[l[0]] = h('input', { type: 'text', value: wm[l[0]] || '', placeholder: l[2] }); });

    // live preview of the widget
    var pvName = h('strong'), pvWelcome = h('div', { class: 'pv-msg' }), pvHead = h('div', { class: 'pv-head' }, h('span', { class: 'pv-av' }, '💬'), pvName, h('span', { class: 'pv-x' }, '✕'));
    var pvBtn = h('div', { class: 'pv-btn' }, '💬');
    var pvPanel = h('div', { class: 'pv-panel' }, pvHead, h('div', { class: 'pv-body' }, pvWelcome, h('div', { class: 'pv-msg user' }, 'Qiymətləriniz nədir?')), h('div', { class: 'pv-input' }, 'Mesajınızı yazın…'));
    var preview = h('div', { class: 'pv' }, pvPanel, pvBtn);
    function updatePreview() {
      pvName.textContent = f.botName.value || 'Köməkçi';
      pvWelcome.textContent = f.welcome.value || 'Salam! 👋 Sizə necə kömək edə bilərəm?';
      pvHead.style.background = f.color.value; pvBtn.style.background = f.color.value;
      preview.className = 'pv ' + (f.position.value === 'left' ? 'left' : 'right');
      preview.querySelector('.pv-msg.user').style.background = f.color.value;
    }
    [f.botName, f.welcome, f.color, f.position].forEach(function (el) { el.addEventListener('input', updatePreview); el.addEventListener('change', updatePreview); });
    updatePreview();

    // Telegram setup assistant
    var tgBox = h('div', { class: 'tgbox' });
    var stt = state.status || {};
    if (!stt.telegram) {
      tgBox.appendChild(h('details', { class: 'guide' }, h('summary', null, '📲 Telegram bildirişini necə qurum? (pulsuz, 5 dəqiqə)'),
        h('ol', null,
          h('li', null, 'Telegram-da @BotFather-ı açın, /newbot yazın, bota ad verin. BotFather sizə "token" verəcək (məs. 123456:ABC...).'),
          h('li', null, 'Vercel → layihə "secure-chatbot" → Settings → Environment Variables → Add: Key = TELEGRAM_BOT_TOKEN, Value = token. "Sensitive" seçin, Production + Preview.'),
          h('li', null, 'Deployments → son deploy → "Redeploy".'),
          h('li', null, 'Telegram-da öz botunuzu tapın.'),
          h('li', null, 'Bu səhifədə "Chat ID-ni tap" düyməsini basın, göstərilən "/start kod" mesajını bota göndərin və düyməni yenidən basın — ID avtomatik yazılacaq. Sonra "Yadda saxla" və "Test bildirişi göndər".')),
        h('p', { class: 'hint' }, 'Status: serverdə TELEGRAM_BOT_TOKEN hələ yoxdur.')));
    } else {
      var found = h('div');
      tgBox.appendChild(h('div', { class: 'okline' }, '✅ Telegram bot serverdə qoşulub. ', h('span', { class: 'tg-user' })));
      api('GET', '/telegram/info').then(function (d) {
        var el = tgBox.querySelector('.tg-user');
        if (el) el.textContent = d.username ? 'Bot: @' + d.username + ' — "Chat ID-ni tap" basın — göstərilən kodu bota göndərin.' : (d.error || '');
      }).catch(function () {});
      if (can('owner')) tgBox.appendChild(h('div', { class: 'actions' }, h('button', { onclick: function () {
        api('GET', '/sites/' + s.id + '/telegram/chats').then(function (d) {
          if (!d.chats.length) {
            put(found, h('p', { class: 'hint' }, 'Təhlükəsizlik üçün: Telegram-da bota bu mesajı göndərin, sonra düyməni yenidən basın:'),
              h('pre', { class: 'code' }, '/start ' + d.code));
            return;
          }
          put(found, h('p', { class: 'hint' }, 'Seçin:'), d.chats.map(function (c) {
            return h('button', { class: 'chip', onclick: function () { f.tg.value = c.id; flash(card, 'Chat ID yazıldı: ' + c.id + ' — indi "Yadda saxla" basın.', true); } }, (c.name || c.type) + ' (' + c.id + ')');
          }));
        }).catch(function (e) { flash(card, e.message); });
      } }, '🔎 Chat ID-ni tap'), found));
    }

    var card = h('div', null,
      h('div', { class: 'split' },
        h('div', null,
          h('div', { class: 'row' },
            h('div', null, h('label', null, 'Saytın adı'), f.name),
            h('div', null, h('label', null, 'Bot adı'), f.botName)),
          h('label', null, 'İcazəli domenlər ', h('span', { class: 'hint' }, '— widget yalnız bu ünvanlarda açılır (hər sətirdə bir; https://*.example.com dəstəklənir)')), f.origins,
          h('label', null, 'Salamlama mesajı (Azərbaycan dili)'), f.welcome,
          h('details', { class: 'langs' },
            h('summary', null, '🌍 Digər dillərdə salamlama mesajı (boş qalsa, həmin dildə standart salamlama göstərilir)'),
            WELCOME_LANGS.map(function (l) { return h('div', null, h('label', null, l[1]), wmInputs[l[0]]); })),
          h('div', { class: 'row' },
            h('div', null, h('label', null, 'Rəng'), f.color),
            h('div', null, h('label', null, 'Mövqe'), f.position))),
        h('div', null, h('label', null, '👁 Canlı önizləmə'), preview, h('p', { class: 'hint' }, 'Dəyişikliklər burada dərhal görünür; saytda "Yadda saxla"dan sonra.'))),
      h('div', { class: 'row' },
        h('div', null, h('label', null, 'Cavab dili ', h('span', { class: 'hint' }, '(Avtomatik = müştəri hansı dildə yazırsa)')), f.language),
        h('div', null, h('label', null, 'Gündəlik token limiti ', h('span', { class: 'hint' }, '(xərcə nəzarət)')), f.limit)),
      h('label', { class: 'check' }, f.moderation, 'Moderasiya — zərərli məzmunu bloklayır (yalnız OpenAI ilə işləyir; Gemini-də avtomatik sönülüdür)'),
      h('label', { class: 'check' }, f.active, 'Aktiv ', h('span', { class: 'hint' }, '— söndürsəniz widget-də "chat müvəqqəti söndürülüb" yazılır, API "deactivated" qaytarır')),

      h('h3', null, '🕘 İş saatları'),
      h('label', { class: 'check' }, f.whOn, 'İş saatlarını aktiv et ', h('span', { class: 'hint' }, '— iş saatından kənar widget "oflayn" görünür, bot operatorun olmadığını deyib ad və telefon toplayır')),
      h('div', { class: 'days' }, DAYS.map(function (d, i) { return h('label', { class: 'check day' }, dayBoxes[i], d[1]); })),
      h('div', { class: 'row3' },
        h('div', null, h('label', null, 'Başlayır'), f.whFrom),
        h('div', null, h('label', null, 'Bitir'), f.whTo),
        h('div', null, h('label', null, 'Saat qurşağı'), f.whTz)),
      tzClock,
      h('label', null, 'Oflayn mesajı ', h('span', { class: 'hint' }, '(boş qalsa, müştərinin dilində standart mesaj)')), f.whMsg,

      h('h3', null, '🔔 Bildirişlər — müştəri problemi / sifariş olduqda dərhal xəbər alın'),
      h('div', { class: 'chips' },
        h('span', { class: 'badge ' + (stt.telegram ? 'low' : 'high') }, 'Telegram: ' + (stt.telegram ? 'qoşulub' : 'qurulmayıb')),
        h('span', { class: 'badge ' + (stt.smtp ? 'low' : 'high') }, 'E-poçt (SMTP): ' + (stt.smtp ? 'qoşulub' : 'qurulmayıb'))),
      tgBox,
      h('div', { class: 'row' },
        h('div', null, h('label', null, 'Telegram chat ID'), f.tg),
        h('div', null, h('label', null, 'E-poçt ', h('span', { class: 'hint' }, '(serverdə SMTP_HOST, SMTP_USER, SMTP_PASS lazımdır)')), f.email)),
      can('owner') ? sheetsHelper() : null,
      h('div', { class: 'row' },
        h('div', null, h('label', null, 'Webhook URL ', h('span', { class: 'hint' }, '(HMAC imzalı POST)')), f.webhook),
        h('div', null, h('label', null, 'Webhook sirri'), f.webhookSecret)),
      h('h3', null, '🧑‍💼 Operatora ötürmə (canlı operator)'),
      h('p', { class: 'hint' }, 'Doldurulsa: bot cavab tapmayanda və ya müştəri operator istəyəndə ad + e-poçt/telefon və razılıq alır, söhbəti bu ünvana HMAC imzalı (v1) göndərir. İmza sirri serverdə CHATBOT_WEBHOOK_SECRET-dir — ' + (stt.handoffSecret ? '✅ qurulub.' : '❌ qurulmayıb (Vercel env).')),
      h('label', null, 'Ötürmə endpoint-i (handoff URL)'), f.handoff,
      h('div', { class: 'actions' },
        saveBtn(function () {
          save(card, {
            name: f.name.value, allowed_origins: f.origins.value, daily_token_limit: Number(f.limit.value), active: f.active.checked,
            settings: {
              botName: f.botName.value, welcomeMessage: f.welcome.value, primaryColor: f.color.value, position: f.position.value,
              language: f.language.value, moderation: f.moderation.checked,
              welcomeMessages: Object.keys(wmInputs).reduce(function (acc, k) { acc[k] = wmInputs[k].value; return acc; }, {}),
              notifyTelegramChatId: f.tg.value, notifyEmail: f.email.value, webhookUrl: f.webhook.value, webhookSecret: f.webhookSecret.value, handoffUrl: f.handoff.value.trim(),
              workingHours: {
                enabled: f.whOn.checked, timezone: f.whTz.value.trim(), from: f.whFrom.value, to: f.whTo.value, offlineMessage: f.whMsg.value,
                days: dayBoxes.filter(function (b) { return b.checked; }).map(function (b) { return b.getAttribute('data-day'); }),
              },
            },
          });
        }),
        can('editor') ? h('button', { onclick: function () {
          api('POST', '/sites/' + s.id + '/test-notify').then(function (d) {
            var names = { telegram: 'Telegram', email: 'E-poçt', webhook: 'Webhook' }, words = { sent: '✅ göndərildi', skipped: '— qurulmayıb', error: '❌ xəta' };
            var errs = d.errors || {};
            var anyErr = Object.keys(errs).length > 0;
            flash(card, 'Nəticə: ' + Object.keys(d.results).map(function (k) { return names[k] + ' ' + (words[d.results[k]] || d.results[k]) + (errs[k] ? ' (' + errs[k] + ')' : ''); }).join(', '), !anyErr);
          }).catch(function (e) { flash(card, e.message); });
        } }, 'Test bildirişi göndər') : null,
        can('owner') ? h('button', { class: 'danger', onclick: function () {
          if (!confirm('"' + s.name + '" saytını və bütün söhbətlərini silmək istədiyinizə əminsiniz?')) return;
          api('DELETE', '/sites/' + s.id).then(loadSites).catch(function (e) { flash(card, e.message); });
        } }, 'Saytı sil') : null));
    return card;
  }

  // ---------- Knowledge base (+ import from website) ----------
  function knowledgeTab(s) {
    var biz = h('textarea', { value: s.business_info, placeholder: 'Məs: Biz Bakıda veb-sayt hazırlanması, SEO və rəqəmsal marketinq xidmətləri göstəririk. İş saatları: B.e–Cümə 09:00–18:00. Telefon: ...' });
    var kb = h('textarea', { class: 'big', value: s.knowledge, placeholder: 'Xidmətlər, qiymətlər, FAQ, çatdırılma/qaytarma qaydaları, tez-tez rast gəlinən problemlər və həlləri...\n\nParagrafları boş sətirlə ayırın.' });
    var counter = h('span', { class: 'hint' });
    function count() { counter.textContent = kb.value.length.toLocaleString() + ' / 500 000 simvol'; }
    kb.addEventListener('input', count); count();
    var file = h('input', { type: 'file', accept: '.txt,.md,.csv,.json', onchange: function () {
      var fl = file.files[0];
      if (!fl) return;
      if (fl.size > 500000) { flash(card, 'Fayl 500 KB-dan böyükdür'); return; }
      fl.text().then(function (t) { kb.value = (kb.value ? kb.value + '\n\n' : '') + t; count(); });
    } });
    var url = h('input', { type: 'url', placeholder: (s.allowed_origins[0] || 'https://example.com') });
    var pages = h('select', null, opts([['1', 'Yalnız bu səhifə'], ['15', '15 səhifəyə qədər'], ['50', '50 səhifəyə qədər'], ['100', 'Bütün sayt (100 səhifəyə qədər)']], '100'));
    var replaceBox = h('input', { type: 'checkbox' });
    var result = h('div');
    var importBtn = h('button', { onclick: function () {
      importBtn.disabled = true; importBtn.textContent = '⏳ Yüklənir… (1 dəqiqəyə qədər)';
      api('POST', '/sites/' + s.id + '/import-url', { url: url.value || s.allowed_origins[0] || '', maxPages: Number(pages.value) }).then(function (d) {
        kb.value = (kb.value && !replaceBox.checked ? kb.value + '\n\n' : '') + d.text; count();
        var how = d.source === 'sitemap' ? ' — sitemap.xml-dən' : d.source === 'links' ? ' — linklər üzrə' : '';
        put(result, h('div', { class: 'msg ok' }, '✅ ' + d.pages.length + ' səhifə ' + (replaceBox.checked ? 'yükləndi, köhnə mətn əvəz edildi' : 'əlavə edildi') + how + ' (' + d.text.length.toLocaleString() + ' simvol). Mətni yoxlayın, lazımsız hissələri silin və "Yadda saxla" basın.'),
          h('ul', { class: 'hint' }, d.pages.map(function (p) { return h('li', null, (p.title || p.url) + ' — ' + p.url); })),
          d.errors && d.errors.length ? h('details', { class: 'hint' }, h('summary', null, d.errors.length + ' səhifə açılmadı'), d.errors.map(function (e) { return h('div', null, e); })) : null);
      }).catch(function (e) { put(result, h('div', { class: 'msg err' }, e.message)); })
        .finally(function () { importBtn.disabled = false; importBtn.textContent = '🌐 Saytdan idxal et'; });
    } }, '🌐 Saytdan idxal et');
    var card = h('div', null,
      h('label', null, 'Biznes haqqında qısa təsvir ', h('span', { class: 'hint' }, '— hər cavabda bota verilir: nə edirsiniz, kimlərə, harada, əlaqə')), biz,
      can('editor') ? h('div', { class: 'importbox' },
        h('label', null, '🌐 Saytınızdan avtomatik məlumat yığ ', h('span', { class: 'hint' }, '— səhifələrin mətni aşağıdakı bilik bazasına əlavə olunur')),
        h('div', { class: 'row' }, url, pages),
        h('label', { class: 'hint' }, replaceBox, ' Bilik bazasındakı köhnə mətni əvəz et (saytı yenidən yükləyəndə tövsiyə olunur)'),
        h('p', { class: 'hint' }, 'Məsləhət: yalnız bir dili yükləmək üçün həmin dilin ünvanını yazın (məs. https://sayt.com/de) — yalnız /de/ altındakı səhifələr götürülür.'),
        h('div', { class: 'actions' }, importBtn), result) : null,
      h('label', null, 'Bilik bazası ', h('span', { class: 'hint' }, '— bot sualla uyğun hissələri avtomatik tapır. '), counter), kb,
      h('label', null, 'Və ya mətn faylı əlavə et (.txt, .md)'), file,
      h('div', { class: 'actions' }, saveBtn(function () { save(card, { business_info: biz.value, knowledge: kb.value }); })));
    return card;
  }

  // ---------- FAQ editor ----------
  function faqTab(s) {
    var items = state.faqDraft || (s.faq || []).map(function (f) { return { q: f.q, a: f.a }; });
    state.faqDraft = items;
    var search = h('input', { type: 'search', placeholder: '🔎 Axtar…' });
    var listBox = h('div');
    function draw() {
      var term = search.value.toLowerCase();
      put(listBox, items.length ? items.map(function (it, i) {
        if (term && (it.q + ' ' + it.a).toLowerCase().indexOf(term) < 0) return null;
        var q = h('input', { type: 'text', value: it.q, placeholder: 'Sual — məs. Çatdırılma neçə günə olur?', oninput: function () { it.q = q.value; } });
        var a = h('textarea', { rows: 3, value: it.a, placeholder: 'Cavab — məs. Bakı daxili 1 gün, regionlara 2–3 gün.', oninput: function () { it.a = a.value; } });
        return h('div', { class: 'faq' }, h('div', { class: 'faq-n' }, String(i + 1)), h('div', { class: 'faq-f' }, q, a),
          can('editor') ? h('button', { class: 'danger small', title: 'Sil', onclick: function () { items.splice(i, 1); draw(); } }, '✕') : null);
      }) : h('p', { class: 'hint' }, 'Hələ sual-cavab yoxdur. "➕ Sual əlavə et" basın.'));
    }
    search.addEventListener('input', draw);
    draw();
    var card = h('div', null,
      h('p', null, 'Ən çox verilən sualları burada ayrı-ayrı yazın — bot onları bilik bazasının bir hissəsi kimi istifadə edir. Ümumi mətn yazmaqdan daha dəqiq nəticə verir.'),
      h('div', { class: 'actions' }, search, can('editor') ? h('button', { onclick: function () { items.unshift({ q: '', a: '' }); search.value = ''; draw(); var first = listBox.querySelector('input'); if (first) first.focus(); } }, '➕ Sual əlavə et') : null),
      listBox,
      h('div', { class: 'actions' }, saveBtn(function () {
        var clean = items.filter(function (it) { return it.q.trim() || it.a.trim(); });
        save(card, { faq: clean }).then(function (ok) {
          if (!ok) return;
          state.faqDraft = null;
          (state.faqResolve || []).forEach(function (uid) { api('PATCH', '/sites/' + s.id + '/unanswered/' + uid, { resolved: true }).catch(function () {}); });
          state.faqResolve = [];
        });
      }, 'Yadda saxla (' + items.length + ')')));
    return card;
  }

  // ---------- Test the bot ----------
  function testTab(s) {
    var log = h('div', { class: 'chatlog testlog' });
    var input = h('textarea', { rows: 2, placeholder: 'Müştəri kimi yazın… (Enter — göndər)' });
    var sendBtn = h('button', { class: 'primary' }, 'Göndər');
    function drawLog() {
      put(log, state.testLog.length ? state.testLog.map(function (m) { return h('div', { class: 'm ' + m.role }, m.text); })
        : h('p', { class: 'hint' }, 'Bot saxlanılmış ayarlar və bilik bazası ilə cavab verir. Bu söhbətlər statistikaya düşmür ("Söhbətlər → Kanal: Test" filtrində görünür).'));
      log.scrollTop = log.scrollHeight;
    }
    function send() {
      var text = input.value.trim();
      if (!text) return;
      input.value = ''; sendBtn.disabled = true;
      state.testLog.push({ role: 'user', text: text }); state.testLog.push({ role: 'assistant pending', text: '…' }); drawLog();
      api('POST', '/sites/' + s.id + '/test-chat', { message: text, conversation_id: state.testCid }).then(function (d) {
        state.testCid = d.conversation_id;
        state.testLog.pop();
        state.testLog.push({ role: 'assistant', text: d.reply + (d.ticket_id ? '\n\n🎫 Bilet #' + d.ticket_id + ' yaradıldı' : '') });
        loadStatus();
      }).catch(function (e) { state.testLog.pop(); state.testLog.push({ role: 'err', text: e.message }); })
        .finally(function () { sendBtn.disabled = false; drawLog(); input.focus(); });
    }
    sendBtn.addEventListener('click', send);
    input.addEventListener('keydown', function (e) { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); } });
    drawLog();
    if (!can('editor')) return h('p', { class: 'hint' }, 'İzləyici rolu botu yoxlaya bilməz.');
    return h('div', null, log, h('div', { class: 'composer' }, input, sendBtn),
      h('div', { class: 'actions' }, h('button', { onclick: function () { state.testCid = null; state.testLog = []; drawLog(); } }, '🔄 Yeni söhbət'),
        h('span', { class: 'hint' }, 'Ayarı dəyişdinizsə, əvvəlcə "Yadda saxla" basın, sonra burada yoxlayın.')));
  }

  // ---------- Tickets: filters, bulk actions, detail with notes & replies ----------
  function ticketsTab(s) {
    var tf = state.tf;
    var f = {
      q: h('input', { type: 'search', value: tf.q || '', placeholder: '🔎 Xülasə, ad, telefon, #ID' }),
      status: h('select', null, opts([['', 'Hamısı'], ['open', 'Açıq'], ['closed', 'Bağlı']], tf.status)),
      category: h('select', null, opts([['', 'Bütün növlər']].concat(Object.keys(CATS).map(function (k) { return [k, CATS[k]]; })), tf.category)),
      urgency: h('select', null, opts([['', 'Bütün təcililik'], ['high', 'Yüksək'], ['normal', 'Normal'], ['low', 'Aşağı']], tf.urgency)),
      from: h('input', { type: 'date', value: tf.from || '' }),
      to: h('input', { type: 'date', value: tf.to || '' }),
      archived: h('select', null, opts([['0', 'Arxivsiz'], ['1', 'Arxiv'], ['all', 'Hamısı']], tf.archived || '0')),
    };
    function read() { Object.keys(f).forEach(function (k) { tf[k] = f[k].value; }); }
    var listBox = h('div', null, h('p', null, 'Yüklənir…'));
    var detail = h('div');
    var selected = {};
    function bulk(action) {
      var ids = Object.keys(selected).filter(function (k) { return selected[k]; }).map(Number);
      if (!ids.length) { flash(listBox, 'Əvvəlcə biletləri seçin'); return; }
      if (action === 'delete' && !confirm(ids.length + ' bilet həmişəlik silinsin?')) return;
      api('POST', '/sites/' + s.id + '/tickets/bulk', { ids: ids, action: action }).then(function () { load(); }).catch(function (e) { flash(listBox, e.message); });
    }
    function load() {
      read(); selected = {};
      api('GET', '/sites/' + s.id + '/tickets?' + qs(tf)).then(function (d) {
        if (!d.tickets.length) { put(listBox, h('p', null, 'Bu filtrə uyğun bilet yoxdur.')); return; }
        var all = h('input', { type: 'checkbox', onchange: function () { listBox.querySelectorAll('tbody input[type=checkbox]').forEach(function (c) { c.checked = all.checked; c.dispatchEvent(new Event('change')); }); } });
        put(listBox, 
          h('div', { class: 'hint' }, 'Tapıldı: ' + d.total + (d.total > d.tickets.length ? ' (ilk ' + d.tickets.length + ' göstərilir)' : '')),
          h('table', null,
            h('thead', null, h('tr', null, h('th', null, can('editor') ? all : null), ['#', 'Tarix', 'Növ', 'Təcililik', 'Xülasə', 'Müştəri', 'Status', ''].map(function (t) { return h('th', null, t); }))),
            h('tbody', null, d.tickets.map(function (t) {
              return h('tr', { class: t.archived ? 'archived' : '' },
                h('td', null, can('editor') ? h('input', { type: 'checkbox', onchange: function (e) { selected[t.id] = e.target.checked; } }) : null),
                h('td', null, t.id), h('td', null, fmtDate(t.created_at)), h('td', null, CATS[t.category] || t.category),
                h('td', null, h('span', { class: 'badge ' + t.urgency }, URG[t.urgency] || t.urgency)),
                h('td', null, t.summary, t.notes_count ? h('div', { class: 'hint' }, '📝 ' + t.notes_count + ' qeyd') : null),
                h('td', null, t.customer_name || '', t.customer_contact ? h('div', null, t.customer_contact) : null),
                h('td', null, h('span', { class: 'badge ' + (t.status === 'open' ? 'open' : '') }, t.status === 'open' ? 'Açıq' : 'Bağlı'), t.archived ? h('div', { class: 'hint' }, 'arxivdə') : null),
                h('td', null, h('button', { onclick: function () { openTicket(t.id); } }, 'Aç')));
            }))));
      }).catch(function (e) { put(listBox, h('div', { class: 'msg err' }, e.message)); });
    }
    function openTicket(tid) {
      api('GET', '/sites/' + s.id + '/tickets/' + tid).then(function (d) {
        var t = d.ticket;
        var text = h('textarea', { rows: 3, placeholder: 'Daxili qeyd (yalnız komanda görür) və ya müştəriyə cavab…' });
        var notes = d.notes.map(function (n) {
          var del = n.delivery ? ' — ' + [n.delivery.chat === 'saved' ? 'chat-a yazıldı' : n.delivery.chat === 'sent' ? 'WhatsApp-a göndərildi' : null, n.delivery.email === 'sent' ? 'e-poçt göndərildi' : n.delivery.email === 'error' ? 'e-poçt xətası' : null].filter(Boolean).join(', ') : '';
          return h('div', { class: 'note ' + n.kind }, h('div', { class: 'hint' }, (n.kind === 'reply' ? '↩️ Müştəriyə cavab' : '📝 Qeyd') + ' · ' + n.author + ' · ' + fmtDate(n.created_at) + del), n.body);
        });
        function post(kind) {
          if (!text.value.trim()) return;
          if (kind === 'reply' && !confirm('Bu mətn müştəriyə göndərilsin?' + (d.can_email ? ' (e-poçtla da)' : ''))) return;
          api('POST', '/sites/' + s.id + '/tickets/' + t.id + '/notes', { kind: kind, body: text.value }).then(function () { openTicket(t.id); load(); })
            .catch(function (e) { flash(detail, e.message); });
        }
        put(detail, h('div', { class: 'card inner' },
          h('div', { class: 'actions headrow' }, h('h3', { class: 'nomargin' }, '🎫 Bilet #' + t.id + ' — ' + (CATS[t.category] || t.category)),
            h('button', { onclick: function () { put(detail); } }, '✕ Bağla')),
          h('p', null, h('b', null, 'Xülasə: '), t.summary),
          h('p', null, h('b', null, 'Müştəri: '), (t.customer_name || '—') + ' · ' + (t.customer_contact || 'əlaqə yoxdur'), ' · ', h('b', null, 'Tarix: '), fmtDate(t.created_at)),
          d.messages.length ? h('details', null, h('summary', null, '💬 Söhbət (' + d.messages.length + ' mesaj)'), h('div', { class: 'chatlog' }, d.messages.map(function (x) { return h('div', { class: 'm ' + x.role }, x.content); }))) : null,
          h('h3', null, 'Qeydlər və cavablar'), notes.length ? notes : h('p', { class: 'hint' }, 'Hələ yoxdur.'),
          can('editor') ? h('div', null, text,
            h('div', { class: 'actions' },
              h('button', { onclick: function () { post('note'); } }, '📝 Qeyd əlavə et'),
              h('button', { class: 'primary', onclick: function () { post('reply'); } }, '↩️ Müştəriyə cavab göndər'),
              h('button', { onclick: function () {
                api('PATCH', '/sites/' + s.id + '/tickets/' + t.id, { status: t.status === 'open' ? 'closed' : 'open' }).then(function () { openTicket(t.id); load(); }).catch(showErr);
              } }, t.status === 'open' ? '✔ Bağla' : '↺ Yenidən aç'),
              h('button', { onclick: function () {
                api('PATCH', '/sites/' + s.id + '/tickets/' + t.id, { archived: !t.archived }).then(function () { openTicket(t.id); load(); }).catch(showErr);
              } }, t.archived ? '📤 Arxivdən çıxar' : '🗄 Arxivlə'),
              can('owner') ? h('button', { class: 'danger', onclick: function () {
                if (!confirm('Bilet #' + t.id + ' həmişəlik silinsin?')) return;
                api('DELETE', '/sites/' + s.id + '/tickets/' + t.id).then(function () { put(detail); load(); }).catch(showErr);
              } }, '🗑 Sil') : null),
            h('p', { class: 'hint' }, 'WhatsApp müştərisinə cavab birbaşa WhatsApp-a gedir. Digər hallarda cavab müştərinin chat tarixçəsinə yazılır (müştəri 12 saat ərzində widget-i yenidən açsa görəcək)' + (d.can_email ? ' və e-poçtuna göndərilir.' : '. E-poçtla göndərmək üçün müştərinin əlaqəsi e-poçt olmalı və serverdə SMTP qurulmalıdır.'))) : null));
        detail.scrollIntoView({ behavior: 'smooth' });
      }).catch(showErr);
    }
    f.q.addEventListener('keydown', function (e) { if (e.key === 'Enter') load(); });
    ['status', 'category', 'urgency', 'archived', 'from', 'to'].forEach(function (k) { f[k].addEventListener('change', load); });
    load();
    return h('div', null,
      h('div', { class: 'filters' }, f.q, f.status, f.category, f.urgency, f.from, f.to, f.archived,
        h('button', { onclick: load }, 'Axtar'),
        h('button', { onclick: function () { read(); download('/sites/' + s.id + '/export/tickets?' + qs(tf), 'biletler.csv').catch(showErr); } }, '⬇ CSV / Excel')),
      can('editor') ? h('div', { class: 'actions bulk' }, h('span', { class: 'hint' }, 'Seçilənlər:'),
        h('button', { onclick: function () { bulk('close'); } }, '✔ Bağla'), h('button', { onclick: function () { bulk('open'); } }, '↺ Aç'),
        h('button', { onclick: function () { bulk('archive'); } }, '🗄 Arxivlə'), h('button', { onclick: function () { bulk('unarchive'); } }, '📤 Arxivdən çıxar'),
        can('owner') ? h('button', { class: 'danger', onclick: function () { bulk('delete'); } }, '🗑 Sil') : null) : null,
      listBox, detail);
  }

  // ---------- Appointments ----------
  var DAY_AZ = [['mon', 'B.e.'], ['tue', 'Ç.a.'], ['wed', 'Ç.'], ['thu', 'C.a.'], ['fri', 'C.'], ['sat', 'Ş.'], ['sun', 'B.']];
  var APPT_STATUS = { confirmed: 'Təsdiqlənib', cancelled: 'Ləğv edilib', done: 'Gəldi', no_show: 'Gəlmədi' };
  function bookingTab(s) {
    var root = h('div', null, h('p', null, 'Yüklənir…'));
    function draw() {
      api('GET', '/sites/' + s.id + '/booking').then(function (d) {
        var ready = d.services.length && d.staff.length;
        put(root,
          !d.settings.enabled ? h('div', { class: 'msg warn' }, 'Bot hələ randevu yazmır. Aşağıda xidmətləri və işçiləri əlavə edin, "Bot randevu yazsın" seçin və yadda saxlayın.') : null,
          d.settings.enabled && !ready ? h('div', { class: 'msg warn' }, 'Randevu üçün ən azı bir xidmət və bir işçi lazımdır.') : null,
          ready ? appointmentList(s, d) : null,
          bookingSetup(s, d, draw, !ready));
      }).catch(function (e) { put(root, h('div', { class: 'msg err' }, e.message)); });
    }
    draw();
    return root;
  }

  function appointmentList(s, cfg) {
    var listBox = h('div');
    var from = h('input', { type: 'date' }), to = h('input', { type: 'date' });
    var status = h('select', null, opts([['', 'Bütün statuslar']].concat(Object.keys(APPT_STATUS).map(function (k) { return [k, APPT_STATUS[k]]; })), 'confirmed'));
    var base = '/sites/' + s.id + '/appointments';
    function load() {
      api('GET', base + '?' + qs({ from: from.value, to: to.value, status: status.value })).then(function (d) {
        from.value = d.from; to.value = d.to;
        put(listBox, d.appointments.length ? h('table', null,
          h('thead', null, h('tr', null, ['Vaxt', 'Xidmət', 'İşçi', 'Müştəri', 'Status', ''].map(function (t) { return h('th', null, t); }))),
          h('tbody', null, d.appointments.map(function (a) {
            function set(st, question) {
              if (question && !confirm(question)) return;
              api('PATCH', base + '/' + a.id, { status: st }).then(function (r) {
                load();
                if (st !== 'cancelled') return;
                if (r.customer === 'sent') flash(box, 'Ləğv edildi, müştəriyə WhatsApp-da yazıldı ✓', true);
                else flash(box, 'Ləğv edildi. Müştəriyə mesaj getmədi, özünüz xəbər verin: ' + a.customer_phone + (r.error ? ' (' + r.error + ')' : ''));
              }).catch(function (e) { flash(box, e.message); });
            }
            return h('tr', { class: a.status === 'cancelled' ? 'archived' : '' },
              h('td', null, a.when), h('td', null, a.service_name), h('td', null, a.staff_name),
              h('td', null, a.customer_name, h('div', null, a.customer_phone), a.note ? h('div', { class: 'hint' }, a.note) : null),
              h('td', null, h('span', { class: 'badge ' + (a.status === 'confirmed' ? 'open' : '') }, APPT_STATUS[a.status])),
              h('td', null, a.status === 'confirmed' && can('editor') ? h('div', { class: 'chips' },
                h('button', { class: 'small', onclick: function () { set('done'); } }, 'Gəldi'),
                h('button', { class: 'small', onclick: function () { set('no_show'); } }, 'Gəlmədi'),
                h('button', { class: 'small danger', onclick: function () { set('cancelled', 'Randevu ləğv edilsin?'); } }, 'Ləğv et')) : null));
          }))) : h('p', { class: 'hint' }, 'Bu aralıqda randevu yoxdur.'));
      }).catch(function (e) { put(listBox, h('div', { class: 'msg err' }, e.message)); });
    }
    [from, to, status].forEach(function (x) { x.addEventListener('change', load); });
    var box = h('div', null, h('h3', null, 'Randevular'),
      h('div', { class: 'filters' }, from, to, status, h('button', { onclick: load }, '↻ Yenilə')),
      listBox, can('editor') ? manualAppointment(s, cfg, load) : null);
    load();
    return box;
  }

  function manualAppointment(s, cfg, done) {
    var service = h('select', null, cfg.services.map(function (x) { return h('option', { value: x.id }, x.name + ' (' + x.duration_min + ' dəq)'); }));
    var staff = h('select', null, h('option', { value: '' }, 'İstənilən işçi'), cfg.staff.map(function (x) { return h('option', { value: x.id }, x.name); }));
    var date = h('input', { type: 'date' }), time = h('select', null, h('option', { value: '' }, 'Əvvəlcə tarix seçin'));
    var name = h('input', { type: 'text', placeholder: 'Ad' }), phone = h('input', { type: 'text', placeholder: '+994501112233' }), note = h('input', { type: 'text', placeholder: 'Qeyd (istəyə bağlı)' });
    function slots() {
      if (!date.value) return;
      api('GET', '/sites/' + s.id + '/free-slots?' + qs({ service: service.value, staff: staff.value, date: date.value })).then(function (d) {
        put(time, d.times.length ? d.times.map(function (t) { return h('option', { value: t }, t); }) : h('option', { value: '' }, 'Boş saat yoxdur'));
      }).catch(function (e) { flash(box, e.message); });
    }
    [service, staff, date].forEach(function (x) { x.addEventListener('change', slots); });
    var box = h('details', { class: 'guide' }, h('summary', null, '➕ Randevunu əl ilə yaz (zəng edənlər üçün)'),
      h('div', { class: 'row3' }, h('div', null, h('label', null, 'Xidmət'), service), h('div', null, h('label', null, 'İşçi'), staff), h('div', null, h('label', null, 'Tarix və saat'), h('div', { class: 'chips' }, date, time))),
      h('div', { class: 'row3' }, h('div', null, h('label', null, 'Müştəri'), name), h('div', null, h('label', null, 'Telefon'), phone), h('div', null, h('label', null, 'Qeyd'), note)),
      h('div', { class: 'actions' }, h('button', { class: 'primary', onclick: function () {
        api('POST', '/sites/' + s.id + '/appointments', { service_id: Number(service.value), staff_id: Number(staff.value) || null, date: date.value, time: time.value, name: name.value, phone: phone.value, note: note.value })
          .then(function () { name.value = phone.value = note.value = ''; slots(); done(); flash(box, 'Randevu yazıldı ✓', true); })
          .catch(function (e) { flash(box, e.message); slots(); });
      } }, 'Randevunu yaz')));
    return box;
  }

  function bookingSetup(s, d, redraw, open) {
    var st = d.settings;
    var enabled = h('input', { type: 'checkbox', checked: st.enabled });
    var step = h('select', null, opts([['10', '10 dəqiqə'], ['15', '15 dəqiqə'], ['20', '20 dəqiqə'], ['30', '30 dəqiqə'], ['60', '1 saat']], String(st.slotStep)));
    var notice = h('input', { type: 'number', min: 0, max: 10080, value: st.minNoticeMin });
    var ahead = h('input', { type: 'number', min: 1, max: 90, value: st.maxDaysAhead });
    var services = d.services.map(function (x) { return Object.assign({}, x); });
    var staff = d.staff.map(function (x) { return Object.assign({}, x, { schedule: Object.assign({}, x.schedule), service_ids: x.service_ids.slice() }); });
    var closures = d.closures.slice();
    var sBox = h('div'), pBox = h('div'), cBox = h('div');
    function field(obj, key, attrs) { var i = h('input', Object.assign({ value: obj[key] === undefined ? '' : obj[key], oninput: function () { obj[key] = i.value; } }, attrs)); return i; }
    function del(list, i, draw) { return can('editor') ? h('button', { class: 'danger small', title: 'Sil', onclick: function () { list.splice(i, 1); draw(); } }, '✕') : null; }
    function drawServices() {
      put(sBox, services.length ? services.map(function (x, i) {
        return h('div', { class: 'bk-service' }, field(x, 'name', { type: 'text', placeholder: 'Xidmətin adı', 'aria-label': 'Xidmətin adı' }),
          field(x, 'duration_min', { type: 'number', min: 5, max: 480, step: 5, 'aria-label': 'Müddət, dəqiqə' }), h('span', { class: 'hint' }, 'dəq'),
          field(x, 'price', { type: 'text', placeholder: 'Qiymət, məs. 20 AZN', 'aria-label': 'Qiymət' }), del(services, i, drawServices));
      }) : h('p', { class: 'hint' }, 'Hələ xidmət yoxdur.'));
    }
    function toggle(list, v, on) { var i = list.indexOf(v); if (on && i < 0) list.push(v); if (!on && i >= 0) list.splice(i, 1); }
    function checks(list, options) {
      return h('div', { class: 'days' }, options.map(function (o) {
        return h('label', { class: 'check day' }, h('input', { type: 'checkbox', checked: list.indexOf(o[0]) >= 0, onchange: function (e) { toggle(list, o[0], e.target.checked); } }), o[1]);
      }));
    }
    function drawStaff() {
      put(pBox, staff.length ? staff.map(function (p, i) {
        var c = p.schedule;
        c.days = (c.days || []).slice();
        return h('div', { class: 'card inner' },
          h('div', { class: 'bk-head' }, field(p, 'name', { type: 'text', placeholder: 'İşçinin adı, məs. Dr. Aysel', 'aria-label': 'İşçinin adı' }), del(staff, i, drawStaff)),
          checks(c.days, DAY_AZ),
          h('div', { class: 'filters' }, 'İş saatı', field(c, 'from', { type: 'time', 'aria-label': 'İşin başlanğıcı' }), '–', field(c, 'to', { type: 'time', 'aria-label': 'İşin sonu' }),
            'Fasilə', field(c, 'breakFrom', { type: 'time', 'aria-label': 'Fasilənin başlanğıcı' }), '–', field(c, 'breakTo', { type: 'time', 'aria-label': 'Fasilənin sonu' })),
          d.services.length > 1 ? h('div', null, h('p', { class: 'hint' }, 'Hansı xidmətləri görür? Heç biri seçilməsə, hamısını.'), checks(p.service_ids, d.services.map(function (x) { return [x.id, x.name]; }))) : null);
      }) : h('p', { class: 'hint' }, 'Hələ işçi yoxdur. Tək işləyirsinizsə, öz adınızı yazın.'));
    }
    var cDay = h('input', { type: 'date' }), cWho = h('select', null, h('option', { value: '0' }, 'Hamısı bağlıdır'), d.staff.map(function (p) { return h('option', { value: p.id }, p.name + ' işləmir'); }));
    function drawClosures() {
      put(cBox, closures.length ? h('div', { class: 'chips' }, closures.map(function (c, i) {
        var p = d.staff.filter(function (x) { return x.id === c.staff_id; })[0];
        return h('span', { class: 'badge' }, c.day + (c.staff_id ? ' · ' + (p ? p.name : 'silinmiş işçi') : ''), ' ', del(closures, i, drawClosures));
      })) : h('p', { class: 'hint' }, 'Bayram və məzuniyyət günlərini əlavə edin.'));
    }
    drawServices(); drawStaff(); drawClosures();
    var ed = can('editor');
    var box = h('details', { class: 'guide', open: open }, h('summary', null, '⚙️ Randevu ayarları: xidmətlər, işçilər, bağlı günlər'),
      h('label', { class: 'check' }, enabled, 'Bot randevu yazsın'),
      h('div', { class: 'row3' }, h('div', null, h('label', null, 'Saatlar arası addım'), step), h('div', null, h('label', null, 'Ən az neçə dəqiqə əvvəl'), notice), h('div', null, h('label', null, 'Ən çox neçə gün qabağa'), ahead)),
      h('p', { class: 'hint' }, 'Saat qurşağı: ' + d.timezone + ' ("Ayarlar" bölməsindəki iş saatlarından götürülür).'),
      h('h3', null, 'Xidmətlər'), sBox, ed ? h('button', { onclick: function () { services.push({ name: '', duration_min: 30, price: '' }); drawServices(); } }, '➕ Xidmət') : null,
      h('h3', null, 'İşçilər'), pBox, ed ? h('button', { onclick: function () { staff.push({ name: '', schedule: { days: ['mon', 'tue', 'wed', 'thu', 'fri'], from: '09:00', to: '18:00', breakFrom: '13:00', breakTo: '14:00' }, service_ids: [] }); drawStaff(); } }, '➕ İşçi') : null,
      h('h3', null, 'Bağlı günlər'), cBox, ed ? h('div', { class: 'filters' }, cDay, cWho, h('button', { onclick: function () { if (cDay.value) { closures.push({ day: cDay.value, staff_id: Number(cWho.value) }); drawClosures(); } } }, '➕ Bağlı gün')) : null,
      h('p', { class: 'hint' }, 'Dəyişikliklər artıq yazılmış randevuları silmir.'),
      h('div', { class: 'actions' }, saveBtn(function () {
        // A staff member removed from the form takes their closed days along.
        var ids = staff.map(function (p) { return p.id; });
        api('PUT', '/sites/' + s.id + '/booking', {
          settings: { enabled: enabled.checked, slotStep: Number(step.value), minNoticeMin: notice.value, maxDaysAhead: ahead.value },
          services: services, staff: staff, closures: closures.filter(function (c) { return !c.staff_id || ids.indexOf(c.staff_id) >= 0; }),
        }).then(function () { redraw(); flash(app.querySelector('.wrap > .card:last-child'), 'Yadda saxlanıldı ✓', true); }).catch(function (e) { flash(box, e.message); });
      })));
    return box;
  }

  // ---------- WhatsApp connection ----------
  function whatsappTab(s) {
    var root = h('div', null, h('p', null, 'Yüklənir…'));
    var base = '/sites/' + s.id + '/whatsapp';
    function draw(d) {
      var a = d.account || {};
      var pid = h('input', { type: 'text', value: a.phone_number_id || '', inputmode: 'numeric' }), waba = h('input', { type: 'text', value: a.waba_id || '', inputmode: 'numeric' });
      var token = h('input', { type: 'password', autocomplete: 'off', placeholder: d.account ? 'Dəyişmirsə boş saxlayın' : 'EAA…' });
      var tpl = h('input', { type: 'text', value: a.reminder_template || '', placeholder: 'məs. randevu_xatirlatma' }), lang = h('input', { type: 'text', value: a.reminder_lang || 'az' });
      var box = h('div', null,
        !d.server_ready ? h('div', { class: 'msg warn' }, '⚠️ Serverdə WHATSAPP_APP_SECRET və WHATSAPP_VERIFY_TOKEN hələ yazılmayıb. Onlar olmadan WhatsApp mesajları qəbul edilmir (addım 2–3).') : null,
        d.account ? h('div', { class: 'msg ok' }, '🟢 Qoşulub: ' + (a.display_phone || a.phone_number_id) + (a.verified_name ? ' · ' + a.verified_name : '')) : null,
        a.last_error ? h('div', { class: 'msg err' }, 'Son xəta (' + fmtDate(a.last_error_at) + '): ' + a.last_error) : null,
        h('details', { class: 'guide', open: !d.account }, h('summary', null, '📖 Necə qoşulur?'),
          h('ol', null,
            h('li', null, 'developers.facebook.com → My Apps → Create App → WhatsApp əlavə edin. Hazırda telefonda adi WhatsApp-da işləyən nömrəni yox, ayrıca nömrə istifadə edin.'),
            h('li', null, 'App settings → Basic → "App secret" dəyərini serverdə (Vercel → Settings → Environment Variables) WHATSAPP_APP_SECRET kimi yazın.'),
            h('li', null, 'Özünüz uzun təsadüfi söz uydurun, serverdə WHATSAPP_VERIFY_TOKEN kimi yazın və layihəni yenidən deploy edin.'),
            h('li', null, 'Meta-da WhatsApp → Configuration → Webhook: aşağıdakı ünvanı və həmin sözü yazın, sonra "messages" sahəsinə abunə olun.'),
            h('li', null, 'Business settings → System users: daimi token yaradın (icazələr: whatsapp_business_messaging, whatsapp_business_management).'),
            h('li', null, 'WhatsApp → API Setup bölməsindən Phone number ID və WhatsApp Business Account ID-ni götürüb bura yazın.'),
            h('li', null, 'Meta hesabında ödəniş üsulu əlavə edin: aylıq pulsuz limitdən sonra mesajlar ödənişlidir.')),
          h('label', null, 'Webhook ünvanı'), h('pre', { class: 'code' }, location.origin + '/api/whatsapp/webhook')),
        h('div', { class: 'row' }, h('div', null, h('label', null, 'Phone number ID'), pid), h('div', null, h('label', null, 'WhatsApp Business Account ID'), waba)),
        h('label', null, 'Giriş tokeni ', h('span', { class: 'hint' }, 'şifrələnmiş saxlanır, bir daha göstərilmir')), token,
        h('div', { class: 'row' }, h('div', null, h('label', null, 'Xatırlatma şablonu ', h('span', { class: 'hint' }, 'istəyə bağlı')), tpl), h('div', null, h('label', null, 'Şablonun dili'), lang)),
        h('p', { class: 'hint' }, 'Randevudan bir gün əvvəl xatırlatma göndərmək üçün WhatsApp Manager-də "Utility" şablonu yaradın və təsdiqlənməsini gözləyin. Mətndə 3 dəyişən olmalıdır: {{1}} ad, {{2}} xidmət, {{3}} vaxt. Nümunə: "Salam, {{1}}! {{2}} randevunuz {{3}} vaxtınadır. Gələ bilmirsinizsə, bizə yazın."'),
        can('owner') ? h('div', { class: 'actions' },
          h('button', { class: 'primary', onclick: function (e) {
            var btn = e.target; btn.disabled = true;
            api('PUT', base, { phoneNumberId: pid.value.trim(), wabaId: waba.value.trim(), token: token.value.trim(), reminderTemplate: tpl.value.trim(), reminderLang: lang.value.trim() })
              .then(function (x) { draw(x); flash(root, 'WhatsApp qoşuldu ✓', true); }).catch(function (err) { btn.disabled = false; flash(box, err.message); });
          } }, d.account ? 'Yadda saxla və yoxla' : '🔗 Qoş və yoxla'),
          d.account ? h('button', { class: 'danger', onclick: function () {
            if (!confirm('WhatsApp ayrılsın? Bot WhatsApp mesajlarına cavab verməyəcək.')) return;
            api('DELETE', base).then(load).catch(function (err) { flash(box, err.message); });
          } }, 'Ayır') : null) : h('p', { class: 'hint' }, 'WhatsApp-ı yalnız sahib (owner) qoşa bilər.'));
      put(root, box);
    }
    function load() { api('GET', base).then(draw).catch(function (e) { put(root, h('div', { class: 'msg err' }, e.message)); }); }
    load();
    return root;
  }

  // ---------- Conversations: filters, bulk actions, GDPR erase ----------
  function chatsTab(s) {
    var cf = state.cf;
    var f = {
      q: h('input', { type: 'search', value: cf.q || '', placeholder: '🔎 Mesaj mətnində axtar' }),
      channel: h('select', null, opts([['', 'Bütün kanallar'], ['widget', 'Widget'], ['whatsapp', 'WhatsApp'], ['api', 'API'], ['test', 'Test (panel)']], cf.channel)),
      lang: h('select', null, opts([['', 'Bütün dillər']].concat(Object.keys(LANG_SHORT).map(function (k) { return [k, LANG_SHORT[k]]; })), cf.lang)),
      from: h('input', { type: 'date', value: cf.from || '' }),
      to: h('input', { type: 'date', value: cf.to || '' }),
      archived: h('select', null, opts([['0', 'Arxivsiz'], ['1', 'Arxiv'], ['all', 'Hamısı']], cf.archived || '0')),
    };
    function read() { Object.keys(f).forEach(function (k) { cf[k] = f[k].value; }); }
    var listBox = h('div', null, h('p', null, 'Yüklənir…'));
    var log = h('div', { class: 'chatlog' });
    var selected = {};
    function bulk(action) {
      var ids = Object.keys(selected).filter(function (k) { return selected[k]; });
      if (!ids.length) { flash(listBox, 'Əvvəlcə söhbətləri seçin'); return; }
      if (action === 'delete' && !confirm(ids.length + ' söhbət və bütün mesajları həmişəlik silinsin?')) return;
      api('POST', '/sites/' + s.id + '/conversations/bulk', { ids: ids, action: action }).then(function () { put(log); load(); }).catch(function (e) { flash(listBox, e.message); });
    }
    function load() {
      read(); selected = {};
      api('GET', '/sites/' + s.id + '/conversations?' + qs(cf)).then(function (d) {
        if (!d.conversations.length) { put(listBox, h('p', null, 'Bu filtrə uyğun söhbət yoxdur.')); return; }
        var all = h('input', { type: 'checkbox', onchange: function () { listBox.querySelectorAll('tbody input[type=checkbox]').forEach(function (c) { c.checked = all.checked; c.dispatchEvent(new Event('change')); }); } });
        put(listBox, 
          h('div', { class: 'hint' }, 'Tapıldı: ' + d.total + (d.total > d.conversations.length ? ' (ilk ' + d.conversations.length + ' göstərilir)' : '')),
          h('table', null,
            h('thead', null, h('tr', null, h('th', null, can('editor') ? all : null), ['Son aktivlik', 'Kanal', 'Dil', 'İlk sual', 'Mesaj', ''].map(function (t) { return h('th', null, t); }))),
            h('tbody', null, d.conversations.map(function (c) {
              return h('tr', { class: c.archived ? 'archived' : '' },
                h('td', null, can('editor') ? h('input', { type: 'checkbox', onchange: function (e) { selected[c.id] = e.target.checked; } }) : null),
                h('td', null, fmtDate(c.last_at)), h('td', null, c.channel, c.origin ? h('div', { class: 'hint' }, c.origin) : null), h('td', null, LANG_SHORT[c.lang] || c.lang || '—'),
                h('td', null, c.preview || '—', c.tickets ? h('div', { class: 'hint' }, '🎫 bilet var') : null), h('td', null, c.message_count),
                h('td', null, h('button', { onclick: function () { openChat(c); } }, 'Bax')));
            }))));
      }).catch(function (e) { put(listBox, h('div', { class: 'msg err' }, e.message)); });
    }
    function openChat(c) {
      var base = '/sites/' + s.id + '/conversations/' + encodeURIComponent(c.id);
      api('GET', base + '/messages').then(function (m) {
                    put(log, [h('div', { class: 'actions headrow' }, h('h3', { class: 'nomargin' }, 'Söhbət · ' + fmtDate(c.created_at)),
                      can('owner') ? h('button', { class: 'danger', onclick: function () {
                        if (!confirm('Bu söhbət həmişəlik silinsin?')) return;
                        api('DELETE', '/sites/' + s.id + '/conversations/' + encodeURIComponent(c.id)).then(function () { put(log); load(); }).catch(showErr);
                      } }, '🗑 Sil') : null)].concat(m.messages.map(function (x) { return h('div', { class: 'm ' + x.role }, x.content); }),
                      c.channel === 'whatsapp' && can('editor') ? operatorBox(c, base, m.bot_paused_until) : null));
                    log.scrollIntoView({ behavior: 'smooth' });
      }).catch(showErr);
    }
    // Operator joins a WhatsApp chat: the message goes to the customer's phone and the bot stays silent.
    function operatorBox(c, base, pausedUntil) {
      var paused = pausedUntil > Date.now() / 1000;
      var text = h('textarea', { rows: 2, placeholder: 'Müştəriyə WhatsApp-da yazın…' });
      var box = h('div', { class: 'card inner' },
        h('p', { class: 'hint' }, paused ? '⏸ Bot bu söhbətdə susur: ' + fmtDate(pausedUntil) + ' tarixinə qədər.' : '🤖 Bu söhbətə bot cavab verir. Siz yazsanız, bot 12 saat susacaq.'),
        text,
        h('div', { class: 'actions' },
          h('button', { class: 'primary', onclick: function (e) {
            var btn = e.target;
            if (!text.value.trim()) return;
            btn.disabled = true;
            api('POST', base + '/reply', { body: text.value }).then(function () { openChat(c); }).catch(function (err) { btn.disabled = false; flash(box, err.message); });
          } }, '↩️ Göndər'),
          h('button', { onclick: function () {
            api('POST', base + '/bot', { paused: !paused }).then(function () { openChat(c); }).catch(function (err) { flash(box, err.message); });
          } }, paused ? '▶️ Botu yenidən işə sal' : '⏸ Botu sustur')));
      return box;
    }
    f.q.addEventListener('keydown', function (e) { if (e.key === 'Enter') load(); });
    ['channel', 'lang', 'archived', 'from', 'to'].forEach(function (k) { f[k].addEventListener('change', load); });
    load();
    var contact = h('input', { type: 'text', placeholder: 'məs. ali@example.com və ya +994501112233' });
    var gdpr = can('owner') ? h('details', { class: 'guide' }, h('summary', null, '🛡 Müştərinin məlumatlarını sil (GDPR / şəxsi məlumat tələbi)'),
      h('p', { class: 'hint' }, 'Bu e-poçt və ya telefonu ehtiva edən bütün söhbətlər, mesajlar, biletlər və randevular həmişəlik silinir.'),
      h('div', { class: 'actions' }, contact, h('button', { class: 'danger', onclick: function () {
        if (!contact.value.trim() || !confirm('"' + contact.value + '" ilə bağlı bütün məlumatlar həmişəlik silinsin?')) return;
        api('POST', '/sites/' + s.id + '/gdpr-delete', { contact: contact.value }).then(function (d) {
          flash(gdpr, 'Silindi: ' + d.conversations + ' söhbət, ' + d.tickets + ' bilet, ' + (d.appointments || 0) + ' randevu', true); contact.value = ''; load();
        }).catch(function (e) { flash(gdpr, e.message); });
      } }, 'Hamısını sil'))) : null;
    return h('div', null,
      h('div', { class: 'filters' }, f.q, f.channel, f.lang, f.from, f.to, f.archived,
        h('button', { onclick: load }, 'Axtar'),
        h('button', { onclick: function () { read(); download('/sites/' + s.id + '/export/conversations?' + qs(cf), 'sohbetler.csv').catch(showErr); } }, '⬇ CSV / Excel')),
      can('editor') ? h('div', { class: 'actions bulk' }, h('span', { class: 'hint' }, 'Seçilənlər:'),
        h('button', { onclick: function () { bulk('archive'); } }, '🗄 Arxivlə'), h('button', { onclick: function () { bulk('unarchive'); } }, '📤 Arxivdən çıxar'),
        can('owner') ? h('button', { class: 'danger', onclick: function () { bulk('delete'); } }, '🗑 Sil') : null) : null,
      listBox, log, gdpr);
  }

  // ---------- Unanswered questions ----------
  function unansweredTab(s) {
    var status = h('select', null, opts([['open', 'Açıq'], ['resolved', 'Həll edilib'], ['all', 'Hamısı']], 'open'));
    var box = h('div', null, h('p', null, 'Yüklənir…'));
    function load() {
      api('GET', '/sites/' + s.id + '/unanswered?status=' + status.value).then(function (d) {
        if (!d.questions.length) { put(box, h('p', null, status.value === 'open' ? '🎉 Cavabsız sual yoxdur.' : 'Siyahı boşdur.')); return; }
        put(box, h('table', null,
          h('thead', null, h('tr', null, ['Tarix', 'Sual', ''].map(function (t) { return h('th', null, t); }))),
          h('tbody', null, d.questions.map(function (u) {
            return h('tr', { class: u.resolved ? 'archived' : '' }, h('td', null, fmtDate(u.created_at)), h('td', null, u.question),
              h('td', { class: 'nowrap' }, can('editor') ? [
                h('button', { class: 'primary small', onclick: function () {
                  state.faqDraft = (state.faqDraft || (s.faq || []).map(function (f) { return { q: f.q, a: f.a }; }));
                  state.faqDraft.unshift({ q: u.question, a: '' });
                  // Marked resolved only after the FAQ is actually saved.
                  state.faqResolve = (state.faqResolve || []).concat([u.id]);
                  state.tab = 'faq'; renderSite();
                } }, '➕ FAQ-a cavab yaz'),
                h('button', { class: 'small', onclick: function () { api('PATCH', '/sites/' + s.id + '/unanswered/' + u.id, { resolved: !u.resolved }).then(load).catch(showErr); } }, u.resolved ? '↺' : '✔ Həll edildi'),
                h('button', { class: 'danger small', onclick: function () { api('DELETE', '/sites/' + s.id + '/unanswered/' + u.id).then(load).catch(showErr); } }, '✕'),
              ] : null));
          }))));
      }).catch(function (e) { put(box, h('div', { class: 'msg err' }, e.message)); });
    }
    status.addEventListener('change', load);
    load();
    return h('div', null,
      h('p', null, 'Botun bilik bazasında cavab tapa bilmədiyi suallar. Cavabı FAQ-a və ya bilik bazasına əlavə edin — növbəti dəfə bot cavab verəcək.'),
      h('div', { class: 'filters' }, status, h('button', { onclick: function () { download('/sites/' + s.id + '/export/unanswered', 'cavabsiz-suallar.csv').catch(showErr); } }, '⬇ CSV / Excel')),
      box);
  }

  // ---------- Statistics ----------
  function statsTab(s) {
    var period = h('select', null, opts([['7', 'Son 7 gün'], ['30', 'Son 30 gün'], ['90', 'Son 90 gün']], '30'));
    var box = h('div', null, h('p', null, 'Yüklənir…'));
    function tile(n, label) { return h('div', { class: 'tile' }, h('b', null, String(n)), label); }
    function bars(daily, key, label) {
      var max = Math.max.apply(null, daily.map(function (d) { return d[key]; }).concat([1]));
      return h('div', { class: 'chart' }, h('div', { class: 'chart-t' }, label + ' (maks. ' + max + ')'),
        h('div', { class: 'bars' }, daily.map(function (d) {
          return h('div', { class: 'barcol', title: d.day + ': ' + d[key] }, h('i', { style: 'height:' + Math.round(d[key] * 100 / max) + '%' }));
        })),
        h('div', { class: 'chart-x hint' }, h('span', null, daily[0].day), h('span', null, daily[daily.length - 1].day)));
    }
    function kv(title, obj, names) {
      var keys = Object.keys(obj);
      var total = keys.reduce(function (a, k) { return a + obj[k]; }, 0) || 1;
      return h('div', { class: 'kv' }, h('h3', null, title), keys.length ? keys.map(function (k) {
        return h('div', { class: 'kvrow' }, h('span', null, (names && names[k]) || k), h('span', { class: 'kvbar' }, h('i', { style: 'width:' + Math.round(obj[k] * 100 / total) + '%' })), h('b', null, String(obj[k])));
      }) : h('p', { class: 'hint' }, 'Məlumat yoxdur'));
    }
    function load() {
      api('GET', '/sites/' + s.id + '/stats?days=' + period.value).then(function (d) {
        var t = d.totals;
        put(box, 
          h('div', { class: 'tiles' }, tile(t.conversations, 'söhbət'), tile(t.messages, 'müştəri mesajı'), tile(t.tickets, 'bilet'), tile(t.openTickets, 'açıq bilet (hazırda)'), tile(t.unanswered, 'cavabsız sual'), tile(t.tokens.toLocaleString(), 'token')),
          bars(d.daily, 'conversations', '💬 Gündəlik söhbətlər'),
          bars(d.daily, 'messages', '✉️ Gündəlik müştəri mesajları'),
          h('div', { class: 'row3' }, kv('🌍 Dillər', d.langs, LANG_SHORT), kv('📡 Kanallar', d.channels), kv('🎫 Bilet növləri', d.categories, CATS)),
          h('h3', null, '🔥 Ən çox verilən suallar'),
          d.top.length ? h('ol', null, d.top.map(function (q) { return h('li', null, q.text, h('span', { class: 'hint' }, ' — ' + q.n + ' dəfə')); }))
            : h('p', { class: 'hint' }, 'Hələ təkrarlanan sual yoxdur.'));
      }).catch(function (e) { put(box, h('div', { class: 'msg err' }, e.message)); });
    }
    period.addEventListener('change', load);
    load();
    return h('div', null, h('div', { class: 'filters' }, period, h('span', { class: 'hint' }, 'Panel test söhbətləri daxil deyil. Tarixlər UTC ilə.')), box);
  }

  // ---------- Install ----------
  function installTab(s) {
    var origin = location.origin;
    var guide = origin + '/install/' + s.public_key;
    function copy(text, where) {
      navigator.clipboard.writeText(text).then(function () { flash(where, 'Kopyalandı ✓', true); }).catch(function () { flash(where, 'Kopyalamaq alınmadı — mətni əl ilə seçin'); });
    }
    // --- snippet builder ---
    var o = {
      lang: h('select', null, opts([['', 'Avtomatik (ziyarətçinin dili)'], ['az', 'Azərbaycan'], ['tr', 'Türkçe'], ['en', 'English'], ['ru', 'Русский'], ['de', 'Deutsch'], ['fr', 'Français'], ['es', 'Español']], '')),
      open: h('input', { type: 'checkbox' }),
      delay: h('input', { type: 'number', min: 0, max: 600, value: 0 }),
      nobtn: h('input', { type: 'checkbox' }),
      pos: h('select', null, opts([['', 'Ayarlardakı kimi'], ['right', 'Sağ'], ['left', 'Sol']], '')),
    };
    var pre = h('pre', { class: 'code' });
    function snippet() {
      var a = ' data-site-key="' + s.public_key + '"';
      if (o.lang.value) a += ' data-lang="' + o.lang.value + '"';
      if (o.pos.value) a += ' data-position="' + o.pos.value + '"';
      if (o.open.checked) { a += ' data-open="true"'; if (Number(o.delay.value) > 0) a += ' data-open-delay="' + Math.min(600, Math.floor(Number(o.delay.value))) + '"'; }
      if (o.nobtn.checked) a += ' data-button="false"';
      return '<script src="' + origin + '/widget.js"' + a + ' async></' + 'script>';
    }
    function draw() { pre.textContent = snippet(); }
    [o.lang, o.open, o.delay, o.nobtn, o.pos].forEach(function (el) { el.addEventListener('input', draw); el.addEventListener('change', draw); });
    draw();

    var message = function () {
      return 'Salam! Saytımıza chatbot əlavə etmək üçün təlimat:\n' + guide + '\n\n' +
        'Qısaca: bu bir sətirlik kodu saytın bütün səhifələrində </body> teqindən əvvəl yerləşdirin:\n' + snippet() + '\n\n' +
        'WordPress, Wix, Shopify, Tilda, Webflow, Google Tag Manager üçün addım-addım izah linkdədir.';
    };
    var share = h('div', { class: 'share' },
      h('h3', null, '📤 Müştəriyə / proqramçıya göndərin'),
      h('p', null, 'Bu link hər şeyi izah edən hazır təlimat səhifəsidir (kod, WordPress / Wix / Shopify / Tilda / Webflow / GTM addımları, düymələr, JS API). Linkdə gizli məlumat yoxdur.'),
      h('div', { class: 'linkrow' }, h('input', { type: 'text', readonly: true, value: guide, onclick: function () { this.select(); } })),
      h('div', { class: 'actions' },
        h('button', { class: 'primary', onclick: function () { copy(guide, share); } }, '🔗 Linki kopyala'),
        h('button', { onclick: function () { copy(message(), share); } }, '✉️ Hazır mesajı kopyala (WhatsApp / e-poçt)'),
        h('a', { class: 'btn', href: guide, target: '_blank', rel: 'noopener' }, '👁 Təlimatı aç')));

    var domainWarn = !s.allowed_origins.length
      ? h('div', { class: 'msg warn' }, '⚠️ İcazəli domen yoxdur — widget heç bir saytda açılmayacaq. Müştərinin saytının ünvanını "⚙️ Ayarlar → İcazəli domenlər"-ə əlavə edin (məs. https://example.com və https://www.example.com).')
      : h('p', { class: 'hint' }, 'İcazəli domenlər: ' + s.allowed_origins.join(', ') + ' — müştərinin saytı bu siyahıda olmalıdır.');

    var box = h('div', null,
      share,
      domainWarn,
      h('h3', null, '1) Widget kodu'),
      h('div', { class: 'row3' },
        h('div', null, h('label', null, 'Dil'), o.lang),
        h('div', null, h('label', null, 'Düymənin yeri'), o.pos),
        h('div', null, h('label', null, 'Avtomatik açılma (saniyə sonra)'), o.delay)),
      h('label', { class: 'check' }, o.open, 'Səhifə açılanda chat avtomatik açılsın'),
      h('label', { class: 'check' }, o.nobtn, 'Dairəvi düyməni gizlət (chat saytın öz düymələri ilə açılır)'),
      pre,
      h('div', { class: 'actions' }, h('button', { class: 'primary', onclick: function () { copy(snippet(), box); } }, '📋 Kodu kopyala')),
      h('p', { class: 'hint' }, 'Kodu saytın bütün səhifələrində </body> teqindən əvvəl yerləşdirin. Açıq açar (pk_) ictimaidir — gizli deyil.'),

      h('h3', null, '2) Saytın öz düymələri ilə (kodsuz)'),
      h('pre', { class: 'code' }, '<a href="#" data-chatbot-open>Bizə yazın</a>\n<button data-chatbot-ask="Çatdırılma neçə günə olur?">Çatdırılma?</button>'),
      h('h3', null, '3) JavaScript API (proqramçılar üçün)'),
      h('pre', { class: 'code' }, "SecureChatbot.open();  SecureChatbot.close();  SecureChatbot.toggle();\nSecureChatbot.ask('Qiymətlər nədir?');   // aç və sualı göndər\nSecureChatbot.setLanguage('en');\nSecureChatbot.on('ticket', function () { /* məs. gtag('event','generate_lead') */ });\n// hadisələr: ready, open, close, message, ticket (yazışma mətni sayta ötürülmür)"),

      h('h3', null, '4) REST API — öz serveriniz / mobil tətbiq üçün'),
      h('p', null, 'Widget-siz, öz interfeysinizdən bota sual göndərmək üçün. Gizli açar (sk_) yalnız serverdə saxlanmalıdır — onu heç vaxt sayt koduna, widget-ə və ya müştəriyə göndərilən təlimata qoymayın.'),
      h('pre', { class: 'code' }, 'curl -X POST ' + origin + '/api/v1/chat \\\n  -H "Authorization: Bearer sk_SIZIN_GIZLI_ACARINIZ" \\\n  -H "Content-Type: application/json" \\\n  -d \'{"message":"Salam, qiymətləriniz nədir?","conversation_id":"musteri-12345"}\''),
      h('h3', null, 'Açarlar'),
      h('p', null, 'Açıq açar: ', h('code', null, s.public_key)),
      can('owner') ? h('div', { class: 'actions' },
        h('button', { onclick: function () {
          if (!confirm('Yeni gizli açar yaradılsın? Köhnəsi dərhal etibarsız olacaq.')) return;
          api('POST', '/sites/' + s.id + '/rotate-secret').then(function (d) { renderSite(d.secret_key); }).catch(showErr);
        } }, '🔑 Gizli açarı yenilə'),
        h('button', { onclick: function () {
          if (!confirm('Açıq açar dəyişsin? Saytdakı widget kodunu və müştəriyə göndərdiyiniz təlimat linkini də yeniləməli olacaqsınız.')) return;
          api('POST', '/sites/' + s.id + '/rotate-public').then(function () { openSite(s.id); }).catch(showErr);
        } }, 'Açıq açarı yenilə')) : h('p', { class: 'hint' }, 'Açarları yalnız sahib (owner) dəyişə bilər.'));
    return box;
  }

  // ---------- boot ----------
  api('GET', '/me').then(afterLogin).catch(function () {
    api('GET', '/setup').then(function (d) { if (d.needsSetup) renderSetup(); else renderLogin(); }).catch(function () { renderLogin(); });
  });
})();
