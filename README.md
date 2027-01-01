# 🤖 Secure Chatbot — saytlara 1 sətirlə qoşulan, OpenAI ilə işləyən təhlükəsiz chatbot

Bu layihə hazır, real işləyən **chatbot platformasıdır**:

- **İstənilən sayta 1 sətir kodla** qoşulur (WordPress, Wix, Tilda, Shopify, adi HTML — fərq etmir).
- **OpenAI API** ilə işləyir (default `gpt-4o-mini`, istənilən modelə dəyişmək olar).
- Saytınız haqqında verdiyiniz məlumatlara (**bilik bazası**) əsasən müştərilərə cavab verir: xidmətlər, qiymətlər, iş saatları, FAQ.
- Müştərinin **problemi, şikayəti, sifarişi və ya geri zəng istəyi** olduqda əvvəlcə həll yolu axtarır, olmadıqda ad/əlaqə məlumatını toplayıb **sizə dərhal bildiriş göndərir** — Telegram, e-poçt və/və ya webhook ilə — və admin paneldə **bilet** açır.
- **Yalnız sizin verdiyiniz məlumatlarla** cavab verir: saytdan kənar mövzularda (ümumi bilik, kod, tərcümə, esse və s.) kömək etmir. Bilik bazasında cavab yoxdursa uydurmur, sualı sizə ötürməyi təklif edir.
- **Çoxdilli:** 🇦🇿 Azərbaycan, 🇹🇷 Türk, 🇬🇧 İngilis, 🇩🇪 Alman, 🇫🇷 Fransız, 🇪🇸 İspan, 🇷🇺 Rus. Bot müştərinin yazdığı dili avtomatik tanıyır və o dildə cavab verir (bilik bazanız bir dildə olsa belə). Chat interfeysi ziyarətçinin brauzer dilində açılır; hər dil üçün ayrıca salamlama mesajı yazmaq olar. İstəsəniz admin paneldə botu tək bir dilə bağlaya bilərsiniz.
- **Bir serverdən bir neçə sayt** idarə olunur (multi-tenant), hər birinin öz açarı, bilik bazası və ayarları var.
- Öz interfeysini qurmaq istəyənlər üçün **REST API** var.

---

## 🚀 Quraşdırma (5 dəqiqə)

Tələblər: **Node.js 22.13+** (və ya Docker), OpenAI API açarı.

```bash
git clone <bu-repo> chatbot && cd chatbot
npm install
cp .env.example .env
```

`.env` faylını doldurun — minimum:

```ini
PUBLIC_URL=https://bot.sizin-domen.az          # serverin ictimai ünvanı (productionda HTTPS!)
SESSION_SECRET=...                              # aşağıdakı əmrlə yaradın
OPENAI_API_KEY=sk-...
```

```bash
# güclü sirr yaratmaq:
node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"

# admin hesabı yaratmaq (şifrəni gizli soruşacaq):
npm run create-admin -- siz@example.com

# işə salmaq:
npm start
```

Brauzerdə `PUBLIC_URL/admin/` ünvanını açıb daxil olun.

### ▲ Vercel + Neon Postgres ilə (tövsiyə olunan)

Vercel-də disk müvəqqəti olduğu üçün məlumatlar **Neon Postgres**-də saxlanılır (`DATABASE_URL`/`POSTGRES_URL` təyin olunanda kod avtomatik Postgres-ə keçir; lokalda SQLite işləyir).

1. Vercel layihəsini yaradın, **Storage → Create Database → Neon** seçib layihəyə qoşun (`DATABASE_URL` avtomatik əlavə olunur).
2. Environment Variables (Sensitive): `OPENAI_API_KEY`, `SESSION_SECRET` (≥32 simvol), `SETUP_TOKEN` (≥20 simvol), `CRON_SECRET`; plain: `NODE_ENV=production`. İstəyə görə `PUBLIC_URL` (xüsusi domen üçün), `GLOBAL_DAILY_TOKEN_LIMIT`.
3. Deploy edin. `https://<domen>/admin/` açılanda **"İlk quraşdırma"** forması çıxır: `SETUP_TOKEN` + e-poçt + şifrə ilə ilk admini yaradın. Admin yarandıqdan sonra bu forma həmişəlik bağlanır.
4. Rate-limit və giriş kilidləri DB-də saxlanılır (bütün serverless instansiyalarda işləyir); köhnə məlumatlar hər gün Vercel Cron (`/api/cron/purge`) ilə silinir.

### Docker ilə

```bash
docker build -t secure-chatbot .
docker run -d --name chatbot -p 3000:3000 --env-file .env -v chatbot-data:/app/data secure-chatbot
docker exec -it chatbot node scripts/create-admin.js siz@example.com
```

> Productionda serveri **HTTPS** arxasında (nginx, Caddy, Cloudflare) işlədin və `TRUST_PROXY=1` qoyun.

---

## 🧩 Saytınıza qoşmaq

1. Admin panel → **Yeni sayt** → ad və **icazəli domenləri** yazın (məs. `https://example.com, https://www.example.com`).
2. **📚 Bilik bazası** bölməsinə biznesiniz haqqında məlumat yazın:
   - *Biznes təsviri*: nə edirsiniz, kimə, harada, iş saatları, əlaqə.
   - *Bilik bazası*: xidmətlər, qiymətlər, FAQ, çatdırılma/qaytarma qaydaları, tez-tez rast gəlinən problemlər və həlləri. Paragrafları boş sətirlə ayırın. `.txt`/`.md` faylı da yükləyə bilərsiniz.
3. **🔌 Quraşdırma** bölməsindəki kodu saytın bütün səhifələrində `</body>`-dən əvvəl yerləşdirin:

```html
<script src="https://bot.sizin-domen.az/widget.js" data-site-key="pk_XXXXXXXX" async></script>
```

Hazırdır. Sağ aşağı küncdə chat düyməsi görünəcək.
JavaScript ilə idarə: `SecureChatbot.open()` / `SecureChatbot.close()`.

### 🔔 Bildirişlər

| Kanal | Server tərəfdə (`.env`) | Admin paneldə (hər sayt üçün) |
|---|---|---|
| Telegram | `TELEGRAM_BOT_TOKEN` ([@BotFather](https://t.me/BotFather)-dan) | Chat ID (botunuza yazın, sonra `https://api.telegram.org/bot<TOKEN>/getUpdates`-dən götürün) |
| E-poçt | `SMTP_HOST`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM` | Qəbul edən e-poçt |
| Webhook | — | HTTPS URL + sirr (CRM, Slack, Zapier, n8n üçün) |

"Test bildirişi göndər" düyməsi ilə yoxlayın. Webhook imzasının yoxlanması: `examples/webhook-receiver.js`.

### 📅 Randevular

Admin panel → **📅 Randevular**: xidmətlər (müddət, qiymət), işçilər (iş günləri, saatlar, fasilə) və bağlı günlər. "Bot randevu yazsın" seçiləndən sonra bot boş saatları göstərir, randevunu yazır, müştərinin öz randevusunu ləğv edir, sahibə isə bildiriş gedir. Eyni işçiyə eyni vaxta iki randevu yazmaq DB səviyyəsində mümkün deyil. Widget-də, API-də və WhatsApp-da eyni işləyir.

### 🟢 WhatsApp (Meta Cloud API)

1. [developers.facebook.com](https://developers.facebook.com)-da tətbiq yaradıb WhatsApp əlavə edin.
2. Serverdə `WHATSAPP_APP_SECRET` (App settings → Basic) və `WHATSAPP_VERIFY_TOKEN` (özünüz uydurduğunuz uzun söz) yazın, yenidən deploy edin.
3. Meta-da webhook: `https://<domen>/api/whatsapp/webhook`, həmin verify token, `messages` sahəsi.
4. Admin panel → **🟢 WhatsApp**: Phone number ID, WhatsApp Business Account ID və daimi token (`whatsapp_business_messaging`, `whatsapp_business_management`).
5. İstəyə bağlı xatırlatma: 3 dəyişənli (ad, xidmət, vaxt) "Utility" şablonu təsdiqlədin və adını paneldə yazın. Vercel-də hər gün 14:00 UTC-də (`/api/cron/reminders`, `CRON_SECRET` lazımdır), öz serverinizdə hər saat yoxlanılır; sabahkı randevular üçün bir dəfə, yalnız 10:00–21:00 arası göndərilir.

Operator **💬 Söhbətlər** bölməsindən müştəriyə WhatsApp-da yaza bilər; bundan sonra bot həmin söhbətdə 12 saat susur. Adi mesaj müştərinin son mesajından sonra 24 saat ərzində mümkündür (Meta qaydası). Səsli mesaj və şəkillər oxunmur, bot mətn yazmağı xahiş edir. Mesajlar üçün [Meta tarifləri](https://developers.facebook.com/documentation/business-messaging/whatsapp/pricing) keçərlidir.

---

## 🔌 REST API (server-dən serverə)

Öz chat interfeysiniz, mobil tətbiq backend-iniz və ya WhatsApp/Telegram botunuz üçün.
**Gizli açar (`sk_...`) yalnız serverinizdə saxlanılmalıdır** — brauzerdən gələn sorğular avtomatik rədd edilir.

```bash
curl -X POST https://bot.sizin-domen.az/api/v1/chat \
  -H "Authorization: Bearer sk_..." \
  -H "Content-Type: application/json" \
  -d '{"message":"Salam, qiymətləriniz nədir?","conversation_id":"musteri-12345"}'
```

Cavab:

```json
{ "reply": "…", "conversation_id": "musteri-12345", "language": "az", "ticket_id": 17 }
```

- `language` (istəyə bağlı: `az`, `tr`, `en`, `de`, `fr`, `es`, `ru`) — dil ipucu; adətən lazım deyil, bot dili mesajdan özü tanıyır.
- `conversation_id` (istəyə bağlı, `^[A-Za-z0-9_-]{8,64}$`) — eyni ID ilə göndərsəniz bot söhbəti xatırlayır.
- `GET /api/v1/conversations/{id}/messages` — söhbət tarixçəsi.
- Limit: açar başına 60 sorğu/dəqiqə.

---

## 🛡️ Təhlükəsizlik

| Təhlükə | Qoruma |
|---|---|
| Widget-in başqa saytda istifadəsi | Chat UI ayrıca iframe-də işləyir; brauzer `CSP frame-ancestors` ilə yalnız icazəli domenlərdə göstərir; Referer və `Sec-Fetch-Dest` yoxlanılır |
| Host saytdan / bot cavabından XSS | Model cavabı yalnız DOM node-ları ilə (heç vaxt `innerHTML`) göstərilir, linklər yalnız `http(s)`; sərt CSP (`script-src 'self'`, inline skript yoxdur); sandboxed iframe; closed Shadow DOM |
| API açarının oğurlanması | OpenAI açarı yalnız serverdə; sayt gizli açarları DB-də **SHA-256 hash** kimi saxlanılır, yalnız bir dəfə göstərilir, istənilən vaxt yenilənə bilər |
| WhatsApp webhook saxtalaşdırması | Meta imzası (HMAC-SHA256) yoxlanılır; təkrar çatdırılan mesaj bir dəfə emal olunur; giriş tokeni AES-256-GCM ilə şifrələnir və paneldə göstərilmir |
| Token saxtalaşdırma | Widget tokenləri HMAC-SHA256 imzalı, 12 saat müddətli, sayt + söhbət + domenə bağlıdır |
| Prompt injection / sistem promptunun sızması | Sərt sistem qaydaları, bilik bazası və istifadəçi mətni "məlumat" kimi ayrılır, **canary** token ilə çıxış filtri, sirr/kart nömrəsi redaksiyası |
| Başqa müştərilərin məlumatı | Bot alətləri yalnız cari saytın bilik bazasını oxuyur; söhbətlər sayt ID-si ilə izolyasiya olunub; admin yalnız öz saytlarını görür |
| Zərərli məzmun | OpenAI Moderation API (söndürülə bilər) |
| Xərc / DoS hücumu | IP, söhbət və token yaradılması üzrə rate limit; mesaj (2000) və söhbət uzunluğu limiti; hər sayt üçün **gündəlik token limiti** (sorğudan əvvəl atomik rezerv olunur) + bütün platforma üçün `GLOBAL_DAILY_TOKEN_LIMIT`; bilet spam limiti (söhbət, IP və sayt üzrə) |
| Admin panelə brute-force | scrypt şifrə hash-i, IP+e-poçt üzrə artan bloklama (yad şəxs sizi kənardan bloklaya bilməz), eyni cavab vaxtı (user enumeration yoxdur) |
| Bildirişlər vasitəsilə fişinq | Ziyarətçi mətnindəki linklər silinir, bildiriş "yoxlanmamış" kimi işarələnir |
| CSRF / sessiya oğurluğu | `HttpOnly` + `Secure` + `SameSite=Strict` `__Host-` cookie, CSRF token, Origin yoxlaması, sessiya DB-də hash kimi, server tərəfdə logout |
| SSRF (webhook) | Yalnız `https://`; daxili/özəl IP-lər (IPv4, IPv6, IPv4-mapped, NAT64, 6to4 daxil) bloklanır; yoxlama **qoşulma anında** aparılır (DNS rebinding-ə qarşı); redirect qadağandır |
| Clickjacking / digər | Helmet: HSTS, `X-Content-Type-Options`, `frame-ancestors 'none'` (admin), `Permissions-Policy` |
| Fərdi məlumatlar | IP ünvanlar yalnız HMAC hash kimi; söhbətlər `RETENTION_DAYS` gündən sonra avtomatik silinir; audit log |

**Məlum məhdudiyyət (bütün ictimai widget-lər üçün keçərlidir):** brauzerdə işləyən chat-i bot (skript) ilə avtomatlaşdırmaq tam qarşısıalınmaz deyil — Referer başlığı brauzerdən kənarda saxtalaşdırıla bilər. Buna görə xərc limitlər, rate-limit və token kvotaları ilə məhdudlaşdırılır. Sistem promptunda (biznes təsviri) gizli məlumat saxlamayın — onu ictimai məlumat kimi qəbul edin.

**Tövsiyələr:** HTTPS məcburidir; `.env` faylını heç vaxt git-ə əlavə etməyin; OpenAI hesabınızda aylıq xərc limiti qoyun; DB faylının (`data/`) ehtiyat nüsxəsini alın.

---

## 🧪 Testlər

```bash
npm test
```

Testlər saxta OpenAI və Meta serverləri ilə işləyir (real açar lazım deyil) və bunları yoxlayır: admin auth, CSRF, tenant izolyasiyası, embed domen yoxlaması, token saxtalaşdırma, bilik bazası axtarışı, bilet yaradılması, sistem promptu sızması, moderasiya, SSRF, açar yenilənməsi, kvota, brute-force bloklama, randevular (ikiqat yazılma daxil), WhatsApp webhook imzası və mesajları.

## 📁 Struktur

```
src/
  server.js        giriş nöqtəsi
  app.js           Express + təhlükəsizlik başlıqları
  bot.js           OpenAI məntiqi: sistem promptu, alətlər (bilik bazası axtarışı, sahibə bildiriş), filtrlər
  knowledge.js     BM25 bilik bazası axtarışı
  notify.js        Telegram / e-poçt / webhook
  booking.js       randevular: boş saatlar, yazma, ləğv
  booking-tools.js botun randevu alətləri
  whatsapp.js      WhatsApp: qoşulma, mesajlar, operator, xatırlatma
  security.js      hash, token, origin, SSRF qoruması
  routes/          widget.js · api.js · admin.js
public/
  widget.js        saytlara qoşulan yükləyici
  embed/           iframe daxilindəki chat UI
  admin/           admin panel
```
