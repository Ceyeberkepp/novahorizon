import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { createServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createHorizonServer, VERSION } from '../server/server.mjs';
import { JsonStore } from '../server/store.mjs';
import {
  cleanBilling, effectiveBilling, usageSummary, validateBillingInput,
} from '../server/billing.mjs';
import { defaultPlans, launchDecision } from '../server/tenancy.mjs';

const NOW = Date.parse('2027-01-02T12:00:00.000Z');
const DAY = 24 * 3600 * 1000;
const iso = (ms) => new Date(ms).toISOString();

test('v0.11.4 billing units: lifecycle derivation, validation, usage', () => {
  assert.equal(VERSION, '0.11.7');
  // No record = legacy behavior: not configured, allowed, no attention.
  const legacy = effectiveBilling({ id: 'default', billing: null }, NOW);
  assert.equal(legacy.status, 'not_configured');
  assert.equal(legacy.allowed, true);
  assert.equal(legacy.attention, false);
  // Garbage stored records clean to null (never lock out on bad data).
  assert.equal(cleanBilling({ status: 'bogus' }), null);
  assert.equal(cleanBilling({ status: 'active', currentPeriodEnd: 'junk' }), null);
  assert.equal(cleanBilling(null), null);

  const tenant = (billing) => ({ id: 't1', name: 'Acme', billing });
  assert.equal(effectiveBilling(tenant(
    { status: 'trialing', trialEndsAt: iso(NOW + DAY) }), NOW).allowed, true);
  const expired = effectiveBilling(tenant(
    { status: 'trialing', trialEndsAt: iso(NOW - DAY) }), NOW);
  assert.equal(expired.status, 'trial_expired');
  assert.equal(expired.allowed, false);
  // Active past period end: grace past_due unless cancel was scheduled.
  const grace = effectiveBilling(tenant(
    { status: 'active', currentPeriodEnd: iso(NOW - DAY) }), NOW);
  assert.equal(grace.status, 'past_due');
  assert.equal(grace.allowed, true);
  const ended = effectiveBilling(tenant({ status: 'active',
    currentPeriodEnd: iso(NOW - DAY), cancelAtPeriodEnd: true }), NOW);
  assert.equal(ended.status, 'canceled');
  assert.equal(ended.allowed, false);
  // Canceled with future period end keeps access until then.
  assert.equal(effectiveBilling(tenant({ status: 'canceled',
    currentPeriodEnd: iso(NOW + DAY), cancelAtPeriodEnd: true }), NOW).allowed, true);
  assert.equal(effectiveBilling(tenant({ status: 'canceled' }), NOW).allowed, false);
  assert.equal(effectiveBilling(tenant({ status: 'past_due' }), NOW).allowed, true);

  // Validation: trial needs an end, period must be ordered, clearing works.
  assert.match(validateBillingInput({ status: 'trialing' }).error, /trial end/);
  assert.match(validateBillingInput({ status: 'active',
    currentPeriodStart: iso(NOW), currentPeriodEnd: iso(NOW) }).error, /after/);
  assert.match(validateBillingInput({ status: 'nope' }).error, /must be one of/);
  assert.match(validateBillingInput(
    { status: 'active', cancelAtPeriodEnd: true }).error, /period end/);
  assert.equal(validateBillingInput({ status: 'not_configured' }).record, null);

  // Usage meters are real counts; null limit never over.
  const usage = usageSummary({
    tenant: { id: 't1', memberRoles: { a: 'member', b: 'member', c: 'viewer' } },
    entitlements: { limits: { seats: 2, workspaces: null } },
    workspaces: [{ tenantId: 't1' }, { tenantId: 't1' }, { tenantId: 'other' }],
    provisionRecords: [
      { tenantId: 't1', status: 'provisioned' },
      { tenantId: 't1', status: 'failed' },
      { tenantId: 'other', status: 'provisioned' }],
    entitledKinds: ['workspace', 'novamail'], allKinds: ['a', 'b', 'c'],
  });
  assert.deepEqual(usage.seats, { used: 3, limit: 2, overLimit: true });
  assert.deepEqual(usage.workspaces, { used: 2, limit: null, overLimit: false });
  assert.equal(usage.provisioned, 1);
  assert.equal(usage.provisioningAttention, 1);

  // Launch gate order: suspended > billing > entitlement.
  const kinds = ['workspace', 'horus'];
  const plans = defaultPlans(kinds);
  const free = { id: 't1', name: 'Acme', planId: 'free', status: 'active',
    appOverrides: {} };
  const blocked = launchDecision({ tenant: free, plans, allKinds: kinds,
    kind: 'workspace', appConfigured: true, deploymentMode: 'self-hosted',
    billing: expired });
  assert.equal(blocked.code, 'billing_blocked');
  assert.equal(launchDecision({ tenant: { ...free, status: 'suspended' },
    plans, allKinds: kinds, kind: 'workspace', appConfigured: true,
    deploymentMode: 'self-hosted', billing: expired }).error.match(/suspended/)?.[0],
  'suspended');
  assert.equal(launchDecision({ tenant: free, plans, allKinds: kinds,
    kind: 'workspace', appConfigured: true, deploymentMode: 'self-hosted',
    billing: legacy }).allowed, true);
});

test('v0.11.4 billing integration: master lifecycle gates launch, note master-only, usage real', async (t) => {
  const appServer = createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end('{"ok":true,"version":"9.9"}');
  });
  await new Promise((r) => appServer.listen(0, r));
  t.after(() => appServer.close());
  const appUrl = `http://127.0.0.1:${appServer.address().port}`;

  const dir = await mkdtemp(path.join(os.tmpdir(), 'horizon-billing-'));
  const store = new JsonStore(path.join(dir, 'horizon.json'));
  await store.init();
  const { server } = await createHorizonServer({
    store,
    env: {
      SESSION_SECRET: 'billing-test-secret',
      HORIZON_APP_WORKSPACE_URL: appUrl,
    },
  });
  await new Promise((r) => server.listen(0, r));
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (cookie, method, pathName, body) => {
    const res = await fetch(`${base}${pathName}`, {
      method,
      headers: { cookie, 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { res, body: await res.json().catch(() => ({})) };
  };

  let { res, body } = await call('', 'POST', '/api/setup', {
    email: 'master@example.com', password: 'long-password-1',
    displayName: 'Master' });
  assert.equal(res.status, 201);
  const master = res.headers.get('set-cookie').split(';')[0];
  ({ res } = await call(master, 'POST', '/api/horizon/admin/users', {
    email: 'acme-admin@example.com', displayName: 'Acme Admin',
    role: 'member', password: 'long-password-2' }));
  assert.equal(res.status, 201);
  ({ res, body } = await call(master, 'POST', '/api/horizon/admin/tenants', {
    name: 'Acme', planId: 'free', adminEmail: 'acme-admin@example.com' }));
  assert.equal(res.status, 201);
  const acme = body.tenant;
  assert.equal(acme.billing.status, 'not_configured');
  ({ res, body } = await call(master, 'POST', '/api/horizon/admin/workspaces', {
    name: 'Acme HQ', tenantId: acme.id }));
  assert.equal(res.status, 201);
  const workspaceId = body.workspace.id;

  ({ res } = await call('', 'POST', '/api/auth/login', {
    email: 'acme-admin@example.com', password: 'long-password-2' }));
  assert.equal(res.status, 200);
  const acmeCookie = res.headers.get('set-cookie').split(';')[0];
  ({ res } = await call(acmeCookie, 'POST', '/api/horizon/workspaces/active',
    { workspaceId }));
  assert.equal(res.status, 200);

  // Honest default: not configured, allowed, real usage, no invoices.
  ({ body } = await call(acmeCookie, 'GET',
    `/api/horizon/billing?tenantId=${acme.id}`));
  assert.equal(body.status, 'not_configured');
  assert.equal(body.allowed, true);
  assert.equal(body.priceLabel, null);
  assert.deepEqual(body.invoices, []);
  assert.deepEqual(body.usage.seats, { used: 1, limit: 5, overLimit: false });
  assert.deepEqual(body.usage.workspaces,
    { used: 1, limit: 2, overLimit: false });
  assert.equal(body.usage.appsEntitled, 3);
  assert.equal(body.usage.appsTotal, 12); // v0.11.5 adds LedgerLens
  assert.equal(body.note, undefined, 'operator note hidden from tenant');

  // Only the master manages billing; invalid input is refused.
  ({ res } = await call(acmeCookie, 'PUT',
    `/api/horizon/admin/billing/${acme.id}`, { status: 'canceled' }));
  assert.equal(res.status, 403);
  ({ res, body } = await call(master, 'PUT',
    `/api/horizon/admin/billing/${acme.id}`, { status: 'trialing' }));
  assert.equal(res.status, 400);
  assert.match(body.error, /trial end/);

  // Expired trial blocks launch + provisioning retry, flags attention.
  ({ res, body } = await call(master, 'PUT',
    `/api/horizon/admin/billing/${acme.id}`, {
      status: 'trialing', trialEndsAt: iso(Date.now() - DAY),
      note: 'pays by invoice' }));
  assert.equal(res.status, 200);
  assert.equal(body.billing.status, 'trial_expired');
  assert.equal(body.billing.allowed, false);
  ({ res, body } = await call(acmeCookie, 'POST',
    '/api/horizon/apps/workspace/launch', {}));
  assert.equal(res.status, 403);
  assert.equal(body.code, 'billing_blocked');
  ({ res, body } = await call(master, 'POST',
    '/api/horizon/provisioning/workspace/retry', { tenantId: acme.id }));
  assert.equal(res.status, 403);
  assert.equal(body.code, 'billing_blocked');
  ({ body } = await call(acmeCookie, 'GET', '/api/horizon/home'));
  assert.ok(body.needsAttention.some(
    (n) => /billing: trial expired/.test(n.title)));
  assert.equal(body.tiles.find((x) => x.kind === 'workspace').launchable, false);
  // Note visible to master only.
  ({ body } = await call(master, 'GET',
    `/api/horizon/billing?tenantId=${acme.id}`));
  assert.equal(body.note, 'pays by invoice');
  ({ body } = await call(acmeCookie, 'GET',
    `/api/horizon/billing?tenantId=${acme.id}`));
  assert.equal(body.note, undefined);

  // Activate with a future period: launch works again.
  ({ res } = await call(master, 'PUT',
    `/api/horizon/admin/billing/${acme.id}`, {
      status: 'active', currentPeriodStart: iso(Date.now() - DAY),
      currentPeriodEnd: iso(Date.now() + 30 * DAY) }));
  assert.equal(res.status, 200);
  ({ res } = await call(acmeCookie, 'POST',
    '/api/horizon/apps/workspace/launch', {}));
  assert.equal(res.status, 200);

  // Period ended without cancel scheduled: past_due grace, still launches.
  ({ body } = await call(master, 'PUT',
    `/api/horizon/admin/billing/${acme.id}`, {
      status: 'active', currentPeriodStart: iso(Date.now() - 40 * DAY),
      currentPeriodEnd: iso(Date.now() - DAY) }));
  assert.equal(body.billing.status, 'past_due');
  assert.equal(body.billing.allowed, true);
  ({ res } = await call(acmeCookie, 'POST',
    '/api/horizon/apps/workspace/launch', {}));
  assert.equal(res.status, 200);

  // Cancel at period end keeps access; immediate cancel blocks.
  ({ body } = await call(master, 'PUT',
    `/api/horizon/admin/billing/${acme.id}`, {
      status: 'canceled', cancelAtPeriodEnd: true,
      currentPeriodEnd: iso(Date.now() + 10 * DAY) }));
  assert.equal(body.billing.allowed, true);
  ({ body } = await call(master, 'PUT',
    `/api/horizon/admin/billing/${acme.id}`, { status: 'canceled' }));
  assert.equal(body.billing.allowed, false);
  ({ res } = await call(acmeCookie, 'POST',
    '/api/horizon/apps/workspace/launch', {}));
  assert.equal(res.status, 403);

  // Clearing returns to not_configured/unrestricted; audit recorded it.
  ({ body } = await call(master, 'PUT',
    `/api/horizon/admin/billing/${acme.id}`, { status: 'not_configured' }));
  assert.equal(body.billing.status, 'not_configured');
  assert.equal(body.billing.allowed, true);
  ({ res } = await call(acmeCookie, 'POST',
    '/api/horizon/apps/workspace/launch', {}));
  assert.equal(res.status, 200);
  ({ body } = await call(master, 'GET',
    `/api/horizon/audit?tenantId=${acme.id}`));
  assert.ok(body.entries.some((e) => e.action === 'billing.updated'));
  ({ body } = await call(acmeCookie, 'GET',
    `/api/horizon/dashboard?tenantId=${acme.id}`));
  assert.equal(body.billing.status, 'not_configured');
});
