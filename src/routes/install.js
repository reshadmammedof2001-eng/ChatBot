'use strict';
// Public, shareable installation guide for one site: /install/pk_...
// The site owner sends this link to whoever manages the website (developer, agency, the customer).
// It contains only public information: the public key (already visible in the site's HTML), the bot's name
// and the domains where the widget is allowed.
const express = require('express');
const { rateLimit, ipKeyGenerator, asyncRouter } = require('../ratelimit');
const { config } = require('../config');
const sites = require('../sites');
const { version } = require('../assets');

const router = asyncRouter(express.Router());

const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

const limiter = rateLimit({
  name: 'install', windowMs: 10 * 60_000, limit: 60, standardHeaders: 'draft-7', legacyHeaders: false,
  keyGenerator: (req) => ipKeyGenerator(req.ip), message: 'Too many requests',
});

function code(text, id) {
  return `<div class="codebox"><pre id="${id}">${esc(text)}</pre><button type="button" class="copy" data-copy="${id}">Kopyala</button></div>`;
}

function page(site) {
  const origin = config.publicOrigin;
  const snippet = `<script src="${origin}/widget.js" data-site-key="${site.public_key}" async></script>`;
  const domains = site.allowed_origins;
  const bot = site.settings.botName || 'Chatbot';
  const platforms = [
    ['html', 'HTML sayt', `<ol>
      <li>Saytın bütün səhifələrində (və ya ümumi şablonda / footer faylında) <code>&lt;/body&gt;</code> teqini tapın.</li>
      <li>Yuxarıdakı kodu düz onun <b>əvvəlinə</b> yapışdırın və faylı yadda saxlayın.</li></ol>`],
    ['wordpress', 'WordPress', `<ol>
      <li>Ən asan yol: <b>Plugins → Add New</b> → "WPCode" (Insert Headers and Footers) pluginini quraşdırıb aktiv edin.</li>
      <li><b>Code Snippets → Header &amp; Footer</b> → kodu <b>Footer</b> sahəsinə yapışdırın → <b>Save</b>.</li>
      <li>Alternativ: Appearance → Theme File Editor → <code>footer.php</code> → <code>&lt;/body&gt;</code>-dan əvvəl.</li></ol>`],
    ['wix', 'Wix', `<ol>
      <li>Wix paneli → <b>Settings</b> → <b>Custom Code</b> (Advanced bölməsində) → <b>+ Add Custom Code</b>.</li>
      <li>Kodu yapışdırın, "Add Code to Pages": <b>All pages</b>, "Place Code in": <b>Body - end</b> → <b>Apply</b>.</li>
      <li>Qeyd: Custom Code üçün Wix-də öz domeniniz qoşulmuş olmalıdır.</li></ol>`],
    ['shopify', 'Shopify', `<ol>
      <li><b>Online Store → Themes</b> → aktiv temada <b>⋯ → Edit code</b>.</li>
      <li><code>layout/theme.liquid</code> faylını açın, <code>&lt;/body&gt;</code>-u tapın və kodu ondan əvvəl yapışdırın → <b>Save</b>.</li></ol>`],
    ['tilda', 'Tilda', `<ol>
      <li><b>Site Settings → More → HTML code for the HEAD section</b> → <b>Edit code</b> → kodu yapışdırın → Save.</li>
      <li>Və ya səhifəyə <b>T123</b> (HTML) bloku əlavə edib kodu ora qoyun.</li>
      <li>Saytı yenidən <b>Publish</b> edin.</li></ol>`],
    ['webflow', 'Webflow', `<ol>
      <li><b>Site settings → Custom code → Footer code</b> → kodu yapışdırın → Save.</li>
      <li>Saytı yenidən <b>Publish</b> edin.</li></ol>`],
    ['gtm', 'Google Tag Manager', `<ol>
      <li>GTM → <b>Tags → New → Tag Configuration → Custom HTML</b>.</li>
      <li>Kodu yapışdırın. <b>Triggering → All Pages</b> → Save → <b>Submit / Publish</b>.</li></ol>`],
    ['react', 'React / Next.js / Vue', `<p>Kodu <code>index.html</code>-də <code>&lt;/body&gt;</code>-dan əvvəl qoymaq kifayətdir. Next.js-də:</p>
      ${code(`import Script from 'next/script';\n\n// app/layout.tsx (və ya pages/_app.tsx) içində:\n<Script src="${origin}/widget.js" data-site-key="${site.public_key}" strategy="afterInteractive" />`, 'c-next')}
      <p>Səhifələr arasında keçid (SPA) problem deyil — widget bir dəfə yüklənir və açıq qalır.</p>`],
  ];
  const tabs = platforms.map((p, i) => `<button type="button" class="tab${i ? '' : ' active'}" data-tab="${p[0]}">${esc(p[1])}</button>`).join('');
  const panes = platforms.map((p, i) => `<div class="pane${i ? '' : ' active'}" data-pane="${p[0]}">${p[2]}</div>`).join('');

  return `<!DOCTYPE html>
<html lang="az"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow"><title>${esc(site.name)} — chatbot quraşdırma təlimatı</title>
<link rel="stylesheet" href="/static/install/install.css?v=${version('install/install.css')}"></head>
<body><main>
<header><div class="logo">💬</div><div><h1>${esc(site.name)}</h1><p class="sub">Chatbot quraşdırma təlimatı · bot: <b>${esc(bot)}</b></p></div></header>

<section class="card">
  <h2>1. Saytın ünvanı icazəli olmalıdır</h2>
  ${domains.length
    ? `<p>Widget yalnız bu ünvanlarda açılır:</p><ul class="domains">${domains.map((d) => `<li><code>${esc(d)}</code></li>`).join('')}</ul>
       <p class="hint">Sizin saytınız siyahıda yoxdursa (və ya <code>www.</code> ilə / onsuz fərqlidirsə), bu təlimatı göndərən şəxsə saytın tam ünvanını yazın — o, admin paneldə əlavə edəcək.</p>`
    : `<p class="warn">⚠️ Hələ heç bir ünvan icazəli deyil. Bu təlimatı göndərən şəxsə saytınızın tam ünvanını (məs. <code>https://example.com</code>) yazın.</p>`}
</section>

<section class="card">
  <h2>2. Bu kodu saytınıza əlavə edin</h2>
  <p>Bir sətirlik kod — hamısı budur. Kodu saytın <b>bütün səhifələrində</b>, <code>&lt;/body&gt;</code> teqindən əvvəl yerləşdirin:</p>
  ${code(snippet, 'c-main')}
  <p class="hint">Bu kodda gizli məlumat yoxdur (açar ictimaidir). Söhbətlər ayrıca, təhlükəsiz pəncərədə işləyir — saytınızın məlumatlarına və cookie-lərinə toxunmur, saytı yavaşlatmır.</p>
</section>

<section class="card">
  <h2>3. Platformanızı seçin</h2>
  <div class="tabs">${tabs}</div>${panes}
</section>

<section class="card">
  <h2>4. Yoxlayın</h2>
  <ol><li>Saytınızı açın (lazım olsa səhifəni <b>Ctrl+F5</b> ilə yeniləyin) — sağ (və ya sol) aşağı küncdə dairəvi chat düyməsi görünməlidir.</li>
  <li>Düyməyə basın və bir sual yazın.</li>
  <li>"Bu domen üçün icazə yoxdur" yazılırsa — 1-ci addıma baxın.</li></ol>
</section>

<section class="card">
  <h2>Əlavə imkanlar (istəyə görə)</h2>
  <h3>Öz düymələrinizlə chat-i açmaq — proqramçı lazım deyil</h3>
  <p>Saytın istənilən düyməsinə və ya linkinə bu atributu əlavə edin:</p>
  ${code('<a href="#" data-chatbot-open>Bizə yazın</a>\n\n<!-- Düymə basılanda chat açılır və sual avtomatik göndərilir: -->\n<button data-chatbot-ask="Çatdırılma neçə günə olur?">Çatdırılma haqqında soruş</button>', 'c-buttons')}
  <h3>Kodun parametrləri</h3>
  <table><tr><th>Atribut</th><th>Nə edir</th></tr>
  <tr><td><code>data-lang="en"</code></td><td>Widget dili: az, tr, en, de, fr, es, ru (yazılmasa — ziyarətçinin brauzer dili)</td></tr>
  <tr><td><code>data-open="true"</code></td><td>Səhifə açılanda chat avtomatik açılır; <code>data-open-delay="10"</code> ilə 10 saniyə sonra</td></tr>
  <tr><td><code>data-button="false"</code></td><td>Dairəvi düyməni gizlədir (chat-i öz düymələrinizlə açırsınız)</td></tr>
  <tr><td><code>data-position="left"</code></td><td>Düymə solda (və ya <code>right</code>)</td></tr></table>
  ${code(`<script src="${origin}/widget.js" data-site-key="${site.public_key}" data-lang="ru" data-open="true" data-open-delay="10" async></script>`, 'c-opts')}
  <h3>JavaScript API (proqramçılar üçün)</h3>
  ${code(`SecureChatbot.open();                 // chat-i aç
SecureChatbot.close();                // bağla
SecureChatbot.toggle();               // aç / bağla
SecureChatbot.ask('Qiymətlər nədir?'); // aç və sualı göndər
SecureChatbot.setLanguage('en');      // dili dəyiş

// Hadisələr: ready, open, close, message, ticket
SecureChatbot.on('ticket', function (e) {
  // müştəri əlaqə məlumatı qoydu / müraciət yaradıldı — məs. Google Analytics-ə göndərin
  if (window.gtag) gtag('event', 'generate_lead', { method: 'chatbot' });
});

// Kod hələ yüklənməyibsə, əmrləri növbəyə qoymaq olar:
window.SecureChatbot = window.SecureChatbot || [];
SecureChatbot.push(['open']);`, 'c-api')}
  <p class="hint">Məxfilik: sayt yalnız "mesaj göndərildi / müraciət yaradıldı" hadisəsini görür — yazışmanın mətni sayta ötürülmür.</p>
</section>
<footer>Sualınız olsa, bu təlimatı sizə göndərən şəxslə əlaqə saxlayın.</footer>
</main><script src="/static/install/install.js?v=${version('install/install.js')}"></script></body></html>`;
}

router.get('/install/:pk', limiter, async (req, res) => {
  const site = /^pk_[A-Za-z0-9_-]{10,64}$/.test(req.params.pk) ? await sites.byPublicKey(req.params.pk) : null;
  if (!site) return res.status(404).type('text').send('Təlimat tapılmadı (link köhnədir və ya açar dəyişdirilib).');
  res.set({ 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex, nofollow' });
  res.type('html').send(page(site));
});

module.exports = router;
module.exports._page = page;
