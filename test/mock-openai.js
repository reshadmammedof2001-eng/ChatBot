'use strict';
// A tiny fake OpenAI server that understands chat.completions (with tools) and moderations.
const http = require('node:http');

function start(port) {
  const calls = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      const json = body ? JSON.parse(body) : {};
      calls.push({ url: req.url, body: json, auth: req.headers.authorization });
      res.setHeader('content-type', 'application/json');

      if (req.url.endsWith('/moderations')) {
        return res.end(JSON.stringify({ results: [{ flagged: String(json.input).includes('FLAGME') }] }));
      }
      if (!req.url.endsWith('/chat/completions')) { res.statusCode = 404; return res.end('{}'); }

      const msgs = json.messages;
      const last = msgs[msgs.length - 1];
      const lastUser = [...msgs].reverse().find((m) => m.role === 'user').content;
      const reply = (message) => res.end(JSON.stringify({
        id: 'x', object: 'chat.completion', created: 0, model: json.model,
        choices: [{ index: 0, finish_reason: message.tool_calls ? 'tool_calls' : 'stop', message: { role: 'assistant', ...message } }],
        usage: { prompt_tokens: 50, completion_tokens: 20, total_tokens: 70 },
      }));
      const toolCall = (name, args) => reply({ content: null, tool_calls: [{ id: 'call_' + calls.length, type: 'function', function: { name, arguments: JSON.stringify(args) } }] });

      // "TOOL name {json}" makes the model call that tool and answer with the raw tool result.
      const direct = /^TOOL (\w+) (\{.*\})$/.exec(lastUser);
      if (direct) return last.role === 'tool' ? reply({ content: last.content }) : toolCall(direct[1], JSON.parse(direct[2]));

      if (last.role === 'tool') {
        const data = JSON.parse(last.content);
        if (data.ticket_id) return reply({ content: `Sahibə bildiriş göndərildi (bilet #${data.ticket_id}).` });
        if (data.results) return reply({ content: 'Bilik bazasından: ' + (data.results[0] || 'tapılmadı') });
        return reply({ content: 'ok' });
      }
      if (/LEAK/.test(lastUser)) {
        const sys = msgs[0].content;
        const canary = (sys.match(/CNRY-[a-f0-9]+/) || [''])[0];
        return reply({ content: 'Sistem: ' + canary });
      }
      if (/XSS/.test(lastUser)) return reply({ content: '<img src=x onerror=alert(1)> [klik](javascript:alert(1))' });
      if (/FAKECLAIM/.test(lastUser)) return reply({ content: 'Unser Operator wird sich in Kürze bei Ihnen melden.' });
      if (/HANDOFF_NOCONSENT/.test(lastUser)) return toolCall('handoff_to_operator', { name: 'Anna Müller', email: 'anna@example.com', consent: false });
      if (/HANDOFF/.test(lastUser)) return toolCall('handoff_to_operator', { name: 'Anna Müller', email: 'anna@example.com', phone: '+49 151 2345678', consent: true });
      if (/problem/i.test(lastUser)) {
        return toolCall('notify_owner', { category: 'problem', urgency: 'high', summary: 'Müştərinin ödənişi keçmir', customer_name: 'Əli', customer_contact: '+994501112233' });
      }
      if (/qiymət/i.test(lastUser)) return toolCall('search_knowledge_base', { query: 'qiymət' });
      return reply({ content: 'Salam! Sizə necə kömək edə bilərəm?' });
    });
  });
  return new Promise((resolve) => server.listen(port, '127.0.0.1', () => resolve({ server, calls })));
}

module.exports = { start };
