'use strict';

// Try the Payments screen with made-up data: node test/helpers/payments-demo.js
// Real page, routes and rules; synthetic Innovations and QuickBooks; a throwaway LocalDB database.
// It reads no settings and cannot reach a real server. State is lost when it stops.
//   /demo/enter/OL-000001   plays the member of staff keying that payment into Innovations
//   /demo/wrong/OL-000001   the same, but with the wrong date
//   ?as=clerk | manager     on a page sets who you are
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { available, createTestDatabase } = require('./localdb');
const { createDesk, prepareDatabase } = require('./payments-world');
const { createPaymentRoutes } = require('../../lib/qbo-payment-routes');

const PUBLIC = path.join(__dirname, '..', '..', 'public');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.webmanifest': 'application/manifest+json', '.woff2': 'font/woff2' };
const PEOPLE = { manager: ['automation.read', 'automation.manage', 'payments.read', 'payments.capture'], clerk: ['payments.read', 'payments.capture'] };

(async () => {
  if (!available()) throw new Error('This demo needs SQL Server LocalDB.');
  const db = await createTestDatabase();
  const userId = randomUUID();
  await prepareDatabase(db, userId);
  const { world, service } = createDesk(db.pool, { posting: true });
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Barbados' }).format(new Date());
  world.enter({ amount: '100.00', date: today, methodCode: 1, reference: '001238', allocations: [{ invoiceId: 1004, amount: '100.00' }] });
  let person = 'manager';
  const send = (res, value, status = 200) => { res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(value)); };
  const handleApi = async (res, work) => { try { send(res, await work()); } catch (error) { send(res, { error: error.message }, error.statusCode || 500); } };
  const requirePermission = async (req, permission) => { if (!PEOPLE[person].includes(permission)) throw Object.assign(new Error('Forbidden'), { statusCode: 403 }); return { userId }; };
  const readJsonBody = async (req) => { let text = ''; for await (const chunk of req) text += chunk; return JSON.parse(text || '{}'); };
  const route = createPaymentRoutes({ getService: () => service, loadReview: (options) => service.reconcile(options) });

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    if (PEOPLE[url.searchParams.get('as')]) person = url.searchParams.get('as');
    if (await route({ req, res, url, handleApi, readJsonBody, requirePermission })) return;
    if (url.pathname === '/api/auth/me') return send(res, { user: { userId, displayName: `Test ${person}`, email: 'test@example.test', permissions: PEOPLE[person], roles: [] }, edition: { modules: null } });
    if (url.pathname === '/api/health') return send(res, { ok: true, status: 'ok' });
    const demo = /^\/demo\/(enter|wrong)\/(OL-\d+)$/.exec(url.pathname);
    if (demo) return handleApi(res, async () => {
      const row = (await service.queue()).rows.find((r) => r.number === demo[2]);
      if (!row) throw Object.assign(new Error('No such payment.'), { statusCode: 404 });
      return { entered: world.enterFrom((await service.detail(row.key)).receipt, demo[1] === 'wrong' ? { date: '2026-01-02' } : {}).id };
    });
    if (url.pathname.startsWith('/api/')) return send(res, { error: 'Not part of this demo.' }, 404);
    const file = path.normalize(path.join(PUBLIC, ['/', '/modules/payments', '/modules/automation'].includes(url.pathname) ? 'automation.html' : url.pathname));
    if (!file.startsWith(PUBLIC + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
    fs.createReadStream(file).pipe(res);
  });
  const port = Number(process.env.PORT || 8095);
  server.listen(port, '127.0.0.1', () => console.log(`Payments demo: http://localhost:${port}/modules/payments`));
  const stop = async () => { server.close(); await db.drop().catch(() => {}); process.exit(0); };
  process.on('SIGINT', stop); process.on('SIGTERM', stop);
})().catch((error) => { console.error(error.message); process.exit(1); });
