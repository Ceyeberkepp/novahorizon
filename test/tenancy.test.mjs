import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { createServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createHorizonServer, VERSION } from '../server/server.mjs';
import { JsonStore } from '../server/store.mjs';
import {
  appEntitled, defaultPlans, effectivePlans, entitlementsFor,
  launchDecision,
} from '../server/tenancy.mjs';

const KINDS = ['horus', 'nexusrmm', 'horussupport', 'nexuscrm', 'novamdm',
  'novaecoms', 'novacloud', 'workspace', 'novamail', 'sites', 'lightnas',
  'ledgerlens'];

test('v0.11 tenancy units: plans, no invented prices, gating order', () => {
  assert.equal(VERSION, '0.11.6');
  const plans = defaultPlans(KINDS);
  for (const plan of Object.values(plans)) assert.equal(plan.priceLabel, null);
  assert.equal(plans.free.apps.horus, false);
  // v0.11.5 registry: LedgerLens (finance) is a premium business app,
  // enterprise included, free excluded; tile is honest not-configured
  // until an admin sets its URL.
  assert.equal(plans.free.apps.ledgerlens, false);
  assert.equal(plans.premium.apps.ledgerlens, true);
  assert.equal(plans.enterprise.apps.ledgerlens, true);
  assert.equal(plans.enterprise.apps.horus, true);
  // v0.11.3 registry: Cyverax Horus Shield, NexusRMM, NovaEcoms and
  // NovaCloud infrastructure are enterprise-only entitlements.
  for (const kind of ['horus', 'nexusrmm', 'novaecoms', 'novacloud']) {
    assert.equal(plans.free.apps[kind], false, kind);
    assert.equal(plans.premium.apps[kind], false, kind);
    assert.equal(plans.enterprise.apps[kind], true, kind);
  }
  // Legacy tenant (no plan) is unrestricted; assigned plan gates.
  const legacy = { id: 'default', planId: null, appOverrides: {} };
  assert.equal(entitlementsFor(legacy, plans, KINDS).unrestricted, true);
  assert.equal(appEntitled(legacy, plans, KINDS, 'horus'), true);
  const free = { id: 't1', name: 'Acme', planId: 'free', status: 'active', appOverrides: {} };
  assert.equal(appEntitled(free, plans, KINDS, 'horus'), false);
  assert.equal(appEntitled({ ...free, appOverrides: { horus: true } },
    plans, KINDS, 'horus'), true, 'master override wins over plan');
  // Operator-configured price label only.
  const configured = effectivePlans(
    { premium: { priceLabel: '$X / user / month (operator set)' } }, KINDS);
  assert.match(configured.premium.priceLabel, /operator set/);
  assert.equal(configured.free.priceLabel, null);
  // Gating order: suspended > entitlement > configured > provision.
  assert.equal(launchDecision({ tenant: { ...free, status: 'suspended' },
    plans, allKinds: KINDS, kind: 'workspace', appConfigured: true,
    deploymentMode: 'cloud' }).status, 403);
  assert.equal(launchDecision({ tenant: free, plans, allKinds: KINDS,
    kind: 'horus', appConfigured: true, deploymentMode: 'cloud' }).code,
  'not_entitled');
  assert.equal(launchDecision({ tenant: free, plans, allKinds: KINDS,
    kind: 'workspace', appConfigured: false, deploymentMode: 'cloud' }).status,
  501);
  const cloud = launchDecision({ tenant: free, plans, allKinds: KINDS,
    kind: 'workspace', appConfigured: true, deploymentMode: 'cloud' });
  assert.equal(cloud.needsProvision, true);
  const selfHosted = launchDecision({ tenant: free, plans, allKinds: KINDS,
    kind: 'workspace', appConfigured: true, deploymentMode: 'self-hosted' });
  assert.equal(selfHosted.provisionState, 'not_available_self_hosted');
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

test('v0.11 cloud: tenants isolated, plan gates launch, first click provisions, handoff single-use, billing honest, audit scoped', async (t) => {
  // Fake suite app with health + provisioning endpoint.
  const provisionCalls = [];
  const appServer = createServer((req, res) => {
    let data = '';
    req.on('data', (c) => { data += c; });
    req.on('end', () => {
      if (req.url === '/api/horizon/provision') {
        provisionCalls.push(JSON.parse(data || '{}'));
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end('{"ok":true}');
      } else {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end('{"ok":true,"version":"9.9"}');
      }
    });
  });
  await new Promise((r) => appServer.listen(0, r));
  t.after(() => appServer.close());
  const appUrl = `http://127.0.0.1:${appServer.address().port}`;

  const dir = await mkdtemp(path.join(os.tmpdir(), 'horizon-tenant-'));
  const store = new JsonStore(path.join(dir, 'horizon.json'));
  await store.init();
  const { server, base } = await start({
    store,
    env: {
      SESSION_SECRET: 'test-secret', HORIZON_DEPLOYMENT_MODE: 'cloud',
      HORIZON_APP_WORKSPACE_URL: appUrl,
      HORIZON_APP_HORUS_URL: appUrl,
      HORIZON_APP_WORKSPACE_EMBEDDABLE: '1',
      HORIZON_APP_WORKSPACE_SSO_SECRET: 'app-shared-secret',
    },
  });
  t.after(() => server.close());

  let { res, body } = await call(base, '', 'POST', '/api/setup', {
    email: 'master@example.com', password: 'long-password-1', displayName: 'Master' });
  assert.equal(res.status, 201);
  assert.equal(body.user.isMaster, true);
  const master = res.headers.get('set-cookie').split(';')[0];

  // Configure provision path for workspace app via Settings API.
  ({ res } = await call(base, master, 'PUT', '/api/horizon/admin/apps', {
    apps: { workspace: { url: appUrl, health: '/api/health', launchPath: '',
      sso: false, statusPath: '', embeddable: true,
      provisionPath: '/api/horizon/provision' } },
  }));
  assert.equal(res.status, 200);

  // Master delegates a free tenant + tenant admin person.
  ({ res, body } = await call(base, master, 'POST', '/api/horizon/admin/users', {
    email: 'acme-admin@example.com', displayName: 'Acme Admin',
    role: 'member', password: 'long-password-2' }));
  assert.equal(res.status, 201);
  ({ res, body } = await call(base, master, 'POST', '/api/horizon/admin/tenants', {
    name: 'Acme', planId: 'free', adminEmail: 'acme-admin@example.com' }));
  assert.equal(res.status, 201);
  const acme = body.tenant;
  assert.equal(acme.entitlements.apps.horus, false);
  assert.equal(acme.entitlements.priceLabel, null);

  // Second tenant the Acme admin must never see.
  ({ body } = await call(base, master, 'POST', '/api/horizon/admin/tenants', {
    name: 'Globex', planId: 'premium' }));
  const globex = body.tenant;

  // Tenant admin signs in; isolation: only Acme (+legacy default) visible.
  ({ res } = await call(base, '', 'POST', '/api/auth/login', {
    email: 'acme-admin@example.com', password: 'long-password-2' }));
  const acmeCookie = res.headers.get('set-cookie').split(';')[0];
  ({ body } = await call(base, acmeCookie, 'GET', '/api/horizon/tenants'));
  const visibleIds = body.tenants.map((x) => x.id);
  assert.ok(visibleIds.includes(acme.id));
  assert.ok(!visibleIds.includes(globex.id), 'other tenant hidden');
  ({ res } = await call(base, acmeCookie, 'GET', `/api/horizon/tenants/${globex.id}`));
  assert.equal(res.status, 404, 'cross-tenant read is 404, not a leak');
  ({ res } = await call(base, acmeCookie, 'POST', '/api/horizon/admin/tenants', {
    name: 'Nope', planId: 'free' }));
  assert.equal(res.status, 403, 'tenant admin cannot create tenants');

  // Workspace inside Acme, switch to it, plan gating on tiles+launch.
  ({ res, body } = await call(base, master, 'POST', '/api/horizon/admin/workspaces', {
    name: 'Acme HQ', tenantId: acme.id }));
  assert.equal(res.status, 201);
  const acmeWs = body.workspace;
  assert.equal(acmeWs.tenantId, acme.id);
  ({ res } = await call(base, acmeCookie, 'POST', '/api/horizon/workspaces/active', {
    workspaceId: acmeWs.id }));
  assert.equal(res.status, 200);
  ({ body } = await call(base, acmeCookie, 'GET', '/api/horizon/home'));
  assert.equal(body.tenant.id, acme.id);
  assert.equal(body.deploymentMode, 'cloud');
  const horusTile = body.tiles.find((x) => x.kind === 'horus');
  assert.equal(horusTile.locked, true);
  assert.equal(horusTile.launchable, false);
  ({ res, body } = await call(base, acmeCookie, 'POST', '/api/horizon/apps/horus/launch', {}));
  assert.equal(res.status, 403);
  assert.equal(body.code, 'not_entitled');

  // First click on entitled app: auto-provision + embedded + handoff.
  // Free plan has no ssoHandoff feature, so handoff is honestly off.
  ({ res, body } = await call(base, acmeCookie, 'POST', '/api/horizon/apps/workspace/launch', {}));
  assert.equal(res.status, 200);
  assert.equal(body.mode, 'embedded');
  assert.equal(body.embed.allowed, true);
  assert.equal(body.provisioning.status, 'provisioned');
  assert.equal(provisionCalls.length, 1);
  assert.equal(provisionCalls[0].tenant.slug, 'acme');
  assert.equal(body.handoff.configured, false);
  assert.match(body.handoff.reason, /Free plan/);
  // Second click: no re-provision.
  await call(base, acmeCookie, 'POST', '/api/horizon/apps/workspace/launch', {});
  assert.equal(provisionCalls.length, 1);

  // Upgrade Acme to premium: handoff token minted + single-use verify.
  ({ res } = await call(base, master, 'PUT', `/api/horizon/admin/tenants/${acme.id}`, {
    planId: 'premium' }));
  assert.equal(res.status, 200);
  ({ body } = await call(base, acmeCookie, 'POST', '/api/horizon/apps/workspace/launch', {}));
  assert.equal(body.handoff.configured, true);
  const token = body.handoff.token;
  // v0.11.1: the token is delivered to the app in the URL fragment
  // (embedded + full-window URLs), never in the query string.
  assert.ok(body.url.endsWith(`#horizon_token=${encodeURIComponent(token)}`),
    'launch URL carries fragment token');
  assert.ok(body.embed.url.endsWith(`#horizon_token=${encodeURIComponent(token)}`),
    'embed URL carries fragment token');
  assert.ok(!body.url.includes('?horizon_token'), 'token never in query');
  let verify = await fetch(`${base}/api/horizon/sso/verify`, {
    method: 'POST',
    headers: { 'content-type': 'application/json',
      'x-horizon-app-secret': 'app-shared-secret' },
    body: JSON.stringify({ app: 'workspace', token }),
  });
  let verifyBody = await verify.json();
  assert.equal(verify.status, 200);
  assert.equal(verifyBody.claims.tenantId, acme.id);
  assert.equal(verifyBody.claims.role, 'tenant_admin');
  verify = await fetch(`${base}/api/horizon/sso/verify`, {
    method: 'POST',
    headers: { 'content-type': 'application/json',
      'x-horizon-app-secret': 'app-shared-secret' },
    body: JSON.stringify({ app: 'workspace', token }),
  });
  assert.equal(verify.status, 401, 'replay rejected');

  // Tenant admin creates a person inside Acme only.
  ({ res, body } = await call(base, acmeCookie, 'POST',
    `/api/horizon/tenants/${acme.id}/members`, {
      email: 'acme-user@example.com', displayName: 'Acme User',
      password: 'long-password-3', role: 'member' }));
  assert.equal(res.status, 200);
  ({ res } = await call(base, acmeCookie, 'POST',
    `/api/horizon/tenants/${globex.id}/members`, {
      email: 'x@example.com', password: 'long-password-3' }));
  assert.equal(res.status, 404, 'cannot add people to another tenant');

  // Billing honest placeholder; audit scoped to Acme for its admin.
  ({ body } = await call(base, acmeCookie, 'GET',
    `/api/horizon/billing?tenantId=${acme.id}`));
  assert.equal(body.configured, false);
  assert.equal(body.priceLabel, null);
  assert.deepEqual(body.invoices, []);
  ({ body } = await call(base, acmeCookie, 'GET',
    `/api/horizon/audit?tenantId=${acme.id}`));
  assert.ok(body.entries.length > 0);
  assert.ok(body.entries.every((e) => e.tenantId === acme.id));
  assert.ok(body.entries.some((e) => e.action === 'launch'));

  // Audit CSV export (v0.11.2): same visibility as the JSON log —
  // Acme admin exports only Acme rows; master exports all.
  const acmeCsvRes = await fetch(`${base}/api/horizon/audit.csv?tenantId=${acme.id}`,
    { headers: { cookie: acmeCookie } });
  assert.equal(acmeCsvRes.status, 200);
  assert.match(acmeCsvRes.headers.get('content-disposition') || '',
    /nova-horizon-audit\.csv/);
  const acmeCsv = await acmeCsvRes.text();
  assert.ok(acmeCsv.includes('"ID","At","Actor Email","Tenant ID","Action","Detail"'), acmeCsv);
  assert.ok(acmeCsv.includes(`"${acme.id}"`), acmeCsv);
  assert.ok(!acmeCsv.includes(`"${globex.id}"`), 'no other tenant in export');
  const masterCsvRes = await fetch(`${base}/api/horizon/audit.csv`,
    { headers: { cookie: master } });
  assert.equal(masterCsvRes.status, 200);
  const masterCsv = await masterCsvRes.text();
  assert.ok(masterCsv.includes(`"${acme.id}"`) && masterCsv.includes(`"${globex.id}"`),
    'master exports every tenant');
  const anonCsv = await fetch(`${base}/api/horizon/audit.csv`);
  assert.equal(anonCsv.status, 401);

  // Dashboard counts are real.
  ({ body } = await call(base, acmeCookie, 'GET',
    `/api/horizon/dashboard?tenantId=${acme.id}`));
  assert.equal(body.counts.provisioned, 1);
  assert.equal(body.billing.status, 'not_configured');

  // Suspended tenant cannot launch, and the suspend propagates to
  // provisioned apps (v0.11.1 lifecycle); reactivate propagates too.
  ({ body } = await call(base, master, 'PUT', `/api/horizon/admin/tenants/${acme.id}`, {
    status: 'suspended' }));
  assert.equal(body.lifecycle.length, 1);
  assert.equal(body.lifecycle[0].kind, 'workspace');
  assert.equal(body.lifecycle[0].ok, true);
  assert.equal(provisionCalls.at(-1).action, 'suspend');
  assert.equal(provisionCalls.at(-1).tenant.id, acme.id);
  ({ res } = await call(base, acmeCookie, 'POST', '/api/horizon/apps/workspace/launch', {}));
  assert.equal(res.status, 403);
  ({ body } = await call(base, master, 'PUT', `/api/horizon/admin/tenants/${acme.id}`, {
    status: 'active' }));
  assert.equal(body.lifecycle[0].ok, true);
  assert.equal(provisionCalls.at(-1).action, 'reactivate');
});

test('v0.11 self-hosted: no auto-provisioning, legacy tenant unrestricted, plans price configurable', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'horizon-self-'));
  const store = new JsonStore(path.join(dir, 'horizon.json'));
  await store.init();
  const appServer = createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end('{"ok":true}');
  });
  await new Promise((r) => appServer.listen(0, r));
  t.after(() => appServer.close());
  const appUrl = `http://127.0.0.1:${appServer.address().port}`;
  const { server, base } = await start({
    store,
    env: { SESSION_SECRET: 'test-secret', HORIZON_APP_HORUS_URL: appUrl },
  });
  t.after(() => server.close());
  let { res, body } = await call(base, '', 'POST', '/api/setup', {
    email: 'owner@example.com', password: 'long-password-1', displayName: 'Owner' });
  const cookie = res.headers.get('set-cookie').split(';')[0];
  ({ body } = await call(base, cookie, 'GET', '/api/horizon/home'));
  assert.equal(body.deploymentMode, 'self-hosted');
  assert.equal(body.tenant.planId, null, 'legacy default tenant, no plan');
  const horus = body.tiles.find((x) => x.kind === 'horus');
  assert.equal(horus.locked, false, 'upgrade does not lock existing apps');
  assert.equal(horus.provisionState, 'not_available_self_hosted');
  ({ res, body } = await call(base, cookie, 'POST', '/api/horizon/apps/horus/launch', {}));
  assert.equal(res.status, 200);
  assert.equal(body.provisioning.status, 'not_available_self_hosted');
  assert.equal(body.embed.allowed, false);
  ({ body } = await call(base, cookie, 'GET', '/api/horizon/provisioning'));
  assert.ok(body.apps.every((a) => a.status === 'not_available_self_hosted'));
  // Master sets a price label; unset plans stay null.
  ({ body } = await call(base, cookie, 'PUT', '/api/horizon/admin/plans', {
    plans: { premium: { priceLabel: 'Ask us' } } }));
  assert.equal(body.plans.premium.priceLabel, 'Ask us');
  assert.equal(body.plans.free.priceLabel, null);
});
