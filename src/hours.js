'use strict';
// Working hours: outside them the bot tells visitors that no operator is online and collects contact details.
const DAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

function validTimeZone(tz) {
  try { new Intl.DateTimeFormat('en-US', { timeZone: tz }); return true; } catch { return false; }
}

// Accept what people actually type: "Asia/Baku", "asia/baku", "Baku", "Bakı", "UTC+4", "GMT+04:00", "+4".
const ALIASES = { baku: 'Asia/Baku', 'bakı': 'Asia/Baku', azerbaijan: 'Asia/Baku', 'azərbaycan': 'Asia/Baku', istanbul: 'Europe/Istanbul', turkey: 'Europe/Istanbul', 'türkiyə': 'Europe/Istanbul', moscow: 'Europe/Moscow', 'moskva': 'Europe/Moscow', dubai: 'Asia/Dubai', tbilisi: 'Asia/Tbilisi', london: 'Europe/London', berlin: 'Europe/Berlin', utc: 'UTC', gmt: 'UTC' };
function resolveTimeZone(raw) {
  const v = String(raw || '').trim().slice(0, 64);
  if (!v) return 'Asia/Baku';
  const low = v.toLowerCase();
  if (ALIASES[low] || ALIASES[v.toLocaleLowerCase('az')]) return ALIASES[low] || ALIASES[v.toLocaleLowerCase('az')];
  const off = /^(?:utc|gmt)?\s*([+-])\s*(\d{1,2})(?::?00)?$/i.exec(v);
  if (off) {
    const h = Number(off[2]);
    if (h === 0) return 'UTC';
    if (h <= 14) return `Etc/GMT${off[1] === '+' ? '-' : '+'}${h}`; // Etc/GMT signs are inverted
  }
  if (/^(utc|gmt)$/i.test(v)) return 'UTC';
  try {
    const all = Intl.supportedValuesOf('timeZone');
    const hit = all.find((z) => z.toLowerCase() === low) || all.find((z) => z.toLowerCase().endsWith('/' + low.replace(/\s+/g, '_')));
    if (hit) return hit;
    if (low === 'asia/baku' || low === 'asia/baki') return 'Asia/Baku';
  } catch { /* old runtime */ }
  return validTimeZone(v) ? v : null;
}

function normalize(input, errors) {
  const v = input && typeof input === 'object' ? input : {};
  const out = {
    enabled: !!v.enabled,
    timezone: resolveTimeZone(v.timezone),
    days: Array.isArray(v.days) ? DAYS.filter((d) => v.days.includes(d)) : ['mon', 'tue', 'wed', 'thu', 'fri'],
    from: TIME_RE.test(v.from) ? v.from : '09:00',
    to: TIME_RE.test(v.to) ? v.to : '18:00',
    offlineMessage: typeof v.offlineMessage === 'string' ? v.offlineMessage.trim().slice(0, 500) : '',
  };
  if (!out.timezone || !validTimeZone(out.timezone)) { errors.push('Saat qurşağı tanınmadı (nümunə: Asia/Baku və ya UTC+4)'); out.timezone = 'Asia/Baku'; }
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

module.exports = { DAYS, normalize, isOpen, describe, resolveTimeZone };
