'use strict';
// Admin panel: appointments and the WhatsApp connection. Mounted on the admin router (auth, origin and CSRF checks apply).
const db = require('../db');
const booking = require('../booking');
const whatsapp = require('../whatsapp');
const { normPhone } = require('../handoff');
const { cleanText } = require('../security');

const id = (v) => { const n = Number(v); return Number.isSafeInteger(n) && n > 0 ? n : 0; };

module.exports = function mount(router, { requireAdmin, role, siteParam, audit }) {
  // ---------- appointments ----------
  router.get('/sites/:id/booking', requireAdmin, async (req, res) => {
    const site = await siteParam(req, res); if (!site) return;
    res.json({ ...(await booking.load(site)), timezone: booking.tzOf(site) });
  });
  router.put('/sites/:id/booking', requireAdmin, role('editor'), async (req, res) => {
    const site = await siteParam(req, res); if (!site) return;
    const { errors } = await booking.saveConfig(site, req.body || {});
    if (errors.length) return res.status(400).json({ error: errors.join('; ') });
    await audit(req, 'booking_updated', String(site.id));
    res.json({ ok: true });
  });
  router.get('/sites/:id/free-slots', requireAdmin, async (req, res) => {
    const site = await siteParam(req, res); if (!site) return;
    const cfg = await booking.load(site);
    const service = cfg.services.find((s) => s.id === id(req.query.service));
    if (!service || !booking.validDate(req.query.date)) return res.status(400).json({ error: 'Xidmət və tarix seçin' });
    const [day] = await booking.freeDays(site, cfg, service, { from: req.query.date, staffId: id(req.query.staff) || null, ignoreNotice: true });
    res.json({ times: [...new Set((day?.slots || []).map((s) => s.time))] });
  });
  router.get('/sites/:id/appointments', requireAdmin, async (req, res) => {
    const site = await siteParam(req, res); if (!site) return;
    const tz = booking.tzOf(site);
    const from = booking.validDate(req.query.from) ? req.query.from : booking.local(db.now(), tz).date;
    const to = booking.validDate(req.query.to) ? req.query.to : booking.addDays(from, 30);
    const st = booking.STATUSES.includes(req.query.status) ? req.query.status : null;
    const rows = await db.all(`SELECT * FROM appointments WHERE site_id = ? AND status ${st ? '= ?' : "!= 'pending'"} AND starts_at >= ? AND starts_at < ? ORDER BY starts_at LIMIT 500`,
      site.id, ...(st ? [st] : []), booking.toTs(from, 0, tz), booking.toTs(booking.addDays(to, 1), 0, tz));
    res.json({ from, to, appointments: rows.map((a) => ({ ...a, when: booking.describeTime(a.starts_at, tz) })) });
  });
  router.post('/sites/:id/appointments', requireAdmin, role('editor'), async (req, res) => {
    const site = await siteParam(req, res); if (!site) return;
    const b = req.body || {};
    const phone = normPhone(b.phone);
    if (!cleanText(b.name, 120) || !phone) return res.status(400).json({ error: 'Müştərinin adını və telefonunu yazın' });
    const r = await booking.book(site, { serviceId: b.service_id, staffId: b.staff_id, date: b.date, time: b.time, name: b.name, phone, note: b.note, source: 'admin', ignoreNotice: true });
    if (r.error) return res.status(400).json({ error: r.error === 'taken' ? 'Bu saat boş deyil' : 'Xidmət, tarix və saatı seçin' });
    await audit(req, 'appointment_created', `${site.id}#${r.appointment.id}`);
    res.status(201).json({ appointment: r.appointment });
  });
  router.patch('/sites/:id/appointments/:aid', requireAdmin, role('editor'), async (req, res) => {
    const site = await siteParam(req, res); if (!site) return;
    const status = req.body?.status;
    if (!['cancelled', 'done', 'no_show'].includes(status)) return res.status(400).json({ error: 'status: cancelled|done|no_show' });
    const a = await booking.setStatus(site, id(req.params.aid), status);
    if (!a) return res.status(404).json({ error: 'Aktiv randevu tapılmadı' });
    await audit(req, 'appointment_' + status, `${site.id}#${a.id}`);
    // The customer must hear about a cancellation; tell the owner when WhatsApp could not deliver it.
    let customer = 'not_possible', error;
    if (status === 'cancelled' && a.starts_at > db.now()) {
      const conv = a.conversation_id ? await db.one("SELECT * FROM conversations WHERE id = ? AND site_id = ? AND channel = 'whatsapp'", a.conversation_id, site.id) : null;
      const acc = conv && await whatsapp.account(site.id);
      if (acc) {
        try {
          await whatsapp.sendText(acc, conv.origin, `${site.name}: ${booking.describeTime(a.starts_at, booking.tzOf(site))} vaxtına olan randevunuz (${a.service_name}) ləğv edildi. Başqa vaxt seçmək üçün bura yazın.`);
          customer = 'sent';
        } catch (e) { customer = 'error'; error = e.message; }
      }
    }
    res.json({ ok: true, customer, error });
  });

  // ---------- WhatsApp connection ----------
  const whatsappFail = (res, e) => { if (!(e instanceof whatsapp.WhatsAppError)) throw e; res.status(400).json({ error: e.message }); };
  router.get('/sites/:id/whatsapp', requireAdmin, async (req, res) => {
    const site = await siteParam(req, res); if (!site) return;
    res.json(await whatsapp.view(site));
  });
  router.put('/sites/:id/whatsapp', requireAdmin, role('owner'), async (req, res) => {
    const site = await siteParam(req, res); if (!site) return;
    try { await whatsapp.connect(site, req.body || {}); } catch (e) { return whatsappFail(res, e); }
    await audit(req, 'whatsapp_connected', String(site.id));
    res.json(await whatsapp.view(site));
  });
  router.delete('/sites/:id/whatsapp', requireAdmin, role('owner'), async (req, res) => {
    const site = await siteParam(req, res); if (!site) return;
    await whatsapp.disconnect(site);
    await audit(req, 'whatsapp_disconnected', String(site.id));
    res.json({ ok: true });
  });

  // ---------- operator in a WhatsApp chat ----------
  async function waConv(req, res, site) {
    const c = await db.one("SELECT * FROM conversations WHERE id = ? AND site_id = ? AND channel = 'whatsapp'", String(req.params.cid).slice(0, 120), site.id);
    if (!c) res.status(404).json({ error: 'WhatsApp söhbəti tapılmadı' });
    return c;
  }
  router.post('/sites/:id/conversations/:cid/reply', requireAdmin, role('editor'), async (req, res) => {
    const site = await siteParam(req, res); if (!site) return;
    const conv = await waConv(req, res, site); if (!conv) return;
    const body = cleanText(req.body?.body, 4000);
    if (!body) return res.status(400).json({ error: 'Mətn boşdur' });
    try { await whatsapp.operatorReply(site, conv, body); } catch (e) { return whatsappFail(res, e); }
    await audit(req, 'whatsapp_reply', conv.id);
    res.status(201).json({ ok: true });
  });
  router.post('/sites/:id/conversations/:cid/bot', requireAdmin, role('editor'), async (req, res) => {
    const site = await siteParam(req, res); if (!site) return;
    const conv = await waConv(req, res, site); if (!conv) return;
    await whatsapp.pause(conv.id, !!req.body?.paused);
    res.json({ ok: true });
  });
};
