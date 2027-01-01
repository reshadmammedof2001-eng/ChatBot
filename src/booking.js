'use strict';
// Appointments: services, staff with weekly hours, closed days, free slots, booking and cancelling.
// Times are stored as unix seconds; the site's working-hours time zone decides what "10:00" means.
// Double booking is impossible at the database level: every appointment owns its 5-minute cells in
// booking_slots, whose primary key is (staff_id, slot), and all its cells are inserted in one statement.
const db = require('./db');
const { cleanText } = require('./security');

const DAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const WEEKDAY_AZ = ['bazar', 'bazar ertəsi', 'çərşənbə axşamı', 'çərşənbə', 'cümə axşamı', 'cümə', 'şənbə'];
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const CELL = 300; // seconds
const STATUSES = ['confirmed', 'cancelled', 'done', 'no_show'];
const DEFAULTS = { enabled: false, slotStep: 30, minNoticeMin: 60, maxDaysAhead: 30 };

// ---------- dates & time zones ----------
const fmtCache = new Map();
function formatter(tz) {
  let f = fmtCache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
    fmtCache.set(tz, f);
  }
  return f;
}
const pad = (n) => String(n).padStart(2, '0');
const mins = (s) => Number(s.slice(0, 2)) * 60 + Number(s.slice(3, 5));
const hhmm = (m) => pad(Math.floor(m / 60)) + ':' + pad(m % 60);
function local(ts, tz) {
  const p = Object.fromEntries(formatter(tz).formatToParts(new Date(ts * 1000)).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, min: Number(p.hour) * 60 + Number(p.minute) };
}
function toTs(date, min, tz) {
  const want = Date.parse(date + 'T00:00:00Z') / 1000 + min * 60;
  let ts = want;
  for (let i = 0; i < 2; i++) {
    const l = local(ts, tz);
    ts += want - (Date.parse(l.date + 'T00:00:00Z') / 1000 + l.min * 60);
  }
  return ts;
}
function validDate(s) {
  if (!DATE_RE.test(String(s || ''))) return false;
  const t = Date.parse(s + 'T00:00:00Z');
  return !Number.isNaN(t) && new Date(t).toISOString().slice(0, 10) === s;
}
const addDays = (date, n) => new Date(Date.parse(date + 'T00:00:00Z') + n * 86400_000).toISOString().slice(0, 10);
const dow = (date) => new Date(date + 'T00:00:00Z').getUTCDay();
const tzOf = (site) => site.settings.workingHours?.timezone || 'Asia/Baku';
const settingsOf = (site) => ({ ...DEFAULTS, ...(site.settings.booking || {}) });
function describeTime(ts, tz) {
  const l = local(ts, tz);
  return `${l.date.slice(8)}.${l.date.slice(5, 7)}.${l.date.slice(0, 4)}, ${WEEKDAY_AZ[dow(l.date)]}, ${hhmm(l.min)}`;
}

// ---------- configuration ----------
function parseStaff(r) { return { ...r, active: !!r.active, schedule: JSON.parse(r.schedule || '{}'), service_ids: JSON.parse(r.service_ids || '[]') }; }
async function load(site, { all = false } = {}) {
  const act = all ? '' : ' AND active = 1';
  const services = (await db.all(`SELECT id, name, duration_min, price, active FROM services WHERE site_id = ?${act} ORDER BY id`, site.id)).map((s) => ({ ...s, active: !!s.active }));
  const staff = (await db.all(`SELECT id, name, schedule, service_ids, active FROM staff WHERE site_id = ?${act} ORDER BY id`, site.id)).map(parseStaff);
  const closures = await db.all('SELECT day, staff_id FROM closures WHERE site_id = ? ORDER BY day, staff_id', site.id);
  return { settings: settingsOf(site), services, staff, closures };
}

function normalizeSettings(v, errors) {
  const int = (x, def, min, max, label) => {
    if (x === undefined || x === '') return def;
    const n = Number(x);
    if (!Number.isInteger(n) || n < min || n > max) { errors.push(`${label}: ${min} – ${max} arası tam ədəd olmalıdır`); return def; }
    return n;
  };
  const s = v && typeof v === 'object' ? v : {};
  const step = Number(s.slotStep || DEFAULTS.slotStep);
  if (![10, 15, 20, 30, 60].includes(step)) errors.push('Saat addımı 10, 15, 20, 30 və ya 60 dəqiqə olmalıdır');
  return {
    enabled: !!s.enabled, slotStep: step,
    minNoticeMin: int(s.minNoticeMin, DEFAULTS.minNoticeMin, 0, 10080, 'Ən az əvvəlcədən (dəqiqə)'),
    maxDaysAhead: int(s.maxDaysAhead, DEFAULTS.maxDaysAhead, 1, 90, 'Neçə gün qabağa'),
  };
}

function normalizeService(v, errors) {
  const out = { id: Number(v?.id) || null, name: cleanText(v?.name, 120), duration_min: Number(v?.duration_min), price: cleanText(String(v?.price ?? ''), 60) };
  if (!out.name) errors.push('Xidmətin adı boş ola bilməz');
  if (!Number.isInteger(out.duration_min) || out.duration_min < 5 || out.duration_min > 480 || out.duration_min % 5) {
    errors.push(`"${out.name || '?'}": müddət 5 – 480 dəqiqə və 5-in misli olmalıdır`);
  }
  return out;
}

function normalizeStaff(v, serviceIds, errors) {
  const out = { id: Number(v?.id) || null, name: cleanText(v?.name, 120), schedule: {}, service_ids: [] };
  if (!out.name) errors.push('İşçinin adı boş ola bilməz');
  const s = v?.schedule && typeof v.schedule === 'object' ? v.schedule : {};
  const good = (a, b) => TIME_RE.test(a) && TIME_RE.test(b) && mins(a) < mins(b);
  out.schedule = {
    days: DAYS.filter((d) => Array.isArray(s.days) && s.days.includes(d)),
    from: s.from, to: s.to, breakFrom: s.breakFrom || '', breakTo: s.breakTo || '',
  };
  if (!good(s.from, s.to)) errors.push(`"${out.name}": iş saatları yanlışdır`);
  if ((s.breakFrom || s.breakTo) && !good(s.breakFrom, s.breakTo)) errors.push(`"${out.name}": fasilə saatları yanlışdır`);
  // Empty list = this person does every service.
  out.service_ids = (Array.isArray(v?.service_ids) ? v.service_ids : []).map(Number).filter((id) => serviceIds.includes(id));
  return out;
}

/** Validates everything first, then saves. Removed services/staff are deactivated so old appointments keep their names. */
async function saveConfig(site, body) {
  const errors = [];
  const cur = await load(site, { all: true });
  const settings = normalizeSettings(body.settings, errors);
  const arr = (v) => (Array.isArray(v) ? v : []);
  if (arr(body.services).length > 100 || arr(body.staff).length > 50 || arr(body.closures).length > 400) errors.push('Siyahı çox uzundur');
  const services = arr(body.services).slice(0, 100).map((s) => normalizeService(s, errors));
  const known = cur.services.map((s) => s.id);
  const staff = arr(body.staff).slice(0, 50).map((s) => normalizeStaff(s, known, errors));
  for (const s of services) if (s.id && !known.includes(s.id)) errors.push('Xidmət tapılmadı');
  const knownStaff = cur.staff.map((s) => s.id);
  for (const s of staff) if (s.id && !knownStaff.includes(s.id)) errors.push('İşçi tapılmadı');
  const closures = new Map();
  for (const c of arr(body.closures).slice(0, 400)) {
    const staffId = Number(c?.staff_id) || 0;
    if (!validDate(c?.day)) errors.push('Bağlı gün tarixi yanlışdır');
    else if (staffId && !knownStaff.includes(staffId)) errors.push('Bağlı gün üçün işçi tapılmadı');
    else closures.set(c.day + ':' + staffId, [c.day, staffId]);
  }
  if (errors.length) return { errors: [...new Set(errors)] };

  for (const s of services) {
    if (s.id) await db.run('UPDATE services SET name = ?, duration_min = ?, price = ?, active = 1 WHERE id = ? AND site_id = ?', s.name, s.duration_min, s.price, s.id, site.id);
    else await db.run('INSERT INTO services (site_id, name, duration_min, price) VALUES (?, ?, ?, ?)', site.id, s.name, s.duration_min, s.price);
  }
  for (const id of known) if (!services.some((s) => s.id === id)) await db.run('UPDATE services SET active = 0 WHERE id = ? AND site_id = ?', id, site.id);
  for (const s of staff) {
    const vals = [s.name, JSON.stringify(s.schedule), JSON.stringify(s.service_ids)];
    if (s.id) await db.run('UPDATE staff SET name = ?, schedule = ?, service_ids = ?, active = 1 WHERE id = ? AND site_id = ?', ...vals, s.id, site.id);
    else await db.run('INSERT INTO staff (name, schedule, service_ids, site_id) VALUES (?, ?, ?, ?)', ...vals, site.id);
  }
  for (const id of knownStaff) if (!staff.some((s) => s.id === id)) await db.run('UPDATE staff SET active = 0 WHERE id = ? AND site_id = ?', id, site.id);
  await db.run('DELETE FROM closures WHERE site_id = ?', site.id);
  for (const [day, staffId] of closures.values()) await db.run('INSERT INTO closures (site_id, day, staff_id) VALUES (?, ?, ?) ON CONFLICT DO NOTHING', site.id, day, staffId);
  await db.run('UPDATE sites SET settings = ?, updated_at = ? WHERE id = ?', JSON.stringify({ ...site.settings, booking: settings }), Math.max(db.now(), site.updated_at + 1), site.id);
  return { errors: [] };
}

// ---------- free slots ----------
const does = (person, service) => !person.service_ids.length || person.service_ids.includes(service.id);

/** Free start times per day: [{ date, slots: [{ time, ts, staff_id }] }] for `days` days starting at `from`. */
async function freeDays(site, cfg, service, { from, days = 1, staffId = null, now = db.now(), ignoreNotice = false }) {
  const tz = tzOf(site);
  const people = cfg.staff.filter((p) => p.active && does(p, service) && (!staffId || p.id === staffId));
  const last = addDays(local(now, tz).date, cfg.settings.maxDaysAhead);
  const earliest = now + (ignoreNotice ? 0 : cfg.settings.minNoticeMin * 60);
  if (!people.length) return [];
  const t0 = toTs(from, 0, tz), t1 = toTs(addDays(from, days), 0, tz);
  const rows = await db.all(`SELECT staff_id, slot FROM booking_slots WHERE staff_id IN (${people.map(() => '?').join(', ')}) AND slot >= ? AND slot < ?`,
    ...people.map((p) => p.id), Math.floor(t0 / CELL), Math.ceil(t1 / CELL) + 288);
  const busy = new Set(rows.map((r) => r.staff_id + ':' + r.slot));
  const closed = new Set(cfg.closures.map((c) => c.day + ':' + c.staff_id));
  const out = [];
  for (let i = 0; i < days; i++) {
    const date = addDays(from, i);
    const slots = [];
    if (date <= last && !closed.has(date + ':0')) {
      for (const p of people) {
        const sc = p.schedule;
        if (!sc.days.includes(DAYS[dow(date)]) || closed.has(date + ':' + p.id)) continue;
        const end = mins(sc.to);
        const bf = sc.breakFrom ? mins(sc.breakFrom) : null, bt = sc.breakTo ? mins(sc.breakTo) : null;
        for (let m = mins(sc.from); m + service.duration_min <= end; m += cfg.settings.slotStep) {
          if (bf !== null && m < bt && m + service.duration_min > bf) continue;
          const ts = toTs(date, m, tz);
          if (ts < earliest) continue;
          if (cells(ts, service.duration_min).some((c) => busy.has(p.id + ':' + c))) continue;
          slots.push({ time: hhmm(m), ts, staff_id: p.id });
        }
      }
    }
    slots.sort((a, b) => a.ts - b.ts || a.staff_id - b.staff_id);
    out.push({ date, slots });
  }
  return out;
}
function cells(ts, duration) {
  const first = Math.floor(ts / CELL);
  return Array.from({ length: Math.ceil(duration * 60 / CELL) }, (_, i) => first + i);
}

// ---------- booking ----------
const isUnique = (e) => e.code === '23505' || /UNIQUE constraint/i.test(e.message);

/** Returns { appointment } or { error: 'bad_service' | 'bad_time' | 'taken' }. */
async function book(site, { serviceId, staffId = null, date, time, name, phone, note = '', source, conversationId = null, now = db.now(), ignoreNotice = false, dryRun = false }) {
  const cfg = await load(site);
  const service = cfg.services.find((s) => s.id === Number(serviceId));
  if (!service) return { error: 'bad_service' };
  if (!validDate(date) || !TIME_RE.test(String(time || ''))) return { error: 'bad_time' };
  const [day] = await freeDays(site, cfg, service, { from: date, staffId: Number(staffId) || null, now, ignoreNotice });
  const options = (day?.slots || []).filter((s) => s.time === time);
  if (!options.length) return { error: 'taken' };
  for (const o of options) {
    const person = cfg.staff.find((p) => p.id === o.staff_id);
    const appt = {
      site_id: site.id, service_id: service.id, staff_id: person.id, service_name: service.name, staff_name: person.name,
      conversation_id: conversationId, customer_name: cleanText(name, 120), customer_phone: cleanText(phone, 60), note: cleanText(note, 500),
      source, starts_at: o.ts, ends_at: o.ts + service.duration_min * 60,
    };
    if (dryRun) return { appointment: { id: 0, status: 'confirmed', ...appt } };
    const keys = Object.keys(appt);
    // 'pending' until its cells are reserved; leftovers of a crash are removed by the daily clean-up.
    const r = await db.run(`INSERT INTO appointments (${keys.join(', ')}, status, created_at) VALUES (${keys.map(() => '?').join(', ')}, 'pending', ?) RETURNING id`, ...Object.values(appt), db.now());
    const id = Number(r.rows[0].id);
    const own = cells(o.ts, service.duration_min);
    try {
      await db.run(`INSERT INTO booking_slots (staff_id, slot, appointment_id) VALUES ${own.map(() => '(?, ?, ?)').join(', ')}`, ...own.flatMap((c) => [person.id, c, id]));
    } catch (e) {
      await db.run('DELETE FROM appointments WHERE id = ?', id);
      if (isUnique(e)) continue; // someone else was faster: try the next free person
      throw e;
    }
    await db.run("UPDATE appointments SET status = 'confirmed' WHERE id = ?", id);
    return { appointment: { id, status: 'confirmed', ...appt } };
  }
  return { error: 'taken' };
}

/** Changes the status of a confirmed appointment. A cancelled one frees its time. Returns the appointment or null. */
async function setStatus(site, id, status, conversationId = null) {
  const own = conversationId ? ' AND conversation_id = ?' : '';
  const args = conversationId ? [conversationId] : [];
  const r = await db.run(`UPDATE appointments SET status = ? WHERE id = ? AND site_id = ? AND status = 'confirmed'${own} RETURNING *`, status, id, site.id, ...args);
  if (!r.rows.length) return null;
  if (status === 'cancelled') await db.run('DELETE FROM booking_slots WHERE appointment_id = ?', id);
  return r.rows[0];
}

const upcoming = (site, conversationId) => db.all("SELECT * FROM appointments WHERE site_id = ? AND conversation_id = ? AND status = 'confirmed' AND starts_at > ? ORDER BY starts_at", site.id, conversationId, db.now());

module.exports = {
  DAYS, WEEKDAY_AZ, STATUSES, DEFAULTS, local, toTs, validDate, addDays, dow, hhmm, tzOf, settingsOf, describeTime,
  load, saveConfig, freeDays, book, setStatus, upcoming,
};
