'use strict';
// Working hours: outside them the bot tells visitors that no operator is online and collects contact details.
const DAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

function validTimeZone(tz) {
  try { new Intl.DateTimeFormat('en-US', { timeZone: tz }); return true; } catch { return false; }
}

function normalize(input, errors) {
  const v = input && typeof input === 'object' ? input : {};
  const out = {
    enabled: !!v.enabled,
    timezone: typeof v.timezone === 'string' && v.timezone ? v.timezone.slice(0, 64) : 'Asia/Baku',
    days: Array.isArray(v.days) ? DAYS.filter((d) => v.days.includes(d)) : ['mon', 'tue', 'wed', 'thu', 'fri'],
    from: TIME_RE.test(v.from) ? v.from : '09:00',
    to: TIME_RE.test(v.to) ? v.to : '18:00',
    offlineMessage: typeof v.offlineMessage === 'string' ? v.offlineMessage.trim().slice(0, 500) : '',
  };
  if (!validTimeZone(out.timezone)) { errors.push('Saat qurşağı yanlışdır (nümunə: Asia/Baku)'); out.timezone = 'Asia/Baku'; }
  if ((v.from && !TIME_RE.test(v.from)) || (v.to && !TIME_RE.test(v.to))) errors.push('İş saatı SS:DD formatında olmalıdır');
  if (out.enabled && !out.days.length) errors.push('İş günlərindən ən azı birini seçin');
  return out;
}

function isOpen(wh, now = new Date()) {
  if (!wh || !wh.enabled) return true;
  let parts;
  try {
    parts = new Intl.DateTimeFormat('en-US', { timeZone: wh.timezone || 'Asia/Baku', weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(now);
  } catch { return true; }
  const get = (t) => parts.find((p) => p.type === t)?.value || '';
  const day = get('weekday').toLowerCase().slice(0, 3);
  const cur = (Number(get('hour')) % 24) * 60 + Number(get('minute'));
  const mins = (s) => Number(s.slice(0, 2)) * 60 + Number(s.slice(3, 5));
  const f = mins(wh.from || '09:00'), t = mins(wh.to || '18:00');
  if (f === t) return (wh.days || []).includes(day);
  if (f < t) return (wh.days || []).includes(day) && cur >= f && cur < t;
  // overnight shift (e.g. 20:00–02:00): after midnight belongs to the previous day
  if (cur >= f) return (wh.days || []).includes(day);
  const prev = DAYS[(DAYS.indexOf(day) + 6) % 7];
  return cur < t && (wh.days || []).includes(prev);
}

function describe(wh) {
  if (!wh || !wh.enabled) return '';
  return `${(wh.days || []).join(', ')} ${wh.from}–${wh.to} (${wh.timezone})`;
}

module.exports = { DAYS, normalize, isOpen, describe };
