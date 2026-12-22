// A small web server that only this computer can reach.

import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { InputError } from './settings.js';

const FILES = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
  '/style.css': ['style.css', 'text/css; charset=utf-8'],
};
const HEADERS = {
  'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'cache-control': 'no-store',
  'content-security-policy': "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self' https://site.api.espn.com; img-src 'self' https://a.espncdn.com data:; base-uri 'none'; form-action 'none'; frame-ancestors 'self'",
};

async function readBody(req) {
  let text = '';
  for await (const chunk of req) {
    text += chunk;
    if (text.length > 10_000) throw new InputError('Too much data.');
  }
  try { return JSON.parse(text || '{}') ?? {}; } catch { throw new InputError('Unreadable request.'); }
}

export function createApp(engine, publicDir) {
  return createServer(async (req, res) => {
    const send = (status, body, type = 'application/json; charset=utf-8') => {
      res.writeHead(status, { ...HEADERS, 'content-type': type });
      res.end(type.startsWith('application/json') ? JSON.stringify(body) : body);
    };
    try {
      // Other websites must not be able to read from or write to this app through the browser.
      const host = (req.headers.host ?? '').replace(/:\d+$/, '');
      if (host !== 'localhost' && host !== '127.0.0.1') return send(403, { error: 'Forbidden' });
      const { pathname } = new URL(req.url, 'http://localhost');

      if (req.method === 'POST') {
        const origin = req.headers.origin;
        const json = (req.headers['content-type'] ?? '').startsWith('application/json');
        if (!json || (origin && origin !== `http://${req.headers.host}`)) return send(403, { error: 'Forbidden' });
        const body = await readBody(req);
        if (pathname === '/api/bookmaker') await engine.setBookmaker(String(body.name ?? ''));
        else if (pathname === '/api/manual') await engine.setManual(String(body.id ?? ''), body.odds ?? null);
        else return send(404, { error: 'Not found' });
        return send(200, { ok: true });
      }
      if (req.method !== 'GET') return send(405, { error: 'Not allowed' });

      if (FILES[pathname]) {
        const [file, type] = FILES[pathname];
        return send(200, await readFile(new URL(file, publicDir)), type);
      }
      if (pathname === '/api/ping') return send(200, { app: 'football-predictions' });
      if (pathname === '/api/matches') return send(200, await engine.list());
      const m = /^\/api\/match\/([\w.]+)\/(\d+)$/.exec(pathname);
      if (m) {
        const d = await engine.detail(m[1], m[2]);
        return d ? send(200, d) : send(404, { error: 'This match is no longer listed.' });
      }
      return send(404, { error: 'Not found' });
    } catch (e) {
      if (e instanceof InputError) return send(400, { error: e.message });
      console.error('Error:', e.message);
      return send(502, { error: `The data could not be loaded: ${e.message}` });
    }
  });
}
