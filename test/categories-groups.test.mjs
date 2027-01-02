import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { readFileSync as readSync } from 'node:fs';
import { createServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createHorizonServer, SUITE_APPS, VERSION } from '../server/server.mjs';
import { JsonStore } from '../server/store.mjs';
import {
  APP_CATEGORIES, categoryForKind, cleanGroups, hasPermission,
  permissionsForUser, visibleUsersFor,
} from '../server/tenancy.mjs';

const read = (p) => readSync(new URL(`../${p}`, import.meta.url), 'utf8');

test('v0.11.6 units: categories incl Finance/LedgerLens, groups, master invisible', () => {
  assert.equal(VERSION, '0.11.7');
  assert.deepEqual(APP_CATEGORIES.map((c) => c.label),
    ['Security', 'IT Operations', 'Business', 'Commerce', 'Finance',
      'Collaboration']);
  assert.equal(categoryForKind('ledgerlens').label, 'Finance');
  assert.equal(categoryForKind('novaecoms').label, 'Commerce');
  for (const [kind, , category] of SUITE_APPS) {
    assert.equal(categoryForKind(kind).id, category, kind);
  }
  const master = { id: 'm1', role: 'admin' };
  const member = { id: 'u1', role: 'member' };
  const groups = cleanGroups([{
    id: 'g1', name: 'Leads', permissions: ['apps.configure', 'bogus'],
    memberIds: ['u1', 'u1'],
  }, { id: '', name: 'bad' }]);
  assert.equal(groups.length, 1);
  assert.deepEqual(groups[0].permissions, ['apps.configure']);
  assert.equal(hasPermission(member, 'apps.configure', groups), true);
  assert.equal(hasPermission(member, 'billing.manage', groups), false);
  assert.ok(permissionsForUser(master, []).includes('groups.manage'));
  assert.deepEqual(visibleUsersFor(member, [master, member]), [member]);
  assert.deepEqual(visibleUsersFor(master, [master, member]),
    [master, member]);
  // UI preservation: sidebar, right panels, logo A one-line wordmark,
  // category grouping desktop + mobile separate.
  const app = read('src/horizon/HorizonApp.tsx');
  const css = read('src/horizon/horizon.css');
  assert.match(app, /hz-category/);
  assert.match(app, /Groups &amp; permissions/);
  assert.match(app, /Nova <span className="hz-wordmark-accent">Horizon<\/span>/);
  assert.match(app, /hz-home-layout/);
  assert.match(css, /\.hz-categories/);
  assert.match(css, /@media \(max-width: 768px\)[\s\S]*\.hz-categories/);
});

async function start(options) {
  const { server } = await createHorizonServer(options);
  await new Promise((r) => server.listen(0, r));
  return { server, base: `http://127.0.0.1:${server.address().port}` };
}
const call = async (base, cookie, method, pathName, body) => {
  const res = await fetch(`${base}${pathName}`, {
    method,
    headers: { cookie, 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { res, body: await res.json().catch(() => ({})) };
};

test('v0.11.6 integration: NovaEcoms honest provision/SSO/suspend, groups gate, master invisible', async (t) => {
  const appServer = createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end('{"ok":true,"version":"0.1"}');
  });
  await new Promise((r) => appServer.listen(0, r));
  t.after(() => appServer.close());
  const appUrl = `http://127.0.0.1:${appServer.address().port}`;

  const dir = await mkdtemp(path.join(os.tmpdir(), 'horizon-0116-'));
  const store = new JsonStore(path.join(dir, 'horizon.json'));
  await store.init();
  const { server, base } = await start({
    store,
    env: {
      SESSION_SECRET: 'test-secret-0116',
      HORIZON_DEPLOYMENT_MODE: 'cloud',
      HORIZON_APP_NOVAECOMS_URL: appUrl,
      HORIZON_APP_NOVAECOMS_SSO_SECRET: 'ecoms-shared-secret',
    },
  });
  t.after(() => server.close());

  let { res, body } = await call(base, '', 'POST', '/api/setup', {
    email: 'master@example.com', password: 'long-password-1',
    displayName: 'Master' });
  assert.equal(res.status, 201);
  const masterId = body.user.id;
  const master = res.headers.get('set-cookie').split(';')[0];

  ({ body } = await call(base, master, 'POST', '/api/horizon/admin/users', {
    email: 'lead@example.com', displayName: 'Lead', role: 'member',
    password: 'long-password-2' }));
  const leadId = body.user.id;
  ({ body } = await call(base, master, 'POST', '/api/horizon/admin/users', {
    email: 'plain@example.com', displayName: 'Plain', role: 'member',
    password: 'long-password-3' }));
  ({ body } = await call(base, master, 'POST', '/api/horizon/admin/tenants', {
    name: 'Shop Co', planId: 'enterprise',
    adminEmail: 'lead@example.com' }));
  const tenant = body.tenant;
  assert.equal(tenant.entitlements.apps.novaecoms, true);
  assert.equal(tenant.entitlements.apps.ledgerlens, true);
  assert.equal(tenant.entitlements.priceLabel, null, 'no invented price');

  ({ res } = await call(base, '', 'POST', '/api/auth/login', {
    email: 'lead@example.com', password: 'long-password-2' }));
  const lead = res.headers.get('set-cookie').split(';')[0];
  ({ res } = await call(base, '', 'POST', '/api/auth/login', {
    email: 'plain@example.com', password: 'long-password-3' }));
  const plain = res.headers.get('set-cookie').split(';')[0];

  // Categories on home tiles; master invisible in workspaces/roster.
  ({ body } = await call(base, lead, 'GET', '/api/horizon/home'));
  const ledger = body.tiles.find((x) => x.kind === 'ledgerlens');
  assert.equal(ledger.category, 'finance');
  assert.equal(ledger.categoryLabel, 'Finance');
  assert.equal(ledger.status, 'not-configured', 'honest not-configured');
  assert.ok(body.categories.some((c) => c.id === 'finance'
    && c.apps.includes('ledgerlens')));
  assert.ok(body.categories.some((c) => c.id === 'commerce'
    && c.apps.includes('novaecoms')));
  for (const w of body.workspaces) {
    assert.ok(!w.memberIds.includes(masterId), 'master not in memberIds');
  }
  ({ body } = await call(base, lead, 'GET',
    `/api/horizon/users-roles?tenantId=${tenant.id}`));
  assert.ok(!body.users.some((u) => u.email === 'master@example.com'),
    'master invisible in roster');
  ({ res } = await call(base, plain, 'GET', '/api/horizon/admin/config'));
  assert.equal(res.status, 403, 'no permission, no admin config');

  // Workspace inside Shop Co; lead switches so launch/provisioning
  // bind to that tenant, not the legacy default.
  ({ body } = await call(base, master, 'POST',
    '/api/horizon/admin/workspaces', { name: 'Shop HQ', tenantId: tenant.id }));
  await call(base, lead, 'POST', '/api/horizon/workspaces/active',
    { workspaceId: body.workspace.id });

  // NovaEcoms launch: entitled, SSO handoff issued, provisioning
  // honestly not_configured (no provision path configured).
  ({ res, body } = await call(base, lead, 'POST',
    '/api/horizon/apps/novaecoms/launch', {}));
  assert.equal(res.status, 200, JSON.stringify(body));
  assert.equal(body.category, 'commerce');
  assert.equal(body.provisioning.status, 'not_configured');
  assert.match(body.provisioning.detail, /not configured/);
  assert.equal(body.handoff.configured, true);
  assert.equal(body.handoff.audience, 'novaecoms');

  // Suspend: launch blocked, lifecycle honestly reports NovaEcoms
  // app-side not sent because provisioning never completed.
  ({ body } = await call(base, master, 'PUT',
    `/api/horizon/admin/tenants/${tenant.id}`, { status: 'suspended' }));
  const ecomsLifecycle = body.lifecycle.find((x) => x.kind === 'novaecoms');
  assert.ok(ecomsLifecycle, 'novaecoms lifecycle reported');
  assert.equal(ecomsLifecycle.ok, false);
  assert.match(ecomsLifecycle.detail, /not sent/);
  ({ res } = await call(base, lead, 'POST',
    '/api/horizon/apps/novaecoms/launch', {}));
  assert.equal(res.status, 403, 'suspended tenant cannot launch');
  ({ res } = await call(base, lead, 'POST',
    '/api/horizon/provisioning/novaecoms/retry', { tenantId: tenant.id }));
  assert.equal(res.status, 403, 'suspended tenant cannot retry provisioning');
  await call(base, master, 'PUT', `/api/horizon/admin/tenants/${tenant.id}`,
    { status: 'active' });

  // Groups: master grants apps.configure + groups.manage to lead.
  ({ res, body } = await call(base, master, 'POST',
    '/api/horizon/admin/groups', {
      name: 'App leads', description: 'Configure apps',
      permissions: ['apps.configure', 'groups.manage'],
      memberIds: [leadId] }));
  assert.equal(res.status, 201, JSON.stringify(body));
  const groupId = body.group.id;
  ({ res } = await call(base, master, 'POST', '/api/horizon/admin/groups', {
    name: 'Bad', permissions: ['apps.configure'], memberIds: [masterId] }));
  assert.equal(res.status, 400, 'master cannot be a group member');

  // Lead now passes apps.configure, sees admin config without master.
  ({ res, body } = await call(base, lead, 'GET', '/api/horizon/admin/config'));
  assert.equal(res.status, 200);
  assert.ok(body.myPermissions.includes('apps.configure'));
  assert.ok(!body.users.some((u) => u.email === 'master@example.com'));
  assert.deepEqual(body.emailTemplates, [], 'mail stays master-only');
  ({ res } = await call(base, lead, 'PUT', '/api/horizon/admin/apps', {
    apps: { ledgerlens: { url: '', health: '/api/health' } } }));
  assert.equal(res.status, 200, 'group permission opens apps.configure');
  // But cannot grant permissions they do not hold, change roles, or
  // create another administrator.
  ({ res } = await call(base, lead, 'PUT',
    `/api/horizon/admin/groups/${groupId}`, {
      permissions: ['apps.configure', 'billing.manage'] }));
  assert.equal(res.status, 400, 'cannot grant unheld permission');
  ({ res } = await call(base, lead, 'POST',
    `/api/horizon/admin/users/${leadId}/role`, { role: 'admin' }));
  assert.equal(res.status, 403, 'role change master-only');
  ({ res } = await call(base, lead, 'POST', '/api/horizon/admin/users', {
    email: 'sneaky@example.com', role: 'admin',
    password: 'long-password-9' }));
  assert.equal(res.status, 403, 'users.manage not held');

  // Audit for lead never shows master as actor.
  ({ body } = await call(base, lead, 'GET',
    `/api/horizon/audit?tenantId=${tenant.id}`));
  assert.ok(body.entries.every(
    (e) => e.actorEmail !== 'master@example.com'));

  // Removing the group removes the permission immediately.
  ({ res } = await call(base, master, 'DELETE',
    `/api/horizon/admin/groups/${groupId}`));
  assert.equal(res.status, 200);
  ({ res } = await call(base, lead, 'GET', '/api/horizon/admin/config'));
  assert.equal(res.status, 403);
});
