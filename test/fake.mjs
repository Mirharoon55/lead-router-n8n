// Stand-ins for the CRM and the team chat, so the workflows can be tested without any account.
// POST /control {"crmFailures": 2}  makes the next 2 CRM calls answer 503 (-1 = down until told otherwise).
import http from 'node:http';

export function startFake(port) {
  const state = { contacts: [], messages: [], crmFailures: 0, crmCalls: 0 };
  const server = http.createServer(async (req, res) => {
    let body = '';
    for await (const part of req) body += part;
    const data = body ? JSON.parse(body) : {};
    const url = new URL(req.url, 'http://localhost');
    const send = (status, value) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(value));
    };

    if (url.pathname.startsWith('/crm/')) {
      state.crmCalls++;
      if (state.crmFailures !== 0) {
        if (state.crmFailures > 0) state.crmFailures--;
        return send(503, { error: 'CRM is down' });
      }
    }
    if (req.method === 'GET' && url.pathname === '/crm/contacts') {
      const email = url.searchParams.get('email');
      await new Promise(resolve => setTimeout(resolve, 300)); // slow enough for a double click to get past the search
      return send(200, { results: state.contacts.filter(c => c.email === email) });
    }
    if (req.method === 'POST' && url.pathname === '/crm/contacts') {
      if (state.contacts.some(c => c.email === data.email)) return send(409, { error: 'contact already exists' });
      const contact = { id: state.contacts.length + 1, ...data };
      state.contacts.push(contact);
      return send(201, contact);
    }
    if (req.method === 'POST' && url.pathname.startsWith('/chat/')) {
      state.messages.push({ channel: url.pathname.slice('/chat/'.length), text: data.text });
      return send(200, { ok: true });
    }
    if (req.method === 'POST' && url.pathname === '/control') {
      Object.assign(state, data);
      return send(200, { ok: true });
    }
    send(404, { error: 'not found' });
  });
  return new Promise(resolve => server.listen(port, '127.0.0.1', () => resolve({ state, close: () => server.close() })));
}
