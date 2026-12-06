// Nümunə: chatbot webhook-unu qəbul edən və imzanı yoxlayan server (Node.js).
// İşə salmaq: WEBHOOK_SECRET=... node examples/webhook-receiver.js
const http = require('node:http');
const crypto = require('node:crypto');
const SECRET = process.env.WEBHOOK_SECRET || '';

http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => { body += c; if (body.length > 1e6) req.destroy(); });
  req.on('end', () => {
    const ts = req.headers['x-chatbot-timestamp'] || '';
    const sig = req.headers['x-chatbot-signature'] || '';
    const expected = 'sha256=' + crypto.createHmac('sha256', SECRET).update(ts + '.' + body).digest('hex');
    const fresh = Math.abs(Date.now() / 1000 - Number(ts)) < 300; // təkrar hücumlara qarşı
    if (!fresh || sig.length !== expected.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) {
      res.statusCode = 401; return res.end('bad signature');
    }
    const event = JSON.parse(body);
    console.log('Yeni bilet:', event.ticket);
    res.end('ok');
  });
}).listen(4000, () => console.log('Webhook receiver: http://localhost:4000'));
