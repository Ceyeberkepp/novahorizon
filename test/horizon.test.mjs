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

test('admin full setup: suite apps + workspace persist, people managed, member confined', async (t) => {
  const appServer = createServer((req, res) => {
    res.writeHead(req.url === '/healthz' ? 200 : 404, { 'content-type': 'application/json' });
    res.end('{"ok":true}');
  });
  await new Promise((r) => appServer.listen(0, r));
  t.after(() => appServer.close());
  const crmUrl = `http://127.0.0.1:${appServer.address().port}`;

  const dir = await mkdtemp(path.join(os.tmpdir(), 'horizon-admin-'));
  const store = new JsonStore(path.join(dir, 'horizon.json'));
  await store.init();
  const { server, base } = await start({ store, env: { SESSION_SECRET: 'test-secret' } });
  t.after(() => server.close());
  const json = (method, cookie, body) => ({
    method, headers: { cookie, 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

  let res = await fetch(`${base}/api/setup`, json('POST', '', {
    email: 'admin@example.com', password: 'long-password-1', displayName: 'Admin',
  }));
  assert.equal(res.status, 201);
  const adminCookie = res.headers.get('set-cookie').split(';')[0];

  // No apps configured yet: admin gets a finish-setup attention item.
  res = await fetch(`${base}/api/horizon/home`, { headers: { cookie: adminCookie } });
  let body = await res.json();
  assert.ok(body.needsAttention.some((x) => x.title === 'Finish suite setup'));
  assert.ok(!JSON.stringify(body).includes(VERSION), 'still no version on dashboard');

  // Configure CRM in Settings (persisted) with a custom health path.
  res = await fetch(`${base}/api/horizon/admin/apps`, json('PUT', adminCookie, {
    apps: { nexuscrm: { url: crmUrl, health: '/healthz' }, novamail: { url: 'not a url' } },
  }));
  assert.equal(res.status, 400, 'invalid URL rejected, nothing saved');
  res = await fetch(`${base}/api/horizon/admin/apps`, json('PUT', adminCookie, {
    apps: { nexuscrm: { url: crmUrl, health: '/healthz' } },
  }));
  assert.equal(res.status, 200);
  res = await fetch(`${base}/api/horizon/admin/workspace`, json('PUT', adminCookie, {
    workspaceName: 'Acme',
  }));
  assert.equal(res.status, 200);

  res = await fetch(`${base}/api/horizon/home`, { headers: { cookie: adminCookie } });
  body = await res.json();
  assert.equal(body.workspaceName, 'Acme');
  assert.equal(body.tiles.find((x) => x.kind === 'nexuscrm').status, 'online');
  assert.ok(!body.needsAttention.some((x) => x.title === 'Finish suite setup'));

  // Persisted across a fresh store read of the same file.
  const reopened = new JsonStore(path.join(dir, 'horizon.json'));
  await reopened.init();
  assert.equal((await reopened.getSetting('suiteApps')).nexuscrm.url, crmUrl);
  assert.equal(await reopened.getSetting('workspaceName'), 'Acme');

  // Add a member; member cannot read or change admin setup.
  res = await fetch(`${base}/api/horizon/admin/users`, json('POST', adminCookie, {
    email: 'member@example.com', displayName: 'Member', role: 'member',
    password: 'temporary-pass-1',
  }));
  assert.equal(res.status, 201);
  const member = (await res.json()).user;
  assert.equal(member.mustChangePassword, true);
  res = await fetch(`${base}/api/auth/login`, json('POST', '', {
    email: 'member@example.com', password: 'temporary-pass-1',
  }));
  assert.equal(res.status, 200);
  const memberCookie = res.headers.get('set-cookie').split(';')[0];
  res = await fetch(`${base}/api/horizon/admin/config`, { headers: { cookie: memberCookie } });
  assert.equal(res.status, 403);
  res = await fetch(`${base}/api/horizon/admin/apps`, json('PUT', memberCookie, { apps: {} }));
  assert.equal(res.status, 403);

  // Admin issues a one-time reset link; it really resets the password.
  res = await fetch(`${base}/api/horizon/admin/users/${member.id}/reset-link`,
    json('POST', adminCookie, {}));
  assert.equal(res.status, 200);
  const { resetPath } = await res.json();
  const token = new URL(resetPath, base).searchParams.get('resetToken');
  assert.ok(token);
  res = await fetch(`${base}/api/auth/reset-password`, json('POST', '', {
    token, newPassword: 'member-new-pass-1',
  }));
  assert.equal(res.status, 200);
  res = await fetch(`${base}/api/auth/reset-password`, json('POST', '', {
    token, newPassword: 'member-new-pass-2',
  }));
  assert.equal(res.status, 400, 'reset link is single-use');

  // Disable signs the member out and blocks login; enable restores it.
  res = await fetch(`${base}/api/horizon/admin/users/${member.id}/disabled`,
    json('POST', adminCookie, { disabled: true }));
  assert.equal(res.status, 200);
  res = await fetch(`${base}/api/horizon/home`, { headers: { cookie: memberCookie } });
  assert.equal(res.status, 401);
  res = await fetch(`${base}/api/auth/login`, json('POST', '', {
    email: 'member@example.com', password: 'member-new-pass-1',
  }));
  assert.equal(res.status, 401);
  res = await fetch(`${base}/api/horizon/admin/users/${member.id}/disabled`,
    json('POST', adminCookie, { disabled: false }));
  assert.equal(res.status, 200);
  res = await fetch(`${base}/api/auth/login`, json('POST', '', {
    email: 'member@example.com', password: 'member-new-pass-1',
  }));
  assert.equal(res.status, 200);

  // Admin cannot disable themselves.
  res = await fetch(`${base}/api/horizon/admin/config`, { headers: { cookie: adminCookie } });
  const admin = (await res.json()).users.find((u) => u.role === 'admin');
  res = await fetch(`${base}/api/horizon/admin/users/${admin.id}/disabled`,
    json('POST', adminCookie, { disabled: true }));
  assert.equal(res.status, 400);
});

test('PostgreSQL settings, token lookup and disabled run real SQL (pg-mem)', async () => {
  const { newDb } = await import('pg-mem');
  const db = newDb();
  const { Pool } = db.adapters.createPg();
  const store = new PgStore(new Pool());
  await store.init();
  await store.setSetting('suiteApps', { horus: { url: 'https://horus.example.com', health: '/api/health' } });
  await store.setSetting('suiteApps', { horus: { url: 'https://horus2.example.com', health: '/healthz' } });
  assert.equal((await store.getSetting('suiteApps')).horus.url, 'https://horus2.example.com');
  const user = await store.createUser({
    id: newId(), email: 'pg2@example.com', username: 'pg2',
    displayName: 'PG Two', role: 'member', passwordHash: 'scrypt:x:y',
    resetTokenHash: 'hash-abc', createdAt: new Date().toISOString(),
  });
  assert.equal(user.disabled, false);
  assert.equal((await store.getUserByTokenHash('reset', 'hash-abc')).id, user.id);
  assert.equal(await store.getUserByTokenHash('verify', 'hash-abc'), null);
  await store.updateUser(user.id, { disabled: true });
  assert.equal((await store.getUserById(user.id)).disabled, true);
  assert.equal((await store.listUsers()).length, 1);
});

test('v0.3 suite integration: deep probes, cache, SSO launch, NovaCloud link', async (t) => {
  let healthHits = 0;
  const appServer = createServer((req, res) => {
    healthHits += 1;
    res.writeHead(200, { 'content-type': 'application/json' });
    if (req.url === '/crm-health') {
      res.end(JSON.stringify({ ok: false, status: 'degraded', version: '1.2.3' }));
    } else {
      res.end(JSON.stringify({ ok: true, status: 'healthy', version: '9.9.9' }));
    }
  });
  await new Promise((r) => appServer.listen(0, r));
  t.after(() => appServer.close());
  const appUrl = `http://127.0.0.1:${appServer.address().port}`;

  const dir = await mkdtemp(path.join(os.tmpdir(), 'horizon-'));
  const store = new JsonStore(path.join(dir, 'horizon.json'));
  await store.init();
  const { server, base } = await start({
    store,
    env: {
      SESSION_SECRET: 'test-secret',
      HORIZON_APP_HORUS_URL: appUrl,
      HORIZON_APP_NEXUSCRM_URL: appUrl,
      HORIZON_APP_NEXUSCRM_HEALTH: '/crm-health',
      NOVACLOUD_URL: 'http://127.0.0.1:1',
      NOVAGATE_ISSUER: 'http://127.0.0.1:2',
      NOVAGATE_CLIENT_ID: 'nova-horizon',
    },
  });
  t.after(() => server.close());

  let res = await fetch(`${base}/api/setup`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: 'admin@example.com', password: 'long-password-1', displayName: 'Admin' }),
  });
  assert.equal(res.status, 201);
  const cookie = res.headers.get('set-cookie').split(';')[0];

  res = await fetch(`${base}/api/horizon/home`, { headers: { cookie } });
  let body = await res.json();
  const horus = body.tiles.find((x) => x.kind === 'horus');
  assert.equal(horus.status, 'online');
  assert.equal(typeof horus.latencyMs, 'number');
  assert.equal(horus.appVersion, '9.9.9');
  assert.match(horus.detail, /Online/);
  const crm = body.tiles.find((x) => x.kind === 'nexuscrm');
  assert.equal(crm.status, 'degraded');
  assert.equal(crm.appVersion, '1.2.3');
  assert.equal(body.infrastructure.configured, true);
  assert.equal(body.infrastructure.reachable, false);
  assert.ok(body.needsAttention.some((x) => x.title === 'NovaCloud needs attention'));
  assert.ok(body.needsAttention.some((x) => x.title === 'Finish SSO launch setup'));
  assert.ok(body.suiteHealth.some((x) => x.label === 'SSO launch' && x.value.startsWith('0 of 2')));
  assert.ok(!JSON.stringify(body.tiles.map((x) => x.detail)).includes(VERSION));

  // Probe cache: second load does not re-hit suite apps; refresh does.
  const hitsAfterFirst = healthHits;
  await fetch(`${base}/api/horizon/home`, { headers: { cookie } });
  assert.equal(healthHits, hitsAfterFirst);
  await fetch(`${base}/api/horizon/home?refresh=1`, { headers: { cookie } });
  assert.ok(healthHits > hitsAfterFirst);

  // SSO launch config: saved in Settings, launch deep-links to the
  // app's own NovaGate login start; Horizon mints no tokens.
  res = await fetch(`${base}/api/horizon/admin/apps`, {
    method: 'PUT', headers: { cookie, 'content-type': 'application/json' },
    body: JSON.stringify({ apps: { horus: { url: appUrl, health: '/api/health', launchPath: '/auth/novagate', sso: true } } }),
  });
  assert.equal(res.status, 200);
  res = await fetch(`${base}/api/horizon/apps/horus/launch`, { method: 'POST', headers: { cookie } });
  body = await res.json();
  assert.equal(body.mode, 'sso');
  assert.equal(body.url, `${appUrl}/auth/novagate`);

  // Direct launch stays honest when no SSO path is configured.
  res = await fetch(`${base}/api/horizon/apps/nexuscrm/launch`, { method: 'POST', headers: { cookie } });
  body = await res.json();
  assert.equal(body.mode, 'direct');
  assert.equal(body.url, appUrl);

  // Launch paths cannot escape the app origin.
  res = await fetch(`${base}/api/horizon/admin/apps`, {
    method: 'PUT', headers: { cookie, 'content-type': 'application/json' },
    body: JSON.stringify({ apps: { horus: { url: appUrl, health: '/api/health', launchPath: '//evil.example.com/x', sso: true } } }),
  });
  assert.equal(res.status, 400);
});

test('v0.4 deep status: app attention/metrics, NovaCloud summary, token never exposed', async (t) => {
  const seenAuth = [];
  const appServer = createServer((req, res) => {
    seenAuth.push([req.url, req.headers.authorization || null]);
    res.writeHead(200, { 'content-type': 'application/json' });
    if (req.url === '/api/horizon/status') {
      res.end(JSON.stringify({ attention: 3, metrics: { endpoints: 42, alerts: 3, note: 'x'.repeat(200) } }));
    } else if (req.url === '/api/horizon/infra-summary') {
      res.end(JSON.stringify({ ok: true, hosts: 2, hostsOnline: 1, vms: 5, containers: 7, networks: 3, volumes: 4, tenants: 2, attention: 0 }));
    } else {
      res.end('{"ok":true,"version":"9.9.9"}');
    }
  });
  await new Promise((r) => appServer.listen(0, r));
  t.after(() => appServer.close());
  const appUrl = `http://127.0.0.1:${appServer.address().port}`;

  const dir = await mkdtemp(path.join(os.tmpdir(), 'horizon-'));
  const store = new JsonStore(path.join(dir, 'horizon.json'));
  await store.init();
  const { server, base } = await start({
    store,
    env: {
      SESSION_SECRET: 'test-secret',
      HORIZON_APP_HORUS_URL: appUrl,
      HORIZON_APP_HORUS_STATUS_PATH: '/api/horizon/status',
      HORIZON_APP_HORUS_STATUS_TOKEN: 'horus-status-secret',
      NOVACLOUD_URL: appUrl,
      NOVACLOUD_STATUS_TOKEN: 'novacloud-summary-secret',
    },
  });
  t.after(() => server.close());

  let res = await fetch(`${base}/api/setup`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: 'admin@example.com', password: 'long-password-1', displayName: 'Admin' }),
  });
  assert.equal(res.status, 201);
  const cookie = res.headers.get('set-cookie').split(';')[0];

  res = await fetch(`${base}/api/horizon/home?refresh=1`, { headers: { cookie } });
  const body = await res.json();
  const horus = body.tiles.find((x) => x.kind === 'horus');
  assert.equal(horus.status, 'online');
  assert.equal(horus.attention, 3);
  assert.equal(horus.metrics.endpoints, 42);
  assert.equal(horus.metrics.note.length, 60); // bounded
  assert.ok(body.needsAttention.some((x) => /Cyverax Horus Shield reports 3/.test(x.title)));
  assert.equal(body.infrastructure.summary.vms, 5);
  assert.equal(body.infrastructure.summary.containers, 7);
  assert.ok(body.suiteHealth.some((x) => x.label === 'NovaCloud infrastructure' && /5 VMs/.test(x.value)));
  assert.ok(seenAuth.some(([url, auth]) => url === '/api/horizon/status' && auth === 'Bearer horus-status-secret'));
  assert.ok(seenAuth.some(([url, auth]) => url === '/api/horizon/infra-summary' && auth === 'Bearer novacloud-summary-secret'));
  assert.ok(!JSON.stringify(body).includes('horus-status-secret'));
  assert.ok(!JSON.stringify(body).includes('novacloud-summary-secret'));

  // Admin config reports token presence only, and statusPath persists.
  res = await fetch(`${base}/api/horizon/admin/config`, { headers: { cookie } });
  const cfg = await res.json();
  const horusCfg = cfg.apps.find((a) => a.kind === 'horus');
  assert.equal(horusCfg.statusPath, '/api/horizon/status');
  assert.equal(horusCfg.statusTokenConfigured, true);
  assert.ok(!JSON.stringify(cfg).includes('horus-status-secret'));

  res = await fetch(`${base}/api/horizon/admin/apps`, {
    method: 'PUT', headers: { cookie, 'content-type': 'application/json' },
    body: JSON.stringify({ apps: { horus: { url: appUrl, health: '/api/health', statusPath: 'https://evil.example/x' } } }),
  });
  assert.equal(res.status, 400);
  assert.equal(VERSION, '0.11.6');
});
