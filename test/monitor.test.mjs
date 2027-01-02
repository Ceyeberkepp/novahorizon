import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { mkdtemp } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createHorizonServer, VERSION } from '../server/server.mjs';
import { JsonStore } from '../server/store.mjs';
import {
  appendHistory, historyEntry, pruneHistory, signWebhookBody,
  summarizeHistory,
} from '../server/monitor.mjs';

test('v0.8 monitor units: history, uptime, transitions, pruning, signing', () => {
  assert.equal(VERSION, '0.11.3');
  const baseMs = Date.now();
  const at = (min) => new Date(baseMs - min * 60000).toISOString();
  const tile = (status, min, latencyMs = 10) => historyEntry(
    { kind: 'horus', name: 'Cyverax Horus Shield', status, latencyMs,
      httpStatus: status === 'online' ? 200 : null, checkedAt: at(min) });
  assert.equal(historyEntry({ kind: 'x', status: 'not-configured' }), null);

  let result = appendHistory([], [tile('online', 30)]);
  assert.equal(result.transitions.length, 0, 'first check is a baseline');
  // Same probe again (dashboard cache hit) must not inflate checks.
  result = appendHistory(result.entries, [tile('online', 30)]);
  assert.equal(result.appended.length, 0);
  result = appendHistory(result.entries, [tile('offline', 20, null)]);
  assert.deepEqual(result.transitions.map((t) => [t.from, t.to, t.recovered]),
    [['online', 'offline', false]]);
  result = appendHistory(result.entries, [tile('online', 10, 30)]);

  const summary = summarizeHistory(result.entries, 'horus');
  assert.equal(summary.checks, 3);
  assert.equal(summary.uptimePct, 66.7);
  assert.equal(summary.lastStatus, 'online');
  assert.equal(summary.consecutiveFailures, 0);
  assert.equal(summary.avgLatencyMs, 20);
  assert.equal(summary.lastChangeAt, at(10));

  const empty = summarizeHistory(result.entries, 'nexusrmm');
  assert.equal(empty.checks, 0);
  assert.equal(empty.uptimePct, null, 'no checks means no invented uptime');

  const old = [{ kind: 'horus', name: 'Cyverax Horus Shield', status: 'online',
    latencyMs: 1, httpStatus: 200,
    checkedAt: new Date(Date.now() - 31 * 24 * 3600 * 1000).toISOString() }];
  assert.equal(pruneHistory(old).length, 0, 'history older than 30 days prunes');

  const body = '{"event":"app.status_changed"}';
  assert.equal(signWebhookBody(body, 's3cret'),
    `sha256=${createHmac('sha256', 's3cret').update(body).digest('hex')}`);
  assert.equal(signWebhookBody(body, ''), null);
});

test('v0.8 monitor integration: record, alert webhook, history API, recovery', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'horizon-monitor-'));
  const store = new JsonStore(path.join(dir, 'horizon.json'));
  await store.init();
  let horusOnline = true;
  const webhooks = [];
  const fetchImpl = async (url, options = {}) => {
    const href = String(url);
    if (href.startsWith('https://hooks.example.test/')) {
      webhooks.push({ body: options.body, headers: options.headers });
      return { ok: true, status: 200, text: async () => '{}' };
    }
    if (href.startsWith('https://horus.example.test/')) {
      if (!horusOnline) throw new Error('connect ECONNREFUSED');
      return { ok: true, status: 200,
        text: async () => JSON.stringify({ ok: true, version: '9.9.9', status: 'ok' }) };
    }
    throw new Error(`unexpected fetch ${href}`);
  };
  const { server, monitor } = await createHorizonServer({
    store, fetchImpl, monitorIntervalSeconds: 0,
    env: {
      SESSION_SECRET: 'test-secret',
      HORIZON_APP_HORUS_URL: 'https://horus.example.test',
      HORIZON_ALERT_WEBHOOK_URL: 'https://hooks.example.test/alert',
      HORIZON_ALERT_WEBHOOK_SECRET: 'webhook-secret',
    },
  });
  t.after(() => { monitor.stop(); server.close(); });
  await new Promise((r) => server.listen(0, r));
  const base = `http://127.0.0.1:${server.address().port}`;

  let res = await fetch(`${base}/api/setup`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: 'admin@example.com',
      password: 'long-password-1', displayName: 'Admin' }),
  });
  assert.equal(res.status, 201);
  const cookie = res.headers.get('set-cookie').split(';')[0];
  const get = async (route) => {
    const r = await fetch(`${base}${route}`, { headers: { cookie } });
    return { status: r.status, body: await r.json() };
  };

  // Online baseline: recorded, no alert, tile carries real history.
  let home = await get('/api/horizon/home?refresh=1');
  let horus = home.body.tiles.find((x) => x.kind === 'horus');
  assert.equal(horus.status, 'online');
  assert.equal(horus.history.checks, 1);
  assert.equal(horus.history.uptimePct, 100);
  assert.equal(webhooks.length, 0, 'baseline never alerts');
  assert.ok(home.body.suiteHealth.some((r) => r.label === 'Health monitoring'));
  assert.ok(!JSON.stringify(home.body).includes(VERSION),
    'still no version on dashboard');

  // Goes offline: transition recorded + signed webhook fired.
  horusOnline = false;
  home = await get('/api/horizon/home?refresh=1');
  horus = home.body.tiles.find((x) => x.kind === 'horus');
  assert.equal(horus.status, 'offline');
  assert.equal(horus.history.checks, 2);
  assert.equal(horus.history.uptimePct, 50);
  assert.equal(horus.history.consecutiveFailures, 1);
  assert.equal(webhooks.length, 1);
  const payload = JSON.parse(webhooks[0].body);
  assert.equal(payload.event, 'app.status_changed');
  assert.equal(payload.app, 'horus');
  assert.equal(payload.from, 'online');
  assert.equal(payload.to, 'offline');
  assert.equal(webhooks[0].headers['x-horizon-signature'],
    signWebhookBody(webhooks[0].body, 'webhook-secret'));

  // History API: summaries + entries, unknown kind rejected, auth required.
  const history = await get('/api/horizon/health-history?kind=horus');
  assert.equal(history.status, 200);
  assert.equal(history.body.monitoring.webhookConfigured, true);
  assert.equal(history.body.summaries.horus.checks, 2);
  assert.equal(history.body.summaries.nexusrmm.uptimePct, null);
  assert.equal(history.body.entries.length, 2);
  assert.equal(history.body.entries[0].status, 'offline');
  assert.equal((await get('/api/horizon/health-history?kind=nope')).status, 400);
  res = await fetch(`${base}/api/horizon/health-history`);
  assert.equal(res.status, 401);

  // Background monitor run records recovery and alerts recovered.
  horusOnline = true;
  const run = await monitor.runOnce();
  assert.equal(run.transitions.length, 1);
  assert.equal(run.transitions[0].recovered, true);
  assert.equal(webhooks.length, 2);
  assert.equal(JSON.parse(webhooks[1].body).event, 'app.recovered');

  // Activity carries the health events.
  const activity = await get('/api/activity');
  assert.ok(activity.body.some((a) => a.kind === 'health'
    && a.title.includes('recovered')));
});
