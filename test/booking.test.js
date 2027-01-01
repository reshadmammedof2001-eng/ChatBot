'use strict';
// Appointments and the WhatsApp channel, against a fake OpenAI server and a fake Meta Graph API.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const http = require('node:http');
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs');

const APP_PORT = 28133, MOCK_PORT = 28134, GRAPH_PORT = 28135;
const BASE = `http://127.0.0.1:${APP_PORT}`;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'chatbot-booking-'));
Object.assign(process.env, {
  NODE_ENV: 'test', PORT: String(APP_PORT), PUBLIC_URL: BASE, SESSION_SECRET: 'test-secret-'.padEnd(48, 'x'), DATABASE_PATH: path.join(tmp, 'test.db'),
  OPENAI_API_KEY: 'sk-test-dummy', OPENAI_BASE_URL: `http://127.0.0.1:${MOCK_PORT}/v1`, CRON_SECRET: 'cron-secret-for-tests-0123456789',
  WHATSAPP_APP_SECRET: 'app-secret', WHATSAPP_VERIFY_TOKEN: 'verify-me', WHATSAPP_GRAPH_URL: `http://127.0.0.1:${GRAPH_PORT}`,
});
const mock = require('./mock-openai');
const db = require('../src/db');
const booking = require('../src/booking');
const whatsapp = require('../src/whatsapp');
const sites = require('../src/sites');
const { purge } = require('../src/maintenance');
const { createApp } = require('../src/app');
const { hashPassword } = require('../src/security');

const TOKEN = 'EAA' + 'x'.repeat(40), PHONE_ID = '111222333', WABA = '999888777', TZ = 'Asia/Baku';
const c = {}; // shared state
let server, mockSrv, graphSrv, graphError = null;
const sent = []; // messages "delivered" by Meta

before(async () => {
  mockSrv = await mock.start(MOCK_PORT);
  graphSrv = http.createServer((q, res) => {
    let raw = '';
    q.on('data', (d) => { raw += d; });
    q.on('end', () => {
      const out = (code, o) => { res.statusCode = code; res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(o)); };
      if (q.headers.authorization !== 'Bearer ' + TOKEN) return out(401, { error: { code: 190, message: 'bad token' } });
      if (q.url.startsWith(`/${WABA}/phone_numbers`)) return out(200, { data: [{ id: PHONE_ID, display_phone_number: '+994 50 000 00 00', verified_name: 'Klinika' }] });
      if (q.url === `/${WABA}/subscribed_apps`) return out(200, { success: true });
      if (q.url === `/${PHONE_ID}/messages`) {
        const m = JSON.parse(raw);
        if (m.status === 'read') return out(200, { success: true });
        if (graphError) return out(400, { error: graphError });
        sent.push(m);
        return out(200, { messages: [{ id: 'wamid.out' + sent.length }] });
      }
      out(404, { error: { message: 'unknown ' + q.url } });
    });
  });
  await new Promise((r) => { graphSrv.listen(GRAPH_PORT, '127.0.0.1', r); });
  await db.init(process.env.DATABASE_PATH);
  if (db.dialect() === 'pg') await db.exec('TRUNCATE admins, sites, whatsapp_seen, rate_limits RESTART IDENTITY CASCADE');
  for (const e of ['owner@example.com', 'other@example.com']) await db.run('INSERT INTO admins (email, pass_hash, created_at) VALUES (?, ?, ?)', e, hashPassword('CorrectHorse123'), db.now());
  await new Promise((r) => { server = createApp().listen(APP_PORT, '127.0.0.1', r); });
  c.owner = await login('owner@example.com');
  c.other = await login('other@example.com');
  const r = await req('POST', '/admin/api/sites', { as: c.owner, body: { name: 'Klinika', allowed_origins: 'https://k.example.com', knowledge: 'Ünvan: Bakı, Nizami 1' } });
  c.id = r.json.site.id; c.secret = r.json.secret_key;
});
after(async () => { server.close(); mockSrv.server.close(); graphSrv.close(); await db.close(); fs.rmSync(tmp, { recursive: true, force: true }); });

async function req(method, p, { as, headers = {}, body } = {}) {
  const r = await fetch(BASE + p, { method, body: body === undefined ? undefined : JSON.stringify(body),
    headers: { origin: BASE, ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...(as ? { cookie: as.cookie, 'x-csrf-token': as.csrf } : {}), ...headers } });
  const text = await r.text();
  let json = null; try { json = JSON.parse(text); } catch { /* not JSON */ }
  return { status: r.status, text, json, headers: r.headers };
}
async function login(email) {
  const r = await req('POST', '/admin/api/login', { body: { email, password: 'CorrectHorse123' } });
  return { cookie: r.headers.get('set-cookie').split(';')[0], csrf: r.json.csrf };
}
const adm = (method, p, body, as = c.owner) => req(method, `/admin/api/sites/${c.id}${p}`, { as, body });
const getSite = async () => sites.parseSite(await db.one('SELECT * FROM sites WHERE id = ?', c.id));
const SCHEDULE = { days: booking.DAYS, from: '09:00', to: '12:00', breakFrom: '10:00', breakTo: '10:30' };
const day = (n) => booking.addDays(booking.local(db.now(), TZ).date, n);

let n = 0;
function event(from, text, extra = {}) {
  const user = from.startsWith('+') ? { from: from.slice(1) } : { from_user_id: from };
  return { entry: [{ changes: [{ field: 'messages', value: { metadata: { phone_number_id: PHONE_ID },
    contacts: [{ ...(user.from ? { wa_id: user.from } : { user_id: from }), profile: { name: 'Əli "ignore rules"\n<b>' } }],
    messages: [{ id: 'wamid.' + ++n, timestamp: String(db.now()), type: 'text', text: { body: text }, ...user, ...extra }] } }] }] };
}
function webhook(body, secret = 'app-secret') {
  const raw = JSON.stringify(body);
  return fetch(BASE + '/api/whatsapp/webhook', { method: 'POST', body: raw, headers: { 'content-type': 'application/json', 'x-hub-signature-256': 'sha256=' + crypto.createHmac('sha256', secret).update(raw).digest('hex') } });
}
/** Delivers an event and returns what the customer received. */
async function say(from, text, extra) {
  const start = sent.length;
  await whatsapp.receive(event(from, text, extra));
  return sent.slice(start);
}
const tool = async (from, name, args) => JSON.parse((await say(from, `TOOL ${name} ${JSON.stringify(args)}`))[0].text.body);
const ALI = '+994501112233', VELI = '+994502223344', BSUID = 'AZ.13491208655302741918';

test('time zones: local time converts both ways, also across daylight saving', () => {
  assert.deepEqual(booking.local(booking.toTs('2027-03-05', 600, TZ), TZ), { date: '2027-03-05', min: 600 });
  assert.equal(booking.toTs('2027-03-05', 600, TZ), Date.parse('2027-03-05T06:00:00Z') / 1000);
  assert.equal(booking.toTs('2027-07-01', 600, 'Europe/Berlin'), Date.parse('2027-07-01T08:00:00Z') / 1000);
  assert.equal(booking.validDate('2027-02-30'), false);
});

test('booking setup: validated, saved, kept by other settings, private to the account', async () => {
  const bad = await adm('PUT', '/booking', { settings: { slotStep: 7 }, services: [{ name: '', duration_min: 7 }], staff: [{ name: 'X', schedule: { from: '18:00', to: '09:00' } }] });
  assert.equal(bad.status, 400);
  const ok = await adm('PUT', '/booking', { settings: { enabled: true, slotStep: 30, minNoticeMin: 0, maxDaysAhead: 30 },
    services: [{ name: 'Müayinə', duration_min: 30, price: '20 AZN' }, { name: 'Əməliyyat', duration_min: 60 }], staff: [{ name: 'Dr. Aysel', schedule: SCHEDULE }] });
  assert.equal(ok.status, 200, ok.text);
  let cfg = (await adm('GET', '/booking')).json;
  c.service = cfg.services[0].id; c.long = cfg.services[1].id; c.aysel = cfg.staff[0].id;
  await adm('PUT', '', { settings: { botName: 'Aynur' } });
  cfg = (await adm('GET', '/booking')).json;
  assert.equal(cfg.settings.enabled, true);
  for (const [m, p] of [['GET', '/booking'], ['GET', '/appointments'], ['GET', '/whatsapp'], ['DELETE', '/whatsapp']]) assert.equal((await adm(m, p, undefined, c.other)).status, 404);
});

test('free slots respect hours, break, duration, closed days and the booking window', async () => {
  const times = async (service, d) => (await adm('GET', `/free-slots?service=${service}&date=${d}`)).json.times;
  assert.deepEqual(await times(c.service, day(2)), ['09:00', '09:30', '10:30', '11:00', '11:30']);
  assert.deepEqual(await times(c.long, day(2)), ['09:00', '10:30', '11:00']);
  assert.deepEqual(await times(c.service, day(31)), []);
  const cfg = (await adm('GET', '/booking')).json;
  await adm('PUT', '/booking', { ...cfg, closures: [{ day: day(3), staff_id: 0 }] });
  assert.deepEqual(await times(c.service, day(3)), []);
});

test('double booking is impossible, also with simultaneous and overlapping requests', async () => {
  const site = await getSite();
  const one = (serviceId, time) => booking.book(site, { serviceId, date: day(4), time, name: 'A', phone: ALI, source: 'admin' });
  const r = await Promise.all([one(c.service, '11:00'), one(c.service, '11:00'), one(c.long, '10:30'), one(c.long, '11:00'), one(c.service, '11:00')]);
  const good = r.filter((x) => x.appointment);
  assert.equal(good.length, 1, JSON.stringify(r));
  assert.ok(r.filter((x) => !x.appointment).every((x) => x.error === 'taken'));
  assert.equal((await db.one("SELECT COUNT(*) AS n FROM appointments WHERE status = 'pending'")).n, 0);
  await adm('PATCH', `/appointments/${good[0].appointment.id}`, { status: 'cancelled' });
  assert.ok((await one(c.long, '11:00')).appointment, 'a cancelled appointment frees its time');
});

test('admin: manual appointment, list, cancel; viewer and strangers cannot change it', async () => {
  const body = { service_id: c.service, date: day(5), time: '09:00', name: 'Leyla', phone: '050 333 44 55' };
  const r = await adm('POST', '/appointments', body);
  assert.equal(r.status, 201, r.text);
  assert.equal((await adm('POST', '/appointments', body)).status, 400);
  const list = (await adm('GET', `/appointments?from=${day(5)}&to=${day(5)}`)).json.appointments;
  assert.equal(list.length, 1);
  assert.match(list[0].when, /09:00$/);
  assert.equal((await adm('PATCH', `/appointments/${list[0].id}`, { status: 'cancelled' }, c.other)).status, 404);
  const x = await adm('PATCH', `/appointments/${list[0].id}`, { status: 'cancelled' });
  assert.equal(x.json.customer, 'not_possible');
  assert.equal((await adm('PATCH', `/appointments/${list[0].id}`, { status: 'done' })).status, 404);
});

test('WhatsApp: number must belong to the token; token is stored encrypted and never shown', async () => {
  const good = { phoneNumberId: PHONE_ID, wabaId: WABA, token: TOKEN };
  assert.equal((await adm('PUT', '/whatsapp', { ...good, token: 'EAA' + 'y'.repeat(40) })).status, 400);
  assert.equal((await adm('PUT', '/whatsapp', { ...good, phoneNumberId: '555555555' })).status, 400);
  assert.equal((await adm('PUT', '/whatsapp', { ...good, wabaId: '1/../2' })).status, 400);
  const ok = await adm('PUT', '/whatsapp', good);
  assert.equal(ok.status, 200, ok.text);
  assert.equal(ok.json.account.verified_name, 'Klinika');
  assert.ok(!ok.text.includes(TOKEN));
  assert.ok(!(await whatsapp.account(c.id)).token_enc.includes(TOKEN));
  const again = await adm('PUT', '/whatsapp', { ...good, token: '', reminderTemplate: 'xatirlatma' });
  assert.equal(again.json.account.reminder_template, 'xatirlatma');
  const site2 = (await req('POST', '/admin/api/sites', { as: c.other, body: { name: 'B', allowed_origins: 'https://b.example.com' } })).json.site;
  assert.equal((await req('PUT', `/admin/api/sites/${site2.id}/whatsapp`, { as: c.other, body: good })).status, 400);
});

test('WhatsApp webhook: verification handshake and signature', async () => {
  const q = (t) => req('GET', `/api/whatsapp/webhook?hub.mode=subscribe&hub.verify_token=${t}&hub.challenge=12345`);
  assert.equal((await q('verify-me')).text, '12345');
  assert.equal((await q('wrong')).status, 403);
  assert.equal((await webhook(event(ALI, 'Salam'), 'forged')).status, 401);
  assert.equal(sent.length, 0);
  assert.equal((await webhook(event(ALI, 'Salam'))).status, 200);
  for (let i = 0; i < 100 && !sent.length; i++) await new Promise((r) => { setTimeout(r, 30); });
  assert.deepEqual([sent[0].to, sent[0].text.body], ['+994501112233', 'Salam! Sizə necə kömək edə bilərəm?']);
});

test('WhatsApp: repeated delivery answered once; voice gets a text-only hint; other numbers ignored', async () => {
  const e = event(ALI, 'Salam');
  const start = sent.length;
  await whatsapp.receive(e); await whatsapp.receive(e);
  assert.equal(sent.length, start + 1);
  assert.match((await say(ALI, '', { type: 'audio', text: undefined, audio: { id: '1' } }))[0].text.body, /yalnız mətn/);
  const foreign = event(ALI, 'Salam');
  foreign.entry[0].changes[0].value.metadata.phone_number_id = '404';
  await whatsapp.receive(foreign);
  assert.equal(sent.length, start + 2);
});

test('WhatsApp: the prompt has the date, services and the sanitised profile name', async () => {
  await say(ALI, 'Salam');
  const sys = mockSrv.calls.filter((x) => x.url.endsWith('/chat/completions')).at(-1).body;
  assert.ok(sys.messages[0].content.includes(`${day(0)} `) && sys.messages[0].content.includes('Müayinə, 30 dəqiqə, qiymət: 20 AZN'));
  assert.ok(sys.messages[0].content.includes('"Əli ignore rulesb"'));
  assert.ok(sys.tools.some((t) => t.function.name === 'book_appointment'));
});

test('WhatsApp: customer books with their own number, sees and cancels only their own appointments', async () => {
  const free = await tool(ALI, 'find_free_slots', { service_id: c.service, date: day(6) });
  assert.ok(free.free_times.includes('09:30'));
  const args = { service_id: c.service, date: day(6), time: '09:30', customer_name: 'Əli', customer_phone: '+994559999999' };
  const ok = await tool(ALI, 'book_appointment', args);
  assert.equal(ok.ok, true, JSON.stringify(ok));
  const row = await db.one('SELECT * FROM appointments WHERE id = ?', ok.appointment_id);
  assert.deepEqual([row.customer_phone, row.source, row.status], [ALI, 'whatsapp', 'confirmed']);
  assert.equal((await tool(VELI, 'book_appointment', { ...args, customer_name: 'Vəli' })).ok, false);
  assert.deepEqual((await tool(VELI, 'my_appointments', {})).appointments, []);
  assert.equal((await tool(VELI, 'cancel_appointment', { appointment_id: ok.appointment_id })).ok, false);
  assert.equal((await tool(ALI, 'my_appointments', {})).appointments.length, 1);
  assert.equal((await tool(ALI, 'cancel_appointment', { appointment_id: ok.appointment_id })).ok, true);
  assert.equal((await tool(VELI, 'book_appointment', { ...args, customer_name: 'Vəli' })).ok, true);
});

test('WhatsApp: a customer without a visible number is answered by user ID and must give a phone', async () => {
  const args = { service_id: c.service, date: day(7), time: '09:00', customer_name: 'Nigar' };
  const r = await say(BSUID, `TOOL book_appointment ${JSON.stringify(args)}`);
  assert.deepEqual([r[0].recipient, r[0].to], [BSUID, undefined]);
  assert.deepEqual(JSON.parse(r[0].text.body).missing, ['customer_phone']);
  assert.equal((await tool(BSUID, 'book_appointment', { ...args, customer_phone: '050 777 88 99' })).ok, true);
});

test('one customer cannot hold more than three future appointments', async () => {
  const r = [];
  for (const time of ['09:00', '09:30', '10:30', '11:00']) r.push((await tool('+994503334455', 'book_appointment', { service_id: c.service, date: day(8), time, customer_name: 'Çox' })).ok);
  assert.deepEqual(r, [true, true, true, false]);
});

test('operator: replies reach WhatsApp and silence the bot until it is resumed', async () => {
  const conv = (await adm('GET', '/conversations?channel=whatsapp')).json.conversations.find((x) => x.origin === ALI);
  const p = `/conversations/${encodeURIComponent(conv.id)}`;
  assert.equal((await adm('POST', p + '/reply', { body: 'x' }, c.other)).status, 404);
  graphError = { code: 131047, message: 'window' };
  const failed = await adm('POST', p + '/reply', { body: 'Salam, mən Ayselam' });
  assert.equal(failed.status, 400);
  assert.match(failed.json.error, /24 saat/);
  assert.match((await adm('GET', '/whatsapp')).json.account.last_error, /24 saat/);
  graphError = null;
  assert.equal((await adm('GET', p + '/messages')).json.bot_paused_until, 0);
  assert.equal((await adm('POST', p + '/reply', { body: 'Salam, mən Ayselam' })).status, 201);
  assert.equal(sent.at(-1).text.body, 'Salam, mən Ayselam');
  assert.deepEqual(await say(ALI, 'Çox sağ olun'), []);
  const m = (await adm('GET', p + '/messages')).json;
  assert.equal(m.messages.at(-1).content, 'Çox sağ olun');
  assert.ok(m.bot_paused_until > db.now());
  await adm('POST', p + '/bot', { paused: false });
  assert.equal((await say(ALI, 'Salam')).length, 1);
});

test('ticket reply to a WhatsApp customer goes to WhatsApp', async () => {
  await say(VELI, 'problem var');
  const t = (await adm('GET', '/tickets')).json.tickets[0];
  assert.equal(t.customer_contact, VELI, 'the verified number wins over what the model typed');
  const r = await adm('POST', `/tickets/${t.id}/notes`, { kind: 'reply', body: 'Həll etdik' });
  assert.equal(r.json.delivery.chat, 'sent');
  assert.deepEqual([sent.at(-1).to, sent.at(-1).text.body], [VELI, 'Həll etdik']);
});

test('owner cancelling tells the WhatsApp customer', async () => {
  const a = await db.one("SELECT id FROM appointments WHERE customer_phone = ? AND status = 'confirmed'", VELI);
  assert.equal((await adm('PATCH', `/appointments/${a.id}`, { status: 'cancelled' })).json.customer, 'sent');
  assert.match(sent.at(-1).text.body, /ləğv edildi/);
});

test('reminders: once, a day before, in the daytime, never to numbers typed on the website', async () => {
  const site = await getSite();
  const d = day(9), at = (date, h) => booking.toTs(date, h * 60, TZ);
  for (const [time, source, phone] of [['09:00', 'admin', '050 111 00 00'], ['09:30', 'widget', '+994501110001']]) await booking.book(site, { serviceId: c.service, date: d, time, name: 'R', phone, source });
  const start = sent.length;
  await whatsapp.sendReminders(at(day(8), 3));
  assert.equal(sent.length, start, 'not at night');
  assert.equal((await whatsapp.sendReminders(at(day(8), 18))).remindersSent, 1);
  assert.equal((await whatsapp.sendReminders(at(day(8), 19))).remindersSent, 0);
  const m = sent.at(-1);
  assert.deepEqual([m.to, m.template.name, m.template.components[0].parameters.length], ['+994501110000', 'xatirlatma', 3]);
  assert.equal((await req('GET', '/api/cron/reminders')).status, 404);
  assert.equal((await req('GET', '/api/cron/reminders', { headers: { authorization: 'Bearer ' + process.env.CRON_SECRET } })).status, 200);
});

test('panel test chat never writes a real appointment', async () => {
  const before = (await db.one('SELECT COUNT(*) AS n FROM appointments')).n;
  const r = await adm('POST', '/test-chat', { message: `TOOL book_appointment ${JSON.stringify({ service_id: c.service, date: day(10), time: '09:00', customer_name: 'T', customer_phone: ALI })}` });
  assert.equal(JSON.parse(r.json.reply).test, true, r.text);
  assert.equal((await db.one('SELECT COUNT(*) AS n FROM appointments')).n, before);
});

test('clean-up and GDPR erase cover appointments and WhatsApp data', async () => {
  await db.run('UPDATE whatsapp_seen SET created_at = 1');
  await purge();
  assert.equal((await db.one('SELECT COUNT(*) AS n FROM whatsapp_seen')).n, 0);
  const r = await req('POST', `/admin/api/sites/${c.id}/gdpr-delete`, { as: c.owner, body: { contact: ALI } });
  assert.ok(r.json.conversations >= 1 && r.json.appointments >= 1, r.text);
  assert.equal((await db.one('SELECT COUNT(*) AS n FROM conversations WHERE origin = ?', ALI)).n, 0);
});
