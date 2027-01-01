import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mkdtemp as mkdtempAsync } from 'node:fs/promises';
import { createServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createHorizonServer, totpCode, VERSION } from '../server/server.mjs';
import { JsonStore } from '../server/store.mjs';

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');

async function start(options) {
  const { server, store } = await createHorizonServer(options);
  await new Promise((r) => server.listen(0, r));
  return { server, store, base: `http://127.0.0.1:${server.address().port}` };
}
const json = (cookie, body) => ({
  method: 'POST',
  headers: { cookie, 'content-type': 'application/json' },
  body: JSON.stringify(body || {}),
});

test('v0.10 polish: workspaces, app access, QR, calendar, integrations, preferences', async (t) => {
  assert.equal(VERSION, '0.10.4');
  const appServer = createServer((req, res) => {
    res.writeHead(req.url === '/api/health' ? 200 : 404, { 'content-type': 'application/json' });
    res.end('{"ok":true}');
  });
  await new Promise((r) => appServer.listen(0, r));
  t.after(() => appServer.close());
  const horusUrl = `http://127.0.0.1:${appServer.address().port}`;

  const dir = await mkdtempAsync(path.join(os.tmpdir(), 'horizon-polish-'));
  const store = new JsonStore(path.join(dir, 'horizon.json'));
  await store.init();
  const { server, base } = await start({
    store,
    env: { SESSION_SECRET: 'test-secret', HORIZON_APP_HORUS_URL: horusUrl },
  });
  t.after(() => server.close());

  let res = await fetch(`${base}/api/setup`, json('', {
    email: 'admin@example.com', password: 'long-password-1', displayName: 'Admin',
  }));
  assert.equal(res.status, 201);
  const adminCookie = res.headers.get('set-cookie').split(';')[0];

  // Default workspace migrates in; preferences default sane.
  res = await fetch(`${base}/api/horizon/home`, { headers: { cookie: adminCookie } });
  let body = await res.json();
  assert.equal(body.workspaces.length, 1);
  assert.equal(body.activeWorkspaceId, body.workspaces[0].id);
  assert.equal(body.preferences.sidebarCollapsed, false);
  assert.ok(body.tiles.some((x) => x.kind === 'horus'));

  // Create a second workspace with Horus off at workspace level.
  res = await fetch(`${base}/api/horizon/admin/workspaces`, json(adminCookie, {
    name: 'Client Acme', description: 'Acme team', appAccess: { horus: false },
  }));
  assert.equal(res.status, 201);
  body = await res.json();
  const acme = body.workspace;
  assert.equal(acme.appAccess.horus, false);

  // Duplicate name rejected.
  res = await fetch(`${base}/api/horizon/admin/workspaces`, json(adminCookie, { name: 'client acme' }));
  assert.equal(res.status, 409);

  // Switch to it: Horus tile gone, launch forbidden.
  res = await fetch(`${base}/api/horizon/workspaces/active`, json(adminCookie, { workspaceId: acme.id }));
  assert.equal(res.status, 200);
  res = await fetch(`${base}/api/horizon/home`, { headers: { cookie: adminCookie } });
  body = await res.json();
  assert.equal(body.workspaceName, 'Client Acme');
  assert.ok(!body.tiles.some((x) => x.kind === 'horus'));
  assert.ok(body.disabledApps.some((x) => x.kind === 'horus'));
  res = await fetch(`${base}/api/horizon/apps/horus/launch`, json(adminCookie));
  assert.equal(res.status, 403);

  // Per-user override turns Horus back on for the admin only.
  const adminId = body.user.id;
  res = await fetch(`${base}/api/horizon/admin/workspaces/${acme.id}`, {
    method: 'PUT',
    headers: { cookie: adminCookie, 'content-type': 'application/json' },
    body: JSON.stringify({ userAppAccess: { [adminId]: { horus: true } } }),
  });
  assert.equal(res.status, 200);
  res = await fetch(`${base}/api/horizon/home`, { headers: { cookie: adminCookie } });
  body = await res.json();
  assert.ok(body.tiles.some((x) => x.kind === 'horus' && x.status === 'online'));
  res = await fetch(`${base}/api/horizon/apps/horus/launch`, json(adminCookie));
  assert.equal(res.status, 200);

  // Member added, not in Acme: cannot switch, sees only default workspace.
  res = await fetch(`${base}/api/horizon/admin/users`, json(adminCookie, {
    email: 'member@example.com', displayName: 'Member', role: 'member',
    password: 'temporary-pass-1',
  }));
  assert.equal(res.status, 201);
  const memberId = (await res.json()).user.id;
  res = await fetch(`${base}/api/auth/login`, json('', {
    email: 'member@example.com', password: 'temporary-pass-1',
  }));
  const memberCookie = res.headers.get('set-cookie').split(';')[0];
  res = await fetch(`${base}/api/horizon/workspaces/active`, json(memberCookie, { workspaceId: acme.id }));
  assert.equal(res.status, 403);
  res = await fetch(`${base}/api/horizon/home`, { headers: { cookie: memberCookie } });
  body = await res.json();
  assert.ok(!body.workspaces.some((w) => w.id === acme.id));
  // Members cannot create workspaces or test integrations.
  res = await fetch(`${base}/api/horizon/admin/workspaces`, json(memberCookie, { name: 'Nope' }));
  assert.equal(res.status, 403);
  res = await fetch(`${base}/api/horizon/admin/apps/horus/test`, json(memberCookie));
  assert.equal(res.status, 403);

  // Admin adds member to Acme with Horus off per-person.
  res = await fetch(`${base}/api/horizon/admin/workspaces/${acme.id}`, {
    method: 'PUT',
    headers: { cookie: adminCookie, 'content-type': 'application/json' },
    body: JSON.stringify({
      memberIds: [adminId, memberId],
      appAccess: { horus: true },
      userAppAccess: { [memberId]: { horus: false } },
    }),
  });
  assert.equal(res.status, 200);
  res = await fetch(`${base}/api/horizon/workspaces/active`, json(memberCookie, { workspaceId: acme.id }));
  assert.equal(res.status, 200);
  res = await fetch(`${base}/api/horizon/home`, { headers: { cookie: memberCookie } });
  body = await res.json();
  assert.ok(!body.tiles.some((x) => x.kind === 'horus'), 'per-user off wins');
  res = await fetch(`${base}/api/horizon/apps/horus/launch`, json(memberCookie));
  assert.equal(res.status, 403);

  // Calendar: create in active workspace, list, member cannot delete admin event.
  res = await fetch(`${base}/api/horizon/calendar/events`, json(adminCookie, {
    title: 'Acme review', start: '2027-01-05T15:00:00.000Z',
    end: '2027-01-05T16:00:00.000Z', notes: 'Quarterly',
  }));
  assert.equal(res.status, 201);
  const eventId = (await res.json()).event.id;
  res = await fetch(`${base}/api/horizon/calendar`, { headers: { cookie: memberCookie } });
  body = await res.json();
  assert.equal(body.events.length, 1);
  assert.equal(body.events[0].title, 'Acme review');
  res = await fetch(`${base}/api/horizon/calendar/events/${eventId}`, {
    method: 'DELETE', headers: { cookie: memberCookie },
  });
  assert.equal(res.status, 403);
  res = await fetch(`${base}/api/horizon/calendar/events`, json(adminCookie, {
    title: 'Bad', start: 'not-a-date',
  }));
  assert.equal(res.status, 400);
  // Calendar edit (v0.10.2): member cannot edit admin event; admin can;
  // invalid range refused; edit persists in list.
  res = await fetch(`${base}/api/horizon/calendar/events/${eventId}`, {
    method: 'PATCH',
    headers: { cookie: memberCookie, 'content-type': 'application/json' },
    body: JSON.stringify({ title: 'Hijack' }),
  });
  assert.equal(res.status, 403);
  res = await fetch(`${base}/api/horizon/calendar/events/${eventId}`, {
    method: 'PATCH',
    headers: { cookie: adminCookie, 'content-type': 'application/json' },
    body: JSON.stringify({ title: 'Acme review moved', end: '2027-01-05T14:00:00.000Z' }),
  });
  assert.equal(res.status, 400);
  res = await fetch(`${base}/api/horizon/calendar/events/${eventId}`, {
    method: 'PATCH',
    headers: { cookie: adminCookie, 'content-type': 'application/json' },
    body: JSON.stringify({
      title: 'Acme review moved', start: '2027-01-06T15:00:00.000Z',
      end: '2027-01-06T16:30:00.000Z', notes: 'Rescheduled',
    }),
  });
  assert.equal(res.status, 200);
  body = await res.json();
  assert.equal(body.event.title, 'Acme review moved');
  assert.equal(body.event.notes, 'Rescheduled');
  assert.ok(body.event.updatedAt);
  res = await fetch(`${base}/api/horizon/calendar`, { headers: { cookie: memberCookie } });
  body = await res.json();
  assert.equal(body.events[0].title, 'Acme review moved');
  res = await fetch(`${base}/api/horizon/calendar/events/nope`, {
    method: 'PATCH',
    headers: { cookie: adminCookie, 'content-type': 'application/json' },
    body: JSON.stringify({ title: 'x' }),
  });
  assert.equal(res.status, 404);

  // Integrations: honest status + next step + live test.
  res = await fetch(`${base}/api/horizon/integrations`, { headers: { cookie: adminCookie } });
  body = await res.json();
  const horusInt = body.integrations.find((x) => x.kind === 'horus');
  assert.equal(horusInt.status, 'online');
  assert.match(horusInt.nextStep, /SSO|Online/);
  assert.ok(body.platform.some((x) => x.kind === 'novacloud'));
  assert.ok(body.platform.some((x) => x.kind === 'mail'));
  res = await fetch(`${base}/api/horizon/admin/apps/horus/test`, json(adminCookie));
  assert.equal(res.status, 200);
  assert.equal((await res.json()).integration.status, 'online');

  // Preferences + profile persist and validate.
  res = await fetch(`${base}/api/horizon/preferences`, {
    method: 'PUT',
    headers: { cookie: adminCookie, 'content-type': 'application/json' },
    body: JSON.stringify({
      theme: 'dark', density: 'compact', sidebarCollapsed: true,
      landingTab: 'calendar', timezone: 'America/New_York', reduceMotion: true,
    }),
  });
  body = await res.json();
  assert.equal(body.preferences.theme, 'dark');
  assert.equal(body.preferences.sidebarCollapsed, true);
  res = await fetch(`${base}/api/horizon/preferences`, {
    method: 'PUT',
    headers: { cookie: adminCookie, 'content-type': 'application/json' },
    body: JSON.stringify({ timezone: 'Not/AZone' }),
  });
  assert.equal(res.status, 400);
  res = await fetch(`${base}/api/auth/profile`, {
    method: 'PUT',
    headers: { cookie: adminCookie, 'content-type': 'application/json' },
    body: JSON.stringify({ displayName: 'Gustavo Admin' }),
  });
  assert.equal((await res.json()).user.displayName, 'Gustavo Admin');

  // 2FA enroll returns a real QR SVG + otpauth URL + manual secret.
  res = await fetch(`${base}/api/auth/totp/enroll`, json(adminCookie, { password: 'long-password-1' }));
  body = await res.json();
  assert.ok(body.secret.length >= 26);
  assert.match(body.otpauthUrl, /^otpauth:\/\/totp\/Nova%20Horizon%3Aadmin%40example\.com\?secret=/);
  assert.match(body.qrSvg, /<svg/);
  assert.match(body.qrSvg, /<path/);
  res = await fetch(`${base}/api/auth/totp/confirm`, json(adminCookie, { code: totpCode(body.secret) }));
  assert.equal(res.status, 200);

  // People roles (v0.10.3): promote/demote in Settings > People.
  // Member cannot change roles; invalid role and self-change refused;
  // same role is an unchanged no-op; a real change signs them out.
  res = await fetch(`${base}/api/horizon/admin/users/${memberId}/role`,
    json(memberCookie, { role: 'admin' }));
  assert.equal(res.status, 403);
  res = await fetch(`${base}/api/horizon/admin/users/${memberId}/role`,
    json(adminCookie, { role: 'owner' }));
  assert.equal(res.status, 400);
  res = await fetch(`${base}/api/horizon/admin/users/${adminId}/role`,
    json(adminCookie, { role: 'member' }));
  assert.equal(res.status, 400);
  res = await fetch(`${base}/api/horizon/admin/users/${memberId}/role`,
    json(adminCookie, { role: 'member' }));
  assert.equal(res.status, 200);
  assert.equal((await res.json()).unchanged, true);
  res = await fetch(`${base}/api/horizon/admin/users/nope/role`,
    json(adminCookie, { role: 'admin' }));
  assert.equal(res.status, 404);
  res = await fetch(`${base}/api/horizon/admin/users/${memberId}/role`,
    json(adminCookie, { role: 'admin' }));
  assert.equal(res.status, 200);
  assert.equal((await res.json()).user.role, 'admin');
  // Promoted person's old session is revoked; fresh login is admin.
  res = await fetch(`${base}/api/horizon/home`, { headers: { cookie: memberCookie } });
  assert.equal(res.status, 401);
  res = await fetch(`${base}/api/auth/login`, json('', {
    email: 'member@example.com', password: 'temporary-pass-1',
  }));
  assert.equal(res.status, 200);
  const promotedCookie = res.headers.get('set-cookie').split(';')[0];
  res = await fetch(`${base}/api/horizon/home`, { headers: { cookie: promotedCookie } });
  assert.equal((await res.json()).user.role, 'admin');
  // Demote back: signed out again, fresh login is member, and a member
  // still cannot reach admin routes.
  res = await fetch(`${base}/api/horizon/admin/users/${memberId}/role`,
    json(adminCookie, { role: 'member' }));
  assert.equal(res.status, 200);
  assert.equal((await res.json()).user.role, 'member');
  res = await fetch(`${base}/api/horizon/home`, { headers: { cookie: promotedCookie } });
  assert.equal(res.status, 401);
  res = await fetch(`${base}/api/auth/login`, json('', {
    email: 'member@example.com', password: 'temporary-pass-1',
  }));
  const demotedCookie = res.headers.get('set-cookie').split(';')[0];
  res = await fetch(`${base}/api/horizon/home`, { headers: { cookie: demotedCookie } });
  assert.equal((await res.json()).user.role, 'member');
  res = await fetch(`${base}/api/horizon/admin/workspaces`, json(demotedCookie, { name: 'Nope2' }));
  assert.equal(res.status, 403);

  // People CSV export (v0.10.4): admin-only inventory, allowlisted
  // fields, no hashes/secrets.
  res = await fetch(`${base}/api/horizon/admin/users.csv`,
    { headers: { cookie: demotedCookie } });
  assert.equal(res.status, 403);
  res = await fetch(`${base}/api/horizon/admin/users.csv`,
    { headers: { cookie: adminCookie } });
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-disposition') || '',
    /nova-horizon-people\.csv/);
  const peopleCsv = await res.text();
  assert.ok(peopleCsv.includes('"Display Name","Email"'), peopleCsv);
  assert.ok(peopleCsv.includes('admin@example.com'), peopleCsv);
  assert.ok(peopleCsv.includes('member@example.com'), peopleCsv);
  for (const leak of ['passwordHash', 'totpSecret', 'resetTokenHash',
    'verifyTokenHash', 'scrypt']) {
    assert.ok(!peopleCsv.includes(leak), leak);
  }

  // Delete workspace guard: cannot delete the last one.
  res = await fetch(`${base}/api/horizon/admin/workspaces/${acme.id}`, {
    method: 'DELETE', headers: { cookie: adminCookie },
  });
  assert.equal(res.status, 200);
  res = await fetch(`${base}/api/horizon/home`, { headers: { cookie: adminCookie } });
  body = await res.json();
  assert.equal(body.workspaces.length, 1);
  res = await fetch(`${base}/api/horizon/admin/workspaces/${body.workspaces[0].id}`, {
    method: 'DELETE', headers: { cookie: adminCookie },
  });
  assert.equal(res.status, 400);
});

test('polish UI: collapsible sidebar, auto-fit, top calendar/profile/workspace, QR, panels kept', () => {
  const app = read('src/horizon/HorizonApp.tsx');
  const css = read('src/horizon/horizon.css');
  // Approved design anchors remain.
  assert.match(app, /Needs attention/);
  assert.match(app, /Suite health/);
  assert.match(app, /NOVA_HORIZON_LOGO/);
  assert.match(css, /grid-auto-rows:\s*144px/);
  // Collapsible sidebar persisted as a preference.
  assert.match(app, /hz-sidebar-collapsed/);
  assert.match(app, /sidebarCollapsed/);
  assert.match(css, /\.hz-sidebar-collapsed \.hz-nav-label \{ display: none; \}/);
  // Top bar controls are real buttons opening menus/views.
  assert.match(app, /aria-label="Open calendar"/);
  assert.match(app, /Profile &amp; preferences/);
  assert.match(app, /Create \/ manage workspaces/);
  assert.match(app, /Sign out/);
  // Workspaces + per-user access + integrations + calendar + QR in UI.
  assert.match(app, /Workspaces &amp; app access/);
  assert.match(app, /Per-person app access/);
  assert.match(app, /Test connection/);
  assert.match(app, /Make admin/);
  assert.match(app, /Make member/);
  assert.match(app, /Add event/);
  assert.match(app, /Two-factor QR code/);
  // Auto-fit breakpoints.
  for (const bp of ['1800px', '1280px', '1100px', '900px', '760px', '420px']) {
    assert.ok(css.includes(bp), `breakpoint ${bp}`);
  }
  assert.match(css, /minmax\(min\(252px,100%\),1fr\)/);
  assert.match(css, /overflow-x: clip/);
});
