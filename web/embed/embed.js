(function () {
  'use strict';
  var cfg;
  try { cfg = JSON.parse(document.querySelector('meta[name="cb-config"]').getAttribute('content')); } catch (e) { return; }

  var $messages = document.getElementById('messages');
  var $input = document.getElementById('input');
  var $send = document.getElementById('send');
  var STORE_KEY = 'cb:' + cfg.pk;
  var busy = false;


  // ---------- UI translations ----------
  var I18N = {
    az: { offline: 'oflayn', offlineNote: 'Hazırda operator yoxdur. Sualınızı yazın — bot cavab verəcək, lazım olsa adınızı və telefonunuzu qoyun, sizinlə əlaqə saxlayacağıq.', inactive: 'Bu chat müvəqqəti olaraq söndürülüb.',
      placeholder: 'Mesajınızı yazın…', online: 'onlayn', close: 'Bağla', send: 'Göndər', message: 'Mesaj',
      footer: 'Süni intellekt cavabları səhv ola bilər. Həssas məlumat (kart, şifrə) paylaşmayın.',
      welcome: 'Salam! 👋 Sizə necə kömək edə bilərəm?', token: 'Sessiya yeniləndi, mesajı bir daha göndərin.',
      rate: 'Çox sürətli yazırsınız. Bir az gözləyin.', network: 'Bağlantı xətası. İnterneti yoxlayın.',
      forbidden: 'Bu saytda chat istifadəsinə icazə yoxdur.', error: 'Xəta baş verdi. Yenidən cəhd edin.' },
    tr: { offline: 'çevrimdışı', offlineNote: 'Şu anda operatör yok. Sorunuzu yazın — bot yanıtlayacak; gerekirse adınızı ve telefonunuzu bırakın, size dönüş yapacağız.', inactive: 'Bu sohbet geçici olarak devre dışı.',
      placeholder: 'Mesajınızı yazın…', online: 'çevrimiçi', close: 'Kapat', send: 'Gönder', message: 'Mesaj',
      footer: 'Yapay zekâ yanıtları hatalı olabilir. Hassas bilgilerinizi (kart, şifre) paylaşmayın.',
      welcome: 'Merhaba! 👋 Size nasıl yardımcı olabilirim?', token: 'Oturum yenilendi, lütfen mesajınızı tekrar gönderin.',
      rate: 'Çok hızlı yazıyorsunuz. Lütfen biraz bekleyin.', network: 'Bağlantı hatası. İnternetinizi kontrol edin.',
      forbidden: 'Bu sitede sohbet kullanımına izin verilmiyor.', error: 'Bir hata oluştu. Lütfen tekrar deneyin.' },
    en: { offline: 'offline', offlineNote: 'No operator is online right now. Ask your question — the bot will answer; if needed, leave your name and phone and we will get back to you.', inactive: 'This chat is temporarily unavailable.',
      placeholder: 'Type your message…', online: 'online', close: 'Close', send: 'Send', message: 'Message',
      footer: 'AI answers may be inaccurate. Do not share sensitive data (cards, passwords).',
      welcome: 'Hi! 👋 How can I help you?', token: 'Your session was refreshed, please send your message again.',
      rate: 'You are typing too fast. Please wait a moment.', network: 'Connection error. Please check your internet.',
      forbidden: 'Chat is not allowed on this site.', error: 'Something went wrong. Please try again.' },
    de: { offline: 'offline', offlineNote: 'Gerade ist kein Mitarbeiter online. Stellen Sie Ihre Frage — der Bot antwortet; hinterlassen Sie bei Bedarf Name und Telefonnummer, wir melden uns.', inactive: 'Dieser Chat ist vorübergehend nicht verfügbar.',
      placeholder: 'Nachricht eingeben…', online: 'online', close: 'Schließen', send: 'Senden', message: 'Nachricht',
      footer: 'KI-Antworten können ungenau sein. Teilen Sie keine sensiblen Daten (Karten, Passwörter).',
      welcome: 'Hallo! 👋 Wie kann ich Ihnen helfen?', token: 'Ihre Sitzung wurde erneuert, bitte senden Sie Ihre Nachricht erneut.',
      rate: 'Sie schreiben zu schnell. Bitte warten Sie einen Moment.', network: 'Verbindungsfehler. Bitte prüfen Sie Ihre Internetverbindung.',
      forbidden: 'Der Chat ist auf dieser Website nicht erlaubt.', error: 'Etwas ist schiefgelaufen. Bitte versuchen Sie es erneut.' },
    fr: { offline: 'hors ligne', offlineNote: 'Aucun conseiller n’est disponible pour le moment. Posez votre question — le bot répondra ; si besoin, laissez votre nom et votre téléphone, nous vous recontacterons.', inactive: 'Ce chat est temporairement indisponible.',
      placeholder: 'Écrivez votre message…', online: 'en ligne', close: 'Fermer', send: 'Envoyer', message: 'Message',
      footer: 'Les réponses de l’IA peuvent être inexactes. Ne partagez pas de données sensibles (cartes, mots de passe).',
      welcome: 'Bonjour ! 👋 Comment puis-je vous aider ?', token: 'Votre session a été actualisée, veuillez renvoyer votre message.',
      rate: 'Vous écrivez trop vite. Veuillez patienter un instant.', network: 'Erreur de connexion. Vérifiez votre connexion Internet.',
      forbidden: 'Le chat n’est pas autorisé sur ce site.', error: 'Une erreur est survenue. Veuillez réessayer.' },
    es: { offline: 'desconectado', offlineNote: 'Ahora no hay ningún operador disponible. Escribe tu pregunta — el bot responderá; si lo necesitas, deja tu nombre y teléfono y te contactaremos.', inactive: 'Este chat no está disponible temporalmente.',
      placeholder: 'Escribe tu mensaje…', online: 'en línea', close: 'Cerrar', send: 'Enviar', message: 'Mensaje',
      footer: 'Las respuestas de la IA pueden ser inexactas. No compartas datos sensibles (tarjetas, contraseñas).',
      welcome: '¡Hola! 👋 ¿En qué puedo ayudarte?', token: 'Tu sesión se ha renovado, vuelve a enviar tu mensaje.',
      rate: 'Estás escribiendo demasiado rápido. Espera un momento.', network: 'Error de conexión. Revisa tu conexión a Internet.',
      forbidden: 'El chat no está permitido en este sitio.', error: 'Algo salió mal. Inténtalo de nuevo.' },
    ru: { offline: 'не в сети', offlineNote: 'Сейчас операторов нет на месте. Задайте вопрос — бот ответит; при необходимости оставьте имя и телефон, мы с вами свяжемся.', inactive: 'Этот чат временно недоступен.',
      placeholder: 'Введите сообщение…', online: 'в сети', close: 'Закрыть', send: 'Отправить', message: 'Сообщение',
      footer: 'Ответы ИИ могут быть неточными. Не сообщайте конфиденциальные данные (карты, пароли).',
      welcome: 'Здравствуйте! 👋 Чем могу помочь?', token: 'Сессия обновлена, отправьте сообщение ещё раз.',
      rate: 'Вы пишете слишком быстро. Подождите немного.', network: 'Ошибка соединения. Проверьте интернет.',
      forbidden: 'Чат не разрешён на этом сайте.', error: 'Произошла ошибка. Попробуйте ещё раз.' }
  };
  // The page that embeds the widget (exact origin, from the server). Messages go only there.
  var PARENT = cfg.po || '*';
  function toParent(msg) { try { parent.postMessage(msg, PARENT); } catch (e) { /* ignore */ } }
  function pickLang() {
    var q = /[?&]lang=([a-z]{2})\b/.exec(location.search);
    if (q && I18N[q[1]]) return q[1]; // data-lang on the site's script tag
    if (cfg.language && I18N[cfg.language]) return cfg.language;
    var list = (navigator.languages && navigator.languages.length ? navigator.languages : [navigator.language || 'en']);
    for (var i = 0; i < list.length; i++) {
      var code = String(list[i] || '').slice(0, 2).toLowerCase();
      if (I18N[code]) return code;
    }
    return 'en';
  }
  var lang = pickLang();
  var T = I18N[lang];
  function applyLang() {
    T = I18N[lang];
    document.documentElement.lang = lang;
    $input.placeholder = T.placeholder;
    $input.setAttribute('aria-label', T.message);
    $send.setAttribute('aria-label', T.send);
    document.getElementById('closeBtn').setAttribute('aria-label', T.close);
    document.querySelector('.status').textContent = cfg.inactive || cfg.offline ? T.offline : T.online;
    document.querySelector('.foot').textContent = T.footer;
  }
  document.title = 'Chat';
  applyLang();
  if (cfg.inactive || cfg.offline) document.querySelector('.status').classList.add('off');

  // Welcome text: owner's message for this language > owner's main (Azerbaijani) message > built-in greeting.
  function welcomeText() {
    var wm = cfg.welcomeMessages || {};
    if (wm[lang]) return wm[lang];
    if (lang === 'az' && cfg.welcomeMessage) return cfg.welcomeMessage;
    return T.welcome;
  }

  document.getElementById('botName').textContent = cfg.botName;
  if (/^#[0-9a-f]{6}$/i.test(cfg.primaryColor)) document.documentElement.style.setProperty('--c', cfg.primaryColor);
  document.getElementById('closeBtn').addEventListener('click', function () { toParent({ type: 'cb:close' }); });
  // Non-sensitive look & feel for the loader button.
  toParent({ type: 'cb:config', primaryColor: cfg.primaryColor, position: cfg.position });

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
  // Commands from the embedding page (window.SecureChatbot API): only from our parent, exact origin.
  var pending = [];
  var pageUrl = '';
  window.addEventListener('message', function (ev) {
    if (ev.source !== parent || !cfg.po || ev.origin !== cfg.po) return;
    var d = ev.data;
    if (!d || typeof d !== 'object') return;
    if (d.type === 'cb:lang' && I18N[d.lang]) { lang = d.lang; applyLang(); }
    if (d.type === 'cb:page' && typeof d.url === 'string' && d.url.indexOf(cfg.po + '/') === 0) pageUrl = d.url.slice(0, 500);
    if (d.type === 'cb:ask' && typeof d.text === 'string' && !cfg.inactive) {
      var text = d.text.trim().slice(0, 2000);
      if (!text) return;
      if (busy) pending.push(text); else send(text);
    }
  });

  if (cfg.inactive) {
    add('err', T.inactive);
    $input.disabled = true; $send.disabled = true;
    toParent({ type: 'cb:ready' });
    return;
  }
  add('bot', welcomeText());
  if (cfg.offline) add('note', cfg.offlineMessage || T.offlineNote);
  if (resumed) {
    api('POST', '/api/widget/history', {}).then(function (r) {
      if (!r.ok) { resetToken(); return; }
      (r.data.messages || []).forEach(function (m) { add(m.role === 'user' ? 'user' : 'bot', m.content); });
    }).catch(function () {});
  }

  function send(text) {
    if (busy) return;
    busy = true; $send.disabled = true;
    add('user', text);
    toParent({ type: 'cb:message', role: 'user' });
    var t = typing();
    api('POST', '/api/widget/chat', { message: text, lang: lang, pageUrl: pageUrl || undefined }).then(function (r) {
      t.remove();
      if (r.ok) {
        add('bot', r.data.reply);
        toParent({ type: 'cb:message', role: 'bot' });
        if (r.data.ticketId) toParent({ type: 'cb:ticket', id: r.data.ticketId });
        return;
      }
      var code = r.data && r.data.code;
      if (code === 'token') { resetToken(); add('err', T.token); return; }
      if (code === 'rate' || r.status === 429 && !code) { add('err', T.rate); return; }
      if (code === 'forbidden') { add('err', T.forbidden); return; }
      if (code === 'inactive') { add('err', T.inactive); $input.disabled = true; return; }
      // quota / conversation_limit / upstream / empty are already localised by the server
      if (code === 'quota' || code === 'conversation_limit' || code === 'upstream' || code === 'empty') { add('err', r.data.error); return; }
      add('err', T.error);
    }).catch(function () {
      t.remove(); add('err', T.network);
    }).then(function () {
      busy = false; $send.disabled = false;
      if (document.hasFocus()) $input.focus(); // no focus stealing when the page sent the question
      if (pending.length) send(pending.shift());
    });
  }

  function submit() {
    var text = $input.value.trim();
    if (!text) return;
    $input.value = ''; $input.style.height = '';
    send(text.slice(0, 2000));
  }
  $send.addEventListener('click', submit);
  $input.addEventListener('keydown', function (e) {
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); submit(); }
  });
  $input.addEventListener('input', function () {
    $input.style.height = 'auto';
    $input.style.height = Math.min($input.scrollHeight, 120) + 'px';
  });
  toParent({ type: 'cb:ready' });
})();
