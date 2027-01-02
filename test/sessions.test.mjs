import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createHorizonServer, VERSION } from '../server/server.mjs';
import { JsonStore, PgStore, newId } from '../server/store.mjs';

async function start(store) {
  const { server } = await createHorizonServer({
    store, env: { SESSION_SECRET: 'test-secret' },
  });
  await new Promise((r) => server.listen(0, r));
  return { server, base: `http://127.0.0.1:${server.address().port}` };
}

const post = (base, route, body, cookie, ua) => fetch(`${base}${route}`, {
  method: 'POST',
  headers: {
    'content-type': 'application/json',
    ...(cookie ? { cookie } : {}),
    ...(ua ? { 'user-agent': ua } : {}),
  },
  body: JSON.stringify(body || {}),
});
const cookieOf = (res) => res.headers.get('set-cookie').split(';')[0];

test('v0.6 sessions: list devices, revoke one, revoke others, logout revokes', async (t) => {
  assert.equal(VERSION, '0.11.6');
  const dir = await mkdtemp(path.join(os.tmpdir(), 'horizon-sessions-'));
  const store = new JsonStore(path.join(dir, 'horizon.json'));
  await store.init();
  const { server, base } = await start(store);
  t.after(() => server.close());

  let res = await post(base, '/api/setup', {
    email: 'admin@example.com', password: 'long-password-1', displayName: 'Admin',
  }, null, 'DeviceOne/1.0');
  assert.equal(res.status, 201);
  const cookie1 = cookieOf(res);

  res = await post(base, '/api/auth/login', {
    email: 'admin@example.com', password: 'long-password-1',
  }, null, 'DeviceTwo/2.0');
  assert.equal(res.status, 200);
  const cookie2 = cookieOf(res);
  assert.notEqual(cookie1, cookie2);

  res = await fetch(`${base}/api/auth/sessions`, { headers: { cookie: cookie1 } });
  let body = await res.json();
  assert.equal(body.legacyCurrent, false);
  assert.equal(body.sessions.length, 2);
  const current = body.sessions.find((s) => s.current);
  const other = body.sessions.find((s) => !s.current);
  assert.equal(current.userAgent, 'DeviceOne/1.0');
  assert.equal(current.authMethod, 'setup');
  assert.equal(other.userAgent, 'DeviceTwo/2.0');
  assert.ok(current.expiresAt > current.createdAt);

  // Revoking the other device kills only that cookie.
  res = await post(base, `/api/auth/sessions/${other.id}/revoke`, {}, cookie1);
  assert.equal(res.status, 200);
  res = await fetch(`${base}/api/auth/me`, { headers: { cookie: cookie2 } });
  assert.equal(res.status, 401, 'revoked session no longer authenticates');
  res = await fetch(`${base}/api/auth/me`, { headers: { cookie: cookie1 } });
  assert.equal(res.status, 200, 'current session unaffected');

  // Unknown / already-revoked ids are a plain 404.
  res = await post(base, `/api/auth/sessions/${other.id}/revoke`, {}, cookie1);
  assert.equal(res.status, 404);

  // Sign in twice more, then sign out other devices.
  const cookie3 = cookieOf(await post(base, '/api/auth/login', {
    email: 'admin@example.com', password: 'long-password-1',
  }));
  const cookie4 = cookieOf(await post(base, '/api/auth/login', {
    email: 'admin@example.com', password: 'long-password-1',
  }));
  res = await post(base, '/api/auth/sessions/revoke-others', {}, cookie1);
  body = await res.json();
  assert.equal(body.revoked, 2);
  for (const dead of [cookie3, cookie4]) {
    res = await fetch(`${base}/api/auth/me`, { headers: { cookie: dead } });
    assert.equal(res.status, 401);
  }
  res = await fetch(`${base}/api/auth/sessions`, { headers: { cookie: cookie1 } });
  body = await res.json();
  assert.equal(body.sessions.length, 1);
  assert.equal(body.sessions[0].current, true);

  // Changing the password signs out other devices and keeps this one.
  const cookie5 = cookieOf(await post(base, '/api/auth/login', {
    email: 'admin@example.com', password: 'long-password-1',
  }));
  res = await post(base, '/api/auth/change-password', {
    currentPassword: 'long-password-1', newPassword: 'long-password-9',
  }, cookie1);
  assert.equal(res.status, 200);
  const cookie1b = cookieOf(res);
  res = await fetch(`${base}/api/auth/me`, { headers: { cookie: cookie5 } });
  assert.equal(res.status, 401, 'password change revokes other sessions');
  res = await fetch(`${base}/api/auth/me`, { headers: { cookie: cookie1 } });
  assert.equal(res.status, 401, 'old cookie superseded');
  res = await fetch(`${base}/api/auth/me`, { headers: { cookie: cookie1b } });
  assert.equal(res.status, 200, 'fresh session works');

  // Logout revokes the registered session server-side, not just the cookie.
  res = await post(base, '/api/auth/logout', {}, cookie1b);
  assert.equal(res.status, 200);
  res = await fetch(`${base}/api/auth/me`, { headers: { cookie: cookie1b } });
  assert.equal(res.status, 401, 'logged-out cookie cannot be replayed');
});

test('v0.6 sessions: a member cannot revoke another person\'s session', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'horizon-sessions-'));
  const store = new JsonStore(path.join(dir, 'horizon.json'));
  await store.init();
  const { server, base } = await start(store);
  t.after(() => server.close());

  const adminCookie = cookieOf(await post(base, '/api/setup', {
    email: 'admin@example.com', password: 'long-password-1', displayName: 'Admin',
  }));
  let res = await post(base, '/api/horizon/admin/users', {
    email: 'member@example.com', displayName: 'Member',
    role: 'member', password: 'long-password-2',
  }, adminCookie);
  assert.equal(res.status, 201);
  const memberCookie = cookieOf(await post(base, '/api/auth/login', {
    email: 'member@example.com', password: 'long-password-2',
  }));

  res = await fetch(`${base}/api/auth/sessions`, { headers: { cookie: adminCookie } });
  const adminSession = (await res.json()).sessions[0];
  res = await post(base, `/api/auth/sessions/${adminSession.id}/revoke`, {}, memberCookie);
  assert.equal(res.status, 404, 'cross-user revoke is not found, not performed');
  res = await fetch(`${base}/api/auth/me`, { headers: { cookie: adminCookie } });
  assert.equal(res.status, 200);
});

test('v0.6 sessions: PostgreSQL session SQL runs (pg-mem, not a live PG server)', async () => {
  const { newDb } = await import('pg-mem');
  const { Pool } = newDb().adapters.createPg();
  const store = new PgStore(new Pool());
  await store.init();
  const now = new Date();
  const mk = (id) => ({
    id, userId: 'user-1', createdAt: now.toISOString(),
    lastSeenAt: now.toISOString(),
    expiresAt: new Date(now.getTime() + 3600 * 1000).toISOString(),
    ip: '127.0.0.1', userAgent: 'Test/1.0', authMethod: 'password',
  });
  await store.createSession(mk(newId()));
  const second = mk(newId());
  await store.createSession(second);
  assert.equal((await store.listSessions('user-1')).length, 2);
  assert.equal(await store.revokeSession(second.id, 'someone-else'), false);
  assert.equal(await store.revokeUserSessions('user-1', second.id), 1);
  const left = await store.listSessions('user-1');
  assert.equal(left.length, 1);
  assert.equal(left[0].id, second.id);
  await store.touchSession(second.id, new Date(now.getTime() + 1000).toISOString());
  assert.ok((await store.getSession(second.id)).lastSeenAt);
});
