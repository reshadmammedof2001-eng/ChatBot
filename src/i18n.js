'use strict';
// Server-side translations + lightweight language detection.
// Supported: az, tr, en, de, fr, es, ru

const LANGS = ['az', 'tr', 'en', 'de', 'fr', 'es', 'ru'];
const LANG_NAMES = {
  az: 'Azerbaijani', tr: 'Turkish', en: 'English', de: 'German', fr: 'French', es: 'Spanish', ru: 'Russian',
};
const FALLBACK = 'en';

const M = {
  empty: {
    az: 'Mesaj boşdur.', tr: 'Mesaj boş.', en: 'The message is empty.', de: 'Die Nachricht ist leer.',
    fr: 'Le message est vide.', es: 'El mensaje está vacío.', ru: 'Сообщение пустое.',
  },
  not_found: {
    az: 'Söhbət tapılmadı.', tr: 'Sohbet bulunamadı.', en: 'Conversation not found.', de: 'Unterhaltung nicht gefunden.',
    fr: 'Conversation introuvable.', es: 'Conversación no encontrada.', ru: 'Диалог не найден.',
  },
  conversation_limit: {
    az: 'Söhbət çox uzundur. Səhifəni yeniləyib yeni söhbət başladın.',
    tr: 'Sohbet çok uzun. Sayfayı yenileyip yeni bir sohbet başlatın.',
    en: 'This conversation is too long. Please reload the page to start a new one.',
    de: 'Diese Unterhaltung ist zu lang. Bitte laden Sie die Seite neu, um eine neue zu beginnen.',
    fr: 'Cette conversation est trop longue. Veuillez recharger la page pour en commencer une nouvelle.',
    es: 'Esta conversación es demasiado larga. Recarga la página para empezar una nueva.',
    ru: 'Диалог слишком длинный. Обновите страницу, чтобы начать новый.',
  },
  quota: {
    az: 'Gündəlik limit dolub. Zəhmət olmasa sonra yenidən cəhd edin.',
    tr: 'Günlük limit doldu. Lütfen daha sonra tekrar deneyin.',
    en: 'The daily limit has been reached. Please try again later.',
    de: 'Das Tageslimit ist erreicht. Bitte versuchen Sie es später erneut.',
    fr: 'La limite quotidienne est atteinte. Veuillez réessayer plus tard.',
    es: 'Se ha alcanzado el límite diario. Inténtalo de nuevo más tarde.',
    ru: 'Дневной лимит исчерпан. Пожалуйста, попробуйте позже.',
  },
  upstream: {
    az: 'Hazırda cavab verə bilmirəm. Bir azdan yenidən cəhd edin.',
    tr: 'Şu anda yanıt veremiyorum. Lütfen biraz sonra tekrar deneyin.',
    en: "I can't respond right now. Please try again in a moment.",
    de: 'Ich kann gerade nicht antworten. Bitte versuchen Sie es gleich noch einmal.',
    fr: 'Je ne peux pas répondre pour le moment. Veuillez réessayer dans un instant.',
    es: 'No puedo responder en este momento. Inténtalo de nuevo en un momento.',
    ru: 'Сейчас я не могу ответить. Попробуйте ещё раз чуть позже.',
  },
  flagged_input: {
    az: 'Bağışlayın, bu mesaja cavab verə bilmərəm. Başqa sualınız varsa, məmnuniyyətlə kömək edərəm.',
    tr: 'Üzgünüm, bu mesaja yanıt veremem. Başka bir sorunuz varsa memnuniyetle yardımcı olurum.',
    en: "Sorry, I can't respond to that message. If you have another question, I'm happy to help.",
    de: 'Entschuldigung, auf diese Nachricht kann ich nicht antworten. Bei anderen Fragen helfe ich gern.',
    fr: 'Désolé, je ne peux pas répondre à ce message. Si vous avez une autre question, je serai ravi de vous aider.',
    es: 'Lo siento, no puedo responder a ese mensaje. Si tienes otra pregunta, con gusto te ayudo.',
    ru: 'Извините, я не могу ответить на это сообщение. Если у вас есть другой вопрос, с радостью помогу.',
  },
  cannot_answer: {
    az: 'Bağışlayın, bu sorğuya cavab verə bilmərəm. Saytımızın xidmətləri ilə bağlı başqa sualınız varmı?',
    tr: 'Üzgünüm, bu isteğe yanıt veremem. Hizmetlerimizle ilgili başka bir sorunuz var mı?',
    en: "Sorry, I can't answer that. Do you have another question about our services?",
    de: 'Entschuldigung, darauf kann ich nicht antworten. Haben Sie eine andere Frage zu unseren Leistungen?',
    fr: 'Désolé, je ne peux pas répondre à cela. Avez-vous une autre question sur nos services ?',
    es: 'Lo siento, no puedo responder a eso. ¿Tienes otra pregunta sobre nuestros servicios?',
    ru: 'Извините, я не могу ответить на этот запрос. Есть ли у вас другой вопрос о наших услугах?',
  },
  empty_reply: {
    az: 'Bağışlayın, cavab hazırlaya bilmədim. Sualınızı başqa cür yaza bilərsiniz?',
    tr: 'Üzgünüm, bir yanıt hazırlayamadım. Sorunuzu farklı şekilde yazabilir misiniz?',
    en: "Sorry, I couldn't prepare an answer. Could you rephrase your question?",
    de: 'Entschuldigung, ich konnte keine Antwort erstellen. Könnten Sie Ihre Frage anders formulieren?',
    fr: "Désolé, je n'ai pas pu préparer de réponse. Pourriez-vous reformuler votre question ?",
    es: 'Lo siento, no pude preparar una respuesta. ¿Podrías reformular tu pregunta?',
    ru: 'Извините, не удалось подготовить ответ. Не могли бы вы переформулировать вопрос?',
  },
  handoff_ok: {
    az: 'Operatorumuz tezliklə sizinlə əlaqə saxlayacaq.', tr: 'Operatörümüz en kısa sürede sizinle iletişime geçecek.',
    en: 'Our operator will contact you shortly.', de: 'Unser Operator wird sich in Kürze bei Ihnen melden.',
    fr: 'Notre opérateur vous contactera très prochainement.', es: 'Nuestro operador se pondrá en contacto con usted en breve.',
    ru: 'Наш оператор скоро свяжется с вами.',
  },
  handoff_consent: {
    az: 'Adınızı, əlaqə məlumatınızı və bu yazışmanı operatorumuza ötürməyimə razısınızmı? Zəhmət olmasa "bəli" və ya "xeyr" yazın.',
    tr: 'Adınızı, iletişim bilgilerinizi ve bu yazışmayı operatörümüze iletmeme onay veriyor musunuz? Lütfen "evet" veya "hayır" yazın.',
    en: 'Do you agree that I pass your name, contact details and this conversation to our operator? Please reply "yes" or "no".',
    de: 'Sind Sie einverstanden, dass ich Ihren Namen, Ihre Kontaktdaten und diesen Chatverlauf an unseren Operator weiterleite? Bitte antworten Sie mit "Ja" oder "Nein".',
    fr: 'Acceptez-vous que je transmette votre nom, vos coordonnées et cette conversation à notre opérateur ? Répondez « oui » ou « non ».',
    es: '¿Acepta que pase su nombre, sus datos de contacto y esta conversación a nuestro operador? Responda «sí» o «no».',
    ru: 'Вы согласны, чтобы я передал ваше имя, контакты и эту переписку нашему оператору? Ответьте «да» или «нет».',
  },
  ticket_exists: {
    az: 'Bu söhbət üçün artıq bildiriş göndərilib. Sahib tezliklə əlaqə saxlayacaq.',
    tr: 'Bu sohbet için zaten bildirim gönderildi. Site sahibi yakında iletişime geçecek.',
    en: 'A notification has already been sent for this conversation. The owner will contact you soon.',
    de: 'Für diese Unterhaltung wurde bereits eine Benachrichtigung gesendet. Der Inhaber meldet sich bald.',
    fr: 'Une notification a déjà été envoyée pour cette conversation. Le propriétaire vous contactera bientôt.',
    es: 'Ya se ha enviado una notificación para esta conversación. El propietario te contactará pronto.',
    ru: 'Уведомление по этому диалогу уже отправлено. Владелец скоро свяжется с вами.',
  },
  wa_text_only: {
    az: 'Hazırda yalnız mətn mesajlarını oxuya bilirəm. Zəhmət olmasa sualınızı yazın.',
    tr: 'Şu anda yalnızca metin mesajlarını okuyabiliyorum. Lütfen sorunuzu yazın.',
    en: 'I can only read text messages right now. Please type your question.',
    de: 'Ich kann derzeit nur Textnachrichten lesen. Bitte schreiben Sie Ihre Frage.',
    fr: 'Je ne peux lire que les messages texte pour le moment. Veuillez écrire votre question.',
    es: 'Por ahora solo puedo leer mensajes de texto. Por favor, escribe tu pregunta.',
    ru: 'Сейчас я могу читать только текстовые сообщения. Пожалуйста, напишите ваш вопрос.',
  },
  // Example refusal text given to the model (it is told to say this in the user's language).
  off_topic: {
    az: 'Bağışlayın, mən yalnız {site} və onun xidmətləri ilə bağlı suallara cavab verə bilirəm. Sizə bu mövzuda necə kömək edə bilərəm?',
    tr: 'Üzgünüm, yalnızca {site} ve hizmetleriyle ilgili sorulara yanıt verebiliyorum. Bu konuda size nasıl yardımcı olabilirim?',
    en: 'Sorry, I can only answer questions about {site} and its services. How can I help you with that?',
    de: 'Entschuldigung, ich kann nur Fragen zu {site} und seinen Leistungen beantworten. Wie kann ich Ihnen dabei helfen?',
    fr: 'Désolé, je ne peux répondre qu’aux questions concernant {site} et ses services. Comment puis-je vous aider à ce sujet ?',
    es: 'Lo siento, solo puedo responder preguntas sobre {site} y sus servicios. ¿Cómo puedo ayudarte con eso?',
    ru: 'Извините, я могу отвечать только на вопросы о {site} и его услугах. Чем могу помочь по этой теме?',
  },
};

function t(key, lang, vars = {}) {
  const entry = M[key];
  if (!entry) return key;
  let s = entry[normalizeLang(lang) || FALLBACK] || entry[FALLBACK];
  for (const [k, v] of Object.entries(vars)) s = s.split(`{${k}}`).join(String(v));
  return s;
}

function normalizeLang(value) {
  if (typeof value !== 'string') return null;
  const code = value.trim().toLowerCase().slice(0, 2);
  return LANGS.includes(code) ? code : null;
}

// First supported language from an Accept-Language header.
function fromAcceptLanguage(header) {
  if (typeof header !== 'string') return null;
  const parts = header.split(',').slice(0, 10).map((p) => {
    const [tag, q] = p.trim().split(';q=');
    return { tag, q: q ? parseFloat(q) || 0 : 1 };
  }).sort((a, b) => b.q - a.q);
  for (const p of parts) {
    const l = normalizeLang(p.tag);
    if (l) return l;
  }
  return null;
}

// Heuristic detection from message text. Returns a code only on a reasonably clear signal, else null.
const WORDS = {
  az: ['salam', 'necə', 'nədir', 'üçün', 'və', 'qiymət', 'qiyməti', 'istəyirəm', 'deyil', 'xahiş', 'mən', 'siz', 'bu', 'nə', 'var', 'yoxdur', 'harada', 'neçə', 'sağ', 'olun', 'edirsiniz', 'edə', 'bilərəm', 'sifariş'],
  tr: ['merhaba', 'nasıl', 'nedir', 'için', 've', 'fiyat', 'fiyatı', 'istiyorum', 'değil', 'lütfen', 'ben', 'siz', 'bu', 'ne', 'var', 'mı', 'mi', 'yok', 'nerede', 'kaç', 'teşekkür', 'teşekkürler', 'ederim', 'sipariş', 'bir'],
  en: ['the', 'is', 'are', 'what', 'how', 'hello', 'hi', 'price', 'prices', 'please', 'you', 'can', 'do', 'my', 'your', 'i', 'want', 'where', 'when', 'thanks', 'thank', 'order', 'have', 'does', 'much'],
  de: ['und', 'ist', 'wie', 'was', 'ich', 'nicht', 'bitte', 'preis', 'hallo', 'sie', 'ein', 'eine', 'der', 'die', 'das', 'haben', 'danke', 'wo', 'wann', 'kostet', 'bestellen', 'guten', 'mein'],
  fr: ['le', 'la', 'les', 'est', 'bonjour', 'je', 'vous', 'prix', 'merci', 'quel', 'quelle', 'pour', 'et', 'un', 'une', 'combien', 'où', 'comment', 'avez', 'commande', 'mon', 'des', 'du'],
  es: ['el', 'la', 'los', 'las', 'es', 'hola', 'que', 'qué', 'por', 'precio', 'gracias', 'cómo', 'como', 'para', 'y', 'un', 'una', 'cuánto', 'cuesta', 'dónde', 'tienen', 'pedido', 'mi', 'quiero'],
  ru: [],
};
const WORDSETS = Object.fromEntries(Object.entries(WORDS).map(([k, v]) => [k, new Set(v)]));

function detectLanguage(text) {
  const s = String(text || '').toLowerCase().slice(0, 1000);
  if (!s.trim()) return null;
  const score = { az: 0, tr: 0, en: 0, de: 0, fr: 0, es: 0, ru: 0 };
  const cyr = (s.match(/[Ѐ-ӿ]/g) || []).length;
  if (cyr >= 3) return 'ru';
  if (/ə/.test(s)) score.az += 6;
  if (/[ıiğş]/.test(s) && /[ığş]/.test(s)) { score.tr += 1; score.az += 1; }
  if (/[ß]/.test(s)) score.de += 4;
  if (/[ä]/.test(s)) score.de += 3;
  if (/[ñ¿¡]/.test(s)) score.es += 4;
  if (/[áíóú]/.test(s)) score.es += 2;
  if (/[èêàùœ]/.test(s)) score.fr += 3;
  if (/[é]/.test(s)) { score.fr += 1; score.es += 0.5; }
  for (const w of s.match(/[\p{L}]+/gu) || []) {
    for (const l of LANGS) if (WORDSETS[l]?.has(w)) score[l] += 1;
  }
  const ranked = Object.entries(score).sort((a, b) => b[1] - a[1]);
  const [best, second] = ranked;
  if (best[1] < 1 || best[1] === second[1]) return null;
  return best[0];
}

/**
 * Decide the language for this turn.
 * Priority: fixed site language > language detected from the message > client hint (widget UI / API) > Accept-Language > fallback.
 */
function resolveLanguage({ siteLanguage, text, hint, acceptLanguage }) {
  return normalizeLang(siteLanguage) || detectLanguage(text) || normalizeLang(hint) || fromAcceptLanguage(acceptLanguage) || FALLBACK;
}

module.exports = { LANGS, LANG_NAMES, FALLBACK, t, normalizeLang, fromAcceptLanguage, detectLanguage, resolveLanguage, MESSAGES: M };
