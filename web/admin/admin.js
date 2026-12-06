(function () {
  'use strict';
  var app = document.getElementById('app');
  var state = { email: null, csrf: null, sites: [], site: null, tab: 'settings' };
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

  // ---------- tiny DOM helper (textContent only — no innerHTML anywhere) ----------
  function h(tag, attrs) {
    var el = document.createElement(tag);
    var children = Array.prototype.slice.call(arguments, 2);
    if (attrs) Object.keys(attrs).forEach(function (k) {
      var v = attrs[k];
      if (v === null || v === undefined || v === false) return;
      if (k.slice(0, 2) === 'on') el.addEventListener(k.slice(2), v);
      else if (k === 'class') el.className = v;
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
  function fmtDate(ts) { return ts ? new Date(ts * 1000).toLocaleString() : ''; }

  function api(method, path, body) {
    var headers = { 'Content-Type': 'application/json' };
    if (state.csrf) headers['X-CSRF-Token'] = state.csrf;
    return fetch('/admin/api' + path, {
      method: method, headers: headers, credentials: 'same-origin', cache: 'no-store',
      body: body ? JSON.stringify(body) : undefined,
    }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (data) {
        if (r.status === 401 && path !== '/login' && path !== '/setup') { state.email = null; state.csrf = null; renderLogin(); }
        if (!r.ok) throw new Error(data.error || ('HTTP ' + r.status));
        return data;
      });
    });
  }

  function showErr(e) {
    var wrap = app.querySelector('.wrap');
    if (wrap) flash(wrap, e && e.message ? e.message : String(e)); else alert(e && e.message ? e.message : String(e));
  }

  function flash(container, text, ok) {
    var m = h('div', { class: 'msg ' + (ok ? 'ok' : 'err') }, text);
    container.prepend(m);
    setTimeout(function () { m.remove(); }, 6000);
  }

  // ---------- Login ----------
  function renderLogin() {
    var email = h('input', { type: 'email', required: true, autocomplete: 'username' });
    var pass = h('input', { type: 'password', required: true, autocomplete: 'current-password' });
    var card = h('form', { class: 'card login', onsubmit: function (e) {
      e.preventDefault();
      api('POST', '/login', { email: email.value, password: pass.value }).then(function (d) {
        state.email = d.email; state.csrf = d.csrf; loadSites();
      }).catch(function (err) { flash(card, err.message); pass.value = ''; });
    } },
      h('h2', null, '🔐 Admin girişi'),
      h('label', null, 'E-poçt'), email,
      h('label', null, 'Şifrə'), pass,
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
      api('POST', '/setup', { token: token.value, email: email.value, password: pass.value }).then(function (d) {
        state.email = d.email; state.csrf = d.csrf; loadSites();
      }).catch(function (err) { flash(card, err.message); });
    } },
      h('h2', null, '🛠 İlk quraşdırma'),
      h('p', { class: 'hint' }, 'Hələ admin yoxdur. Serverdə təyin edilmiş SETUP_TOKEN kodunu daxil edib ilk admin hesabını yaradın.'),
      h('label', null, 'Quraşdırma kodu (SETUP_TOKEN)'), token,
      h('label', null, 'E-poçt'), email,
      h('label', null, 'Şifrə (ən azı 12 simvol, hərf + rəqəm)'), pass,
      h('div', { class: 'actions' }, h('button', { class: 'primary', type: 'submit' }, 'Admin yarat')));
    mount(card);
  }

  function topbar() {
    return h('div', { class: 'top' },
      h('h1', null, '🤖 Chatbot Admin'),
      h('div', { class: 'right' },
        h('span', null, state.email),
        h('button', { class: 'link', onclick: renderPassword }, 'Şifrəni dəyiş'),
        h('button', { class: 'link', onclick: function () {
          api('POST', '/logout').finally(function () { state.csrf = null; renderLogin(); });
        } }, 'Çıxış')));
  }

  function renderPassword() {
    var cur = h('input', { type: 'password', autocomplete: 'current-password' });
    var nw = h('input', { type: 'password', autocomplete: 'new-password' });
    var card = h('div', { class: 'card' },
      h('h2', null, 'Şifrəni dəyiş'),
      h('label', null, 'Cari şifrə'), cur,
      h('label', null, 'Yeni şifrə ', h('span', { class: 'hint' }, '(ən azı 12 simvol, hərf + rəqəm)')), nw,
      h('div', { class: 'actions' },
        h('button', { class: 'primary', onclick: function () {
          api('POST', '/password', { current: cur.value, next: nw.value })
            .then(function () { flash(card, 'Şifrə dəyişdirildi', true); cur.value = nw.value = ''; })
            .catch(function (e) { flash(card, e.message); });
        } }, 'Yadda saxla'),
        h('button', { onclick: loadSites }, 'Geri')));
    mount(h('div', null, topbar(), h('div', { class: 'wrap' }, card)));
  }

  // ---------- Sites list ----------
  function loadSites() {
    api('GET', '/sites').then(function (d) { state.sites = d.sites; renderSites(); }).catch(function () {});
  }

  function renderSites(newSecret) {
    var name = h('input', { type: 'text', placeholder: 'məs. Mənim Saytım' });
    var origins = h('input', { type: 'text', placeholder: 'https://example.com, https://www.example.com' });
    var createCard = h('div', { class: 'card' },
      h('h2', null, '➕ Yeni sayt əlavə et'),
      h('div', { class: 'row' },
        h('div', null, h('label', null, 'Saytın adı'), name),
        h('div', null, h('label', null, 'İcazəli domenlər ', h('span', { class: 'hint' }, '(vergüllə)')), origins)),
      h('div', { class: 'actions' }, h('button', { class: 'primary', onclick: function () {
        api('POST', '/sites', { name: name.value, allowed_origins: origins.value })
          .then(function (d) { state.sites.unshift(d.site); openSite(d.site.id, d.secret_key); })
          .catch(function (e) { flash(createCard, e.message); });
      } }, 'Yarat')));

    var list = h('div', { class: 'sites' }, state.sites.map(function (s) {
      return h('button', { class: 'site', onclick: function () { openSite(s.id); } },
        h('strong', null, s.name), h('br'),
        h('span', { class: 'muted' }, (s.allowed_origins[0] || 'domen yoxdur') + (s.active ? '' : ' • deaktiv')));
    }));
    mount(h('div', null, topbar(), h('div', { class: 'wrap' },
      createCard,
      h('div', { class: 'card' }, h('h2', null, 'Saytlarım'), state.sites.length ? list : h('p', null, 'Hələ sayt yoxdur.')))));
  }

  // ---------- Site detail ----------
  function openSite(id, newSecret) {
    api('GET', '/sites/' + id).then(function (d) { state.site = d.site; state.tab = newSecret ? 'install' : state.tab || 'settings'; renderSite(newSecret); }).catch(showErr);
  }

  function renderSite(newSecret) {
    var s = state.site;
    var tabs = [['settings', '⚙️ Ayarlar'], ['knowledge', '📚 Bilik bazası'], ['install', '🔌 Quraşdırma'], ['tickets', '🎫 Biletlər'], ['chats', '💬 Söhbətlər']];
    var body = h('div');
    var tabBar = h('div', { class: 'tabs' }, tabs.map(function (t) {
      return h('button', { class: state.tab === t[0] ? 'active' : '', onclick: function () { state.tab = t[0]; renderSite(); } }, t[1]);
    }));
    var header = h('div', { class: 'card' },
      h('div', { class: 'actions headrow' },
        h('h2', { class: 'nomargin' }, s.name),
        h('button', { onclick: loadSites }, '← Bütün saytlar')),
      h('div', { class: 'stats' },
        h('span', { class: 'stat' }, h('b', null, (s.usage_today || {}).requests || 0), 'bu gün sorğu'),
        h('span', { class: 'stat' }, h('b', null, (s.usage_today || {}).tokens || 0), 'bu gün token / ' + s.daily_token_limit)),
      newSecret ? h('div', { class: 'secret' },
        h('strong', null, '⚠️ Gizli API açarı (yalnız bir dəfə göstərilir, təhlükəsiz yerdə saxlayın):'), h('br'),
        h('code', null, newSecret)) : null);

    if (state.tab === 'settings') body.appendChild(settingsTab(s));
    if (state.tab === 'knowledge') body.appendChild(knowledgeTab(s));
    if (state.tab === 'install') body.appendChild(installTab(s));
    if (state.tab === 'tickets') body.appendChild(ticketsTab(s));
    if (state.tab === 'chats') body.appendChild(chatsTab(s));

    mount(h('div', null, topbar(), h('div', { class: 'wrap' }, header, h('div', { class: 'card' }, tabBar, body))));
  }

  function save(card, patch) {
    return api('PUT', '/sites/' + state.site.id, patch).then(function (d) {
      var usage = state.site.usage_today;
      state.site = d.site; state.site.usage_today = usage;
      renderSite();
      flash(app.querySelector('.wrap > .card:last-child') || card, 'Yadda saxlanıldı ✓', true);
    }).catch(function (e) { flash(card, e.message); });
  }

  function settingsTab(s) {
    var st = s.settings;
    var f = {
      name: h('input', { type: 'text', value: s.name }),
      origins: h('textarea', { rows: 3, value: s.allowed_origins.join('\n') }),
      botName: h('input', { type: 'text', value: st.botName }),
      welcome: h('input', { type: 'text', value: st.welcomeMessage }),
      color: h('input', { type: 'color', value: st.primaryColor }),
      position: h('select', null, h('option', { value: 'right' }, 'Sağ'), h('option', { value: 'left' }, 'Sol')),
      language: h('select', null, LANG_OPTIONS.map(function (o) { return h('option', { value: o[0] }, o[1]); })),
      moderation: h('input', { type: 'checkbox', checked: st.moderation }),
      active: h('input', { type: 'checkbox', checked: s.active }),
      limit: h('input', { type: 'number', value: s.daily_token_limit, min: 1000 }),
      tg: h('input', { type: 'text', value: st.notifyTelegramChatId, placeholder: 'məs. 123456789' }),
      email: h('input', { type: 'email', value: st.notifyEmail }),
      webhook: h('input', { type: 'url', value: st.webhookUrl, placeholder: 'https://...' }),
      webhookSecret: h('input', { type: 'password', value: st.webhookSecret, autocomplete: 'off' }),
    };
    f.position.value = st.position;
    f.language.value = st.language || 'auto';
    var wm = st.welcomeMessages || {};
    var wmInputs = {};
    WELCOME_LANGS.forEach(function (l) { wmInputs[l[0]] = h('input', { type: 'text', value: wm[l[0]] || '', placeholder: l[2] }); });
    var card = h('div', null,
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
        h('div', null, h('label', null, 'Mövqe'), f.position)),
      h('div', { class: 'row' },
        h('div', null, h('label', null, 'Cavab dili ', h('span', { class: 'hint' }, '(Avtomatik = müştəri hansı dildə yazırsa)')), f.language),
        h('div', null, h('label', null, 'Gündəlik token limiti ', h('span', { class: 'hint' }, '(xərcə nəzarət)')), f.limit)),
      h('label', { class: 'check' }, f.moderation, 'Moderasiya — zərərli məzmunu bloklayır (yalnız OpenAI ilə işləyir; Gemini-də avtomatik sönülüdür)'),
      h('label', { class: 'check' }, f.active, 'Aktiv'),
      h('h3', null, '🔔 Bildirişlər — müştəri problemi / sifariş olduqda dərhal xəbər alın'),
      h('div', { class: 'row' },
        h('div', null, h('label', null, 'Telegram chat ID ', h('span', { class: 'hint' }, '(serverdə TELEGRAM_BOT_TOKEN lazımdır)')), f.tg),
        h('div', null, h('label', null, 'E-poçt ', h('span', { class: 'hint' }, '(serverdə SMTP lazımdır)')), f.email)),
      h('div', { class: 'row' },
        h('div', null, h('label', null, 'Webhook URL ', h('span', { class: 'hint' }, '(HMAC imzalı POST)')), f.webhook),
        h('div', null, h('label', null, 'Webhook sirri'), f.webhookSecret)),
      h('div', { class: 'actions' },
        h('button', { class: 'primary', onclick: function () {
          save(card, {
            name: f.name.value, allowed_origins: f.origins.value, daily_token_limit: Number(f.limit.value), active: f.active.checked,
            settings: {
              botName: f.botName.value, welcomeMessage: f.welcome.value, primaryColor: f.color.value, position: f.position.value,
              language: f.language.value, moderation: f.moderation.checked,
              welcomeMessages: Object.keys(wmInputs).reduce(function (acc, k) { acc[k] = wmInputs[k].value; return acc; }, {}),
              notifyTelegramChatId: f.tg.value, notifyEmail: f.email.value, webhookUrl: f.webhook.value, webhookSecret: f.webhookSecret.value,
            },
          });
        } }, 'Yadda saxla'),
        h('button', { onclick: function () {
          api('POST', '/sites/' + s.id + '/test-notify').then(function (d) {
            flash(card, 'Nəticə: ' + Object.keys(d.results).map(function (k) { return k + '=' + d.results[k]; }).join(', '), true);
          }).catch(function (e) { flash(card, e.message); });
        } }, 'Test bildirişi göndər'),
        h('button', { class: 'danger', onclick: function () {
          if (!confirm('"' + s.name + '" saytını və bütün söhbətlərini silmək istədiyinizə əminsiniz?')) return;
          api('DELETE', '/sites/' + s.id).then(loadSites).catch(function (e) { flash(card, e.message); });
        } }, 'Saytı sil')));
    return card;
  }

  function knowledgeTab(s) {
    var biz = h('textarea', { value: s.business_info, placeholder: 'Məs: Biz Bakıda veb-sayt hazırlanması, SEO və rəqəmsal marketinq xidmətləri göstəririk. İş saatları: B.e–Cümə 09:00–18:00. Telefon: ...' });
    var kb = h('textarea', { class: 'big', value: s.knowledge, placeholder: 'Xidmətlər, qiymətlər, FAQ, çatdırılma/qaytarma qaydaları, tez-tez rast gəlinən problemlər və həlləri...\n\nParagrafları boş sətirlə ayırın.' });
    var file = h('input', { type: 'file', accept: '.txt,.md,.csv,.json', onchange: function () {
      var fl = file.files[0];
      if (!fl) return;
      if (fl.size > 500000) { flash(card, 'Fayl 500 KB-dan böyükdür'); return; }
      fl.text().then(function (t) { kb.value = (kb.value ? kb.value + '\n\n' : '') + t; });
    } });
    var card = h('div', null,
      h('label', null, 'Biznes haqqında qısa təsvir ', h('span', { class: 'hint' }, '— hər cavabda bota verilir: nə edirsiniz, kimlərə, harada, əlaqə')), biz,
      h('label', null, 'Bilik bazası ', h('span', { class: 'hint' }, '— bot sualla uyğun hissələri avtomatik tapır (maks. 500 000 simvol)')), kb,
      h('label', null, 'Və ya mətn faylı əlavə et (.txt, .md)'), file,
      h('div', { class: 'actions' }, h('button', { class: 'primary', onclick: function () {
        save(card, { business_info: biz.value, knowledge: kb.value });
      } }, 'Yadda saxla')));
    return card;
  }

  function installTab(s) {
    var origin = location.origin;
    var snippet = '<script src="' + origin + '/widget.js" data-site-key="' + s.public_key + '" async></' + 'script>';
    var curl = 'curl -X POST ' + origin + '/api/v1/chat \\\n  -H "Authorization: Bearer sk_SIZIN_GIZLI_ACARINIZ" \\\n  -H "Content-Type: application/json" \\\n  -d \'{"message":"Salam, qiymətləriniz nədir?","conversation_id":"musteri-12345"}\'';
    var box = h('div', null,
      h('h3', null, '1) Sayta widget əlavə et (ən asan yol)'),
      h('p', null, 'Bu kodu saytınızın bütün səhifələrində </body> teqindən əvvəl yerləşdirin:'),
      h('pre', { class: 'code' }, snippet),
      h('p', { class: 'hint' }, 'Vacib: saytın domeni "Ayarlar → İcazəli domenlər" siyahısında olmalıdır, əks halda widget açılmayacaq. Açıq açar (pk_) ictimaidir — gizli deyil.'),
      h('h3', null, '2) REST API (öz interfeysiniz / mobil tətbiq backend-i üçün)'),
      h('p', null, 'Gizli açar (sk_) yalnız serverinizdə saxlanmalıdır — heç vaxt brauzer koduna qoymayın.'),
      h('pre', { class: 'code' }, curl),
      h('h3', null, 'Açarlar'),
      h('p', null, 'Açıq açar: ', h('code', null, s.public_key)),
      h('div', { class: 'actions' },
        h('button', { onclick: function () {
          if (!confirm('Yeni gizli açar yaradılsın? Köhnəsi dərhal etibarsız olacaq.')) return;
          api('POST', '/sites/' + s.id + '/rotate-secret').then(function (d) { renderSite(d.secret_key); }).catch(showErr);
        } }, '🔑 Gizli açarı yenilə'),
        h('button', { onclick: function () {
          if (!confirm('Açıq açar dəyişsin? Saytdakı widget kodunu da yeniləməli olacaqsınız.')) return;
          api('POST', '/sites/' + s.id + '/rotate-public').then(function () { openSite(s.id); }).catch(showErr);
        } }, 'Açıq açarı yenilə')));
    return box;
  }

  function ticketsTab(s) {
    var box = h('div', null, h('p', null, 'Yüklənir…'));
    api('GET', '/sites/' + s.id + '/tickets').then(function (d) {
      if (!d.tickets.length) { box.replaceChildren(h('p', null, 'Hələ bilet yoxdur.')); return; }
      box.replaceChildren(h('table', null,
        h('thead', null, h('tr', null, ['#', 'Tarix', 'Növ', 'Təcililik', 'Xülasə', 'Müştəri', 'Status'].map(function (t) { return h('th', null, t); }))),
        h('tbody', null, d.tickets.map(function (t) {
          return h('tr', null,
            h('td', null, t.id), h('td', null, fmtDate(t.created_at)), h('td', null, t.category),
            h('td', null, h('span', { class: 'badge ' + t.urgency }, t.urgency)),
            h('td', null, t.summary),
            h('td', null, t.customer_name || '', t.customer_contact ? h('div', null, t.customer_contact) : null),
            h('td', null, h('button', { onclick: function () {
              api('PATCH', '/sites/' + s.id + '/tickets/' + t.id, { status: t.status === 'open' ? 'closed' : 'open' }).then(function () { renderSite(); }).catch(showErr);
            } }, t.status === 'open' ? '✔ Bağla' : '↺ Aç')));
        }))));
    }).catch(function (e) { box.replaceChildren(h('div', { class: 'msg err' }, e.message)); });
    return box;
  }

  function chatsTab(s) {
    var box = h('div', null, h('p', null, 'Yüklənir…'));
    api('GET', '/sites/' + s.id + '/conversations').then(function (d) {
      if (!d.conversations.length) { box.replaceChildren(h('p', null, 'Hələ söhbət yoxdur.')); return; }
      var log = h('div', { class: 'chatlog' });
      box.replaceChildren(h('table', null,
        h('thead', null, h('tr', null, ['Son aktivlik', 'Kanal', 'Mənbə', 'Mesaj', ''].map(function (t) { return h('th', null, t); }))),
        h('tbody', null, d.conversations.map(function (c) {
          return h('tr', null, h('td', null, fmtDate(c.last_at)), h('td', null, c.channel), h('td', null, c.origin || '—'), h('td', null, c.message_count),
            h('td', null, h('button', { onclick: function () {
              api('GET', '/sites/' + s.id + '/conversations/' + encodeURIComponent(c.id) + '/messages').then(function (m) {
                log.replaceChildren.apply(log, [h('h3', null, 'Söhbət')].concat(m.messages.map(function (x) { return h('div', { class: 'm ' + x.role }, x.content); })));
                log.scrollIntoView({ behavior: 'smooth' });
              }).catch(showErr);
            } }, 'Bax')));
        }))), log);
    }).catch(function (e) { box.replaceChildren(h('div', { class: 'msg err' }, e.message)); });
    return box;
  }

  // ---------- boot ----------
  api('GET', '/me').then(function (d) { state.email = d.email; state.csrf = d.csrf; loadSites(); }).catch(function () {
    api('GET', '/setup').then(function (d) { if (d.needsSetup) renderSetup(); else renderLogin(); }).catch(function () { renderLogin(); });
  });
})();
