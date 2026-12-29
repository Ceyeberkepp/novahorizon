import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { createServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createHorizonServer, totpCode, VERSION } from '../server/server.mjs';
import { JsonStore, PgStore, newId } from '../server/store.mjs';

async function start(options) {
  const { server, store } = await createHorizonServer(options);
  await new Promise((r) => server.listen(0, r));
  return { server, store, base: `http://127.0.0.1:${server.address().port}` };
}

test('own-instance flow: setup once, login, tiles honest, terms, about version', async (t) => {
  // A real configured suite app with a health endpoint.
  const appServer = createServer((req, res) => {
    res.writeHead(req.url === '/api/health' ? 200 : 404, { 'content-type': 'application/json' });
    res.end('{"ok":true}');
  });
  await new Promise((r) => appServer.listen(0, r));
  t.after(() => appServer.close());
  const horusUrl = `http://127.0.0.1:${appServer.address().port}`;

  const dir = await mkdtemp(path.join(os.tmpdir(), 'horizon-'));
  const store = new JsonStore(path.join(dir, 'horizon.json'));
  await store.init();
  const { server, base } = await start({
    store,
    env: { SESSION_SECRET: 'test-secret', HORIZON_APP_HORUS_URL: horusUrl },
  });
  t.after(() => server.close());

  let res = await fetch(`${base}/api/auth/config`);
  let body = await res.json();
  assert.equal(body.setupRequired, true);
  assert.equal(body.externalOidc.configured, false);

  res = await fetch(`${base}/api/horizon/home`);
  assert.equal(res.status, 401);

  res = await fetch(`${base}/api/setup`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: 'admin@example.com', password: 'long-password-1', displayName: 'Admin' }),
  });
  assert.equal(res.status, 201);
  const cookie = res.headers.get('set-cookie').split(';')[0];

  // Setup closes permanently after the first administrator.
  res = await fetch(`${base}/api/setup`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: 'second@example.com', password: 'long-password-2', displayName: 'Second' }),
  });
  assert.equal(res.status, 409);

  res = await fetch(`${base}/api/horizon/home`, { headers: { cookie } });
  body = await res.json();
  assert.equal(body.tagline, 'Endless solutions. Endless support.');
  const horus = body.tiles.find((x) => x.kind === 'horus');
  assert.equal(horus.status, 'online');
  const mail = body.tiles.find((x) => x.kind === 'novamail');
  assert.equal(mail.status, 'not-configured');
  assert.equal(mail.launchable, false);
  assert.equal(body.termsAccepted, false);
  assert.ok(!JSON.stringify(body).includes(VERSION), 'no version on dashboard payload');

  res = await fetch(`${base}/api/horizon/apps/novamail/launch`, { method: 'POST', headers: { cookie } });
  assert.equal(res.status, 501);
  res = await fetch(`${base}/api/horizon/apps/horus/launch`, { method: 'POST', headers: { cookie } });
  body = await res.json();
  assert.equal(body.url, horusUrl);

  res = await fetch(`${base}/api/terms/current`, { headers: { cookie } });
  const terms = await res.json();
  assert.match(terms.body, /all available\s+legal remedies/);
  res = await fetch(`${base}/api/terms/accept`, {
    method: 'POST', headers: { cookie, 'content-type': 'application/json' },
    body: JSON.stringify({ version: terms.version }),
  });
  assert.equal(res.status, 200);

  res = await fetch(`${base}/api/horizon/about`, { headers: { cookie } });
  body = await res.json();
  assert.equal(body.version, VERSION);

  // TOTP enroll + confirm + login requires the code.
  res = await fetch(`${base}/api/auth/totp/enroll`, {
    method: 'POST', headers: { cookie, 'content-type': 'application/json' },
    body: JSON.stringify({ password: 'long-password-1' }),
  });
  const { secret } = await res.json();
  res = await fetch(`${base}/api/auth/totp/confirm`, {
    method: 'POST', headers: { cookie, 'content-type': 'application/json' },
    body: JSON.stringify({ code: totpCode(secret) }),
  });
  assert.equal(res.status, 200);
  res = await fetch(`${base}/api/auth/login`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: 'admin@example.com', password: 'long-password-1' }),
  });
  body = await res.json();
  assert.equal(body.code, 'totp_required');
  res = await fetch(`${base}/api/auth/login`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: 'admin@example.com', password: 'long-password-1', totpCode: totpCode(secret) }),
  });
  assert.equal(res.status, 200);

  res = await fetch(`${base}/api/novagate/status`, { headers: { cookie } });
  body = await res.json();
  assert.equal(body.configured, false);

  res = await fetch(`${base}/horizon`, { redirect: 'manual' });
  assert.equal(res.status, 302);
  assert.equal(res.headers.get('location'), '/');
});

test('PostgreSQL store runs its real SQL (pg-mem engine, not a live PG server)', async () => {
  const { newDb } = await import('pg-mem');
  const db = newDb();
  const { Pool } = db.adapters.createPg();
  const store = new PgStore(new Pool());
  await store.init();
  assert.equal(await store.countUsers(), 0);
  const user = await store.createUser({
    id: newId(), email: 'pg@example.com', username: 'pg',
    displayName: 'PG Admin', role: 'admin', passwordHash: 'scrypt:x:y',
    emailVerified: true, createdAt: new Date().toISOString(),
  });
  assert.equal(user.email, 'pg@example.com');
  const found = await store.getUserByLogin('PG@example.com');
  assert.equal(found.id, user.id);
  await store.updateUser(user.id, { termsVersion: '2026-12-29', totpEnabled: true });
  const updated = await store.getUserById(user.id);
  assert.equal(updated.termsVersion, '2026-12-29');
  assert.equal(updated.totpEnabled, true);
  await store.addActivity({
    id: newId(), userId: user.id, kind: 'login', title: 'Signed in', detail: '',
  });
  const activity = await store.listActivity(10);
  assert.equal(activity[0].title, 'Signed in');
});
