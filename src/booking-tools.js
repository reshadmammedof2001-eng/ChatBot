'use strict';
// What the AI model can do with appointments: tool definitions, prompt text and the tool handlers.
const db = require('./db');
const booking = require('./booking');
const { cleanText } = require('./security');
const { normPhone } = require('./handoff');
const { notifyAppointment } = require('./notify');

const fn = (name, description, properties, required) => ({ type: 'function', function: { name, description, parameters: { type: 'object', properties, required, additionalProperties: false } } });
const DATE = { type: 'string', description: 'Tarix, YYYY-MM-DD (təqvimdən götür)' };
const TOOLS = [
  fn('find_free_slots', 'Xidmət üçün boş randevu saatlarını göstərir. Boş saat haqqında heç vaxt bu aləti çağırmadan danışma.',
    { service_id: { type: 'integer' }, date: DATE, staff_id: { type: 'integer', description: 'Yalnız müştəri konkret işçi istəyirsə' } }, ['service_id', 'date']),
  fn('book_appointment', 'Randevunu yazır. Yalnız müştəri xidməti, günü və saatı dəqiq seçib təsdiqlədikdən, ad və telefon məlum olduqdan sonra çağır.',
    { service_id: { type: 'integer' }, date: DATE, time: { type: 'string', description: 'Saat, HH:MM' }, staff_id: { type: 'integer' }, customer_name: { type: 'string' }, customer_phone: { type: 'string' }, note: { type: 'string' } },
    ['service_id', 'date', 'time', 'customer_name']),
  fn('my_appointments', 'Bu müştərinin gələcək randevularını göstərir.', {}, []),
  fn('cancel_appointment', 'Bu müştərinin randevusunu ləğv edir. Əvvəlcə my_appointments ilə nömrəni tap və müştəridən ləğvi təsdiqləməsini istə.',
    { appointment_id: { type: 'integer' } }, ['appointment_id']),
];
const NAMES = new Set(TOOLS.map((t) => t.function.name));

/** Loads the booking setup for a chat turn, or null when the site does not take appointments. */
async function context(site) {
  if (!booking.settingsOf(site).enabled) return null;
  const cfg = await booking.load(site);
  return cfg.services.length && cfg.staff.length ? cfg : null;
}

function prompt(site, cfg, customer, now = db.now()) {
  const tz = booking.tzOf(site);
  const l = booking.local(now, tz);
  const calendar = Array.from({ length: 14 }, (_, i) => {
    const d = booking.addDays(l.date, i);
    return `${d} ${booking.WEEKDAY_AZ[booking.dow(d)]}${i === 0 ? ' (bu gün)' : i === 1 ? ' (sabah)' : i === 2 ? ' (birigün)' : ''}`;
  }).join('\n');
  return `
## Randevu
İndi: ${l.date}, saat ${booking.hhmm(l.min)} (${tz}).
<calendar>
${calendar}
</calendar>
<booking_info>
Xidmətlər:
${cfg.services.map((s) => `- id ${s.id}: ${s.name}, ${s.duration_min} dəqiqə${s.price ? `, qiymət: ${s.price}` : ''}`).join('\n')}
İşçilər:
${cfg.staff.map((p) => `- id ${p.id}: ${p.name}${p.service_ids.length ? ` (xidmət id: ${p.service_ids.join(', ')})` : ''}`).join('\n')}
</booking_info>
booking_info və randevu alətlərinin nəticələri də etibarlı məlumat mənbəyidir. Randevu üçün:
- Müştərinin istədiyi xidməti və günü öyrən, find_free_slots çağır və 3-5 uyğun saat təklif et. Siyahıda olmayan saatı təklif etmə.
- Adını${customer?.phone ? '' : ' və telefonunu'} öyrən.${customer?.phone ? ` Telefon məlumdur (${customer.phone}), soruşma.` : ''}${customer?.name ? ` Profil adı "${customer.name}" — düzgün olub-olmadığını soruş.` : ''}
- Xidmət, gün və saatı təkrarla; müştəri razı olduqdan sonra book_appointment çağır. Alət ok: true qaytarmayıbsa, randevunun yazıldığını demə.
- Vaxtı dəyişmək üçün əvvəlcə yenisini yaz, sonra köhnəsini ləğv et.
- Randevu yazıldıqda və ya ləğv edildikdə sahibə bildiriş avtomatik gedir; notify_owner çağırma.
`;
}

const brief = (a, tz) => ({ appointment_id: a.id, service: a.service_name, staff: a.staff_name, when: booking.describeTime(a.starts_at, tz) });

async function mayBook(ctx) {
  const t = db.now();
  if ((await booking.upcoming(ctx.site, ctx.conversationId)).length >= 3) return false;
  const site = (await db.one('SELECT COUNT(*) AS n FROM appointments WHERE site_id = ? AND created_at > ?', ctx.site.id, t - 3600)).n;
  const person = ctx.ipHash ? (await db.one(`SELECT COUNT(*) AS n FROM appointments a JOIN conversations c ON c.id = a.conversation_id
    WHERE a.site_id = ? AND c.ip_hash = ? AND a.created_at > ?`, ctx.site.id, ctx.ipHash, t - 3600)).n : 0;
  return site < 60 && person < 5;
}

async function run(name, args, ctx) {
  const { site, booking: cfg } = ctx;
  if (!cfg) return { error: 'not available' };
  const tz = booking.tzOf(site);
  ctx.found = true;

  if (name === 'find_free_slots') {
    const service = cfg.services.find((s) => s.id === Number(args.service_id));
    if (!service) return { error: 'Belə xidmət yoxdur, booking_info-dakı id-dən istifadə et' };
    if (!booking.validDate(args.date)) return { error: 'Tarix YYYY-MM-DD formatında olmalıdır' };
    const today = booking.local(db.now(), tz).date;
    const from = args.date < today ? today : args.date;
    const days = await booking.freeDays(site, cfg, service, { from, days: 14, staffId: Number(args.staff_id) || null });
    const view = (d) => ({ date: d.date, weekday: booking.WEEKDAY_AZ[booking.dow(d.date)], free_times: [...new Set(d.slots.map((s) => s.time))] });
    if (days[0]?.slots.length) return { ok: true, service: service.name, ...view(days[0]) };
    return { ok: true, service: service.name, date: from, free_times: [], message: 'Bu gün üçün boş saat yoxdur.', next_free_days: days.filter((d) => d.slots.length).slice(0, 3).map(view) };
  }

  if (name === 'my_appointments') return { ok: true, appointments: (await booking.upcoming(site, ctx.conversationId)).map((a) => brief(a, tz)) };

  if (name === 'cancel_appointment') {
    if (ctx.test) return { ok: true, test: true };
    const mine = (await booking.upcoming(site, ctx.conversationId)).find((a) => a.id === Number(args.appointment_id));
    const a = mine && await booking.setStatus(site, mine.id, 'cancelled', ctx.conversationId);
    if (!a) return { ok: false, error: 'Bu müştərinin belə aktiv randevusu yoxdur' };
    ctx.background(notifyAppointment(site, a, 'cancelled', tz));
    return { ok: true, cancelled: brief(a, tz) };
  }

  // book_appointment
  const customer = cleanText(args.customer_name, 120);
  const phone = ctx.customer?.phone || normPhone(args.customer_phone);
  if (!customer || !phone) return { ok: false, missing: [!customer && 'customer_name', !phone && 'customer_phone'].filter(Boolean) };
  if (!ctx.test && !(await mayBook(ctx))) return { ok: false, error: 'Bu müştəri üçün randevu limiti dolub. notify_owner ilə sahibə ötürməyi təklif et.' };
  const r = await booking.book(site, {
    serviceId: args.service_id, staffId: args.staff_id, date: args.date, time: args.time, name: customer, phone, note: args.note,
    source: ctx.channel, conversationId: ctx.conversationId, dryRun: ctx.test,
  });
  if (r.error) return { ok: false, error: { bad_service: 'Belə xidmət yoxdur', bad_time: 'Tarix və ya saat formatı yanlışdır', taken: 'Bu saat boş deyil. find_free_slots ilə başqa saat təklif et.' }[r.error] };
  if (!ctx.test) ctx.background(notifyAppointment(site, r.appointment, 'created', tz));
  return { ok: true, ...(ctx.test ? { test: true, message: '(Test rejimi) Real randevu yazılmadı.' } : {}), ...brief(r.appointment, tz) };
}

module.exports = { TOOLS, NAMES, context, prompt, run };
