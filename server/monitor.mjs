// Nova Horizon health monitoring (v0.8): persisted probe history,
// honest uptime from recorded checks only, and status-change alerts.
// No fake data: a tile with no recorded checks reports null uptime,
// never an invented percentage. History lives in the store's settings
// (PostgreSQL horizon_settings in production, JSON file fallback),
// capped and pruned so a 2 GB / 25 GB instance stays small.
import { createHmac } from 'node:crypto';

export const HISTORY_SETTING_KEY = 'healthHistory';
export const HISTORY_MAX_ENTRIES = 3000;
export const HISTORY_MAX_AGE_MS = 30 * 24 * 3600 * 1000;

const STATUSES = ['online', 'degraded', 'offline'];

/** One recorded probe. Not-configured tiles are never recorded. */
export function historyEntry(tile, at = new Date()) {
  if (!tile || !STATUSES.includes(tile.status)) return null;
  return {
    kind: String(tile.kind),
    name: String(tile.name || tile.kind),
    status: tile.status,
    latencyMs: Number.isFinite(tile.latencyMs) ? Math.round(tile.latencyMs) : null,
    httpStatus: Number.isFinite(tile.httpStatus) ? tile.httpStatus : null,
    checkedAt: tile.checkedAt || at.toISOString(),
  };
}

export function pruneHistory(entries, nowMs = Date.now(),
  maxEntries = HISTORY_MAX_ENTRIES, maxAgeMs = HISTORY_MAX_AGE_MS) {
  const fresh = (Array.isArray(entries) ? entries : [])
    .filter((e) => e && STATUSES.includes(e.status)
      && Number.isFinite(Date.parse(e.checkedAt))
      && nowMs - Date.parse(e.checkedAt) <= maxAgeMs);
  return fresh.slice(-maxEntries);
}

/**
 * Append entries, skipping a kind whose newest recorded check is the
 * same probe (dashboard cache hits must not inflate the check count).
 * Returns { entries, appended, transitions } where a transition is a
 * real status change against the previous recorded check for that
 * kind. The first recorded check is a baseline, never an alert.
 */
export function appendHistory(entries, newEntries, nowMs = Date.now()) {
  const out = pruneHistory(entries, nowMs);
  const appended = [];
  const transitions = [];
  for (const entry of newEntries) {
    if (!entry) continue;
    const previous = [...out].reverse().find((e) => e.kind === entry.kind);
    if (previous && previous.checkedAt === entry.checkedAt) continue;
    if (previous && previous.status !== entry.status) {
      transitions.push({
        kind: entry.kind, name: entry.name,
        from: previous.status, to: entry.status,
        recovered: entry.status === 'online',
        at: entry.checkedAt,
      });
    }
    out.push(entry);
    appended.push(entry);
  }
  return { entries: pruneHistory(out, nowMs), appended, transitions };
}

/** Uptime summary from recorded checks only; nulls when unrecorded. */
export function summarizeHistory(entries, kind) {
  const rows = (Array.isArray(entries) ? entries : [])
    .filter((e) => e && e.kind === kind);
  if (!rows.length) {
    return { checks: 0, uptimePct: null, lastStatus: null,
      lastCheckedAt: null, lastChangeAt: null, consecutiveFailures: 0,
      avgLatencyMs: null };
  }
  const online = rows.filter((e) => e.status === 'online');
  const last = rows[rows.length - 1];
  let lastChangeAt = rows[0].checkedAt;
  for (let i = rows.length - 1; i > 0; i -= 1) {
    if (rows[i - 1].status !== last.status) { lastChangeAt = rows[i].checkedAt; break; }
    if (i === 1) lastChangeAt = rows[0].checkedAt;
  }
  let consecutiveFailures = 0;
  for (let i = rows.length - 1; i >= 0; i -= 1) {
    if (rows[i].status === 'online') break;
    consecutiveFailures += 1;
  }
  const latencies = online.map((e) => e.latencyMs).filter(Number.isFinite);
  return {
    checks: rows.length,
    uptimePct: Math.round((online.length / rows.length) * 1000) / 10,
    lastStatus: last.status,
    lastCheckedAt: last.checkedAt,
    lastChangeAt,
    consecutiveFailures,
    avgLatencyMs: latencies.length
      ? Math.round(latencies.reduce((a, b) => a + b, 0) / latencies.length)
      : null,
  };
}

export function alertPayload(transition, version) {
  return {
    product: 'Nova Horizon',
    version,
    event: transition.recovered ? 'app.recovered' : 'app.status_changed',
    app: transition.kind,
    appName: transition.name,
    from: transition.from,
    to: transition.to,
    at: transition.at,
  };
}

/** HMAC-SHA256 signature header value for the alert webhook body. */
export function signWebhookBody(body, secret) {
  if (!secret) return null;
  return `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`;
}

/**
 * Background monitor: probes on an interval so history and alerts
 * keep working while nobody has the dashboard open. Overlapping runs
 * are skipped; the timer is unref'd so it never holds the process.
 * intervalSeconds <= 0 disables it (dashboard probes still record).
 */
export function createMonitor({ intervalSeconds, runOnce, log = console }) {
  const seconds = Number(intervalSeconds);
  const enabled = Number.isFinite(seconds) && seconds > 0;
  const effective = enabled ? Math.max(30, Math.trunc(seconds)) : 0;
  let timer = null;
  let running = false;
  async function tick() {
    if (running) return { skipped: true };
    running = true;
    try { return await runOnce(); } catch (error) {
      log.error?.(`[horizon] health monitor failed: ${error.message}`);
      return { error: error.message };
    } finally { running = false; }
  }
  if (enabled) {
    timer = setInterval(() => { void tick(); }, effective * 1000);
    timer.unref?.();
  }
  return {
    enabled,
    intervalSeconds: effective,
    runOnce: tick,
    stop() { if (timer) clearInterval(timer); timer = null; },
  };
}
