// Nova Horizon — own instance/container, own repo, running ON NovaCloud
// infrastructure and separate from the NovaCloud infrastructure console.
// Clients use Horizon as the suite entrance only: one login, app launcher
// tiles with real probed status, Needs attention / Suite health panels.
// Design: approved logo concept A, Apple HIG, aligned panels, wordmark on
// one line, version only in Settings > About. No fake data: unconfigured
// apps and identity say so plainly.
import { createServer as httpCreateServer } from 'node:http';
import { createServer as httpsCreateServer } from 'node:https';
import { readFileSync } from 'node:fs';
import {
  createHash, createHmac, createPublicKey, randomBytes, scryptSync,
  timingSafeEqual, verify as cryptoVerify,
} from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createStore, newId } from './store.mjs';
import { renderSVG } from 'uqr';
import { mailConfigFromEnv, sendMail } from './mailer.mjs';
import {
  DEFAULT_TEMPLATES, SAMPLE_VARS, SMTP_SETTING_KEY, TEMPLATES_SETTING_KEY,
  decryptSecret, discoverMail, effectiveTemplates, encryptSecret, isEmail, renderTemplate,
  smtpStatus, validateSmtpInput, validateTemplateInput,
} from './email.mjs';
import {
  HISTORY_SETTING_KEY, alertPayload, appendHistory, createMonitor,
  historyEntry, signWebhookBody, summarizeHistory,
} from './monitor.mjs';
import {
  APP_CATEGORIES, PERMISSIONS, PERMISSION_IDS, PLAN_IDS, TENANT_ROLES,
  appEntitled, canAdminTenant, categoryForKind, cleanGroups, cleanTenant,
  effectivePlans, entitlementsFor, groupsForUser, hasPermission, isMaster,
  launchDecision, masterIdsOf, permissionsForUser, slugify, tenantRoleOf,
  visibleTenants, visibleUsersFor,
} from './tenancy.mjs';
import {
  effectiveBilling, usageSummary, validateBillingInput,
} from './billing.mjs';

export const VERSION = '0.11.6';
const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

export const TERMS = {
  version: '2026-12-29',
  body: [
    'Nova Horizon Terms and License Conditions',
    '',
    'Nova Horizon is proprietary software of Cyverax. Access is granted only',
    'under a valid license or written authorization. You must not abuse the',
    'license, share or resell access, bypass license or security controls,',
    'copy or redistribute the software, or use it to harm others or their',
    'systems. Misuse or abuse of the license or the product may result in',
    'suspension or termination of access, and Cyverax will use all available',
    'legal remedies against abuse or misuse.',
  ].join('\n'),
};

// Suite apps shown as launcher tiles. An admin configures each app in
// Settings (persisted in horizon_settings); environment
// (HORIZON_APP_<KIND>_URL, optional _HEALTH path) is the bootstrap fallback
// until Settings saves a value. Unconfigured tiles are honest
// not-configured, never invented online states.
// Third element is the launcher category (v0.11.6); categoryForKind in
// tenancy.mjs is the single source the tiles/admin/provisioning read.
export const SUITE_APPS = [
  ['horus', 'Cyverax Horus Shield', 'security'],
  ['nexusrmm', 'NexusRMM', 'it-operations'],
  ['horussupport', 'HorusSupport', 'business'],
  ['nexuscrm', 'Nexus CRM', 'business'],
  ['novamdm', 'NovaMDM', 'it-operations'],
  ['novaecoms', 'NovaEcoms', 'commerce'],
  ['ledgerlens', 'LedgerLens', 'finance'],
  ['novacloud', 'NovaCloud', 'it-operations'],
  ['workspace', 'Nexus Workspace', 'collaboration'],
  ['novamail', 'NovaMail', 'collaboration'],
  ['sites', 'Nova Sites', 'collaboration'],
  ['lightnas', 'LightNas', 'it-operations'],
];

const b64url = (buf) => Buffer.from(buf).toString('base64url');
const sha256 = (s) => createHash('sha256').update(String(s)).digest('hex');

export function hashPassword(password) {
  const salt = randomBytes(16);
  const hash = scryptSync(String(password), salt, 64);
  return `scrypt:${salt.toString('hex')}:${hash.toString('hex')}`;
}

export function verifyPassword(password, stored) {
  if (!stored || !stored.startsWith('scrypt:')) return false;
  const [, saltHex, hashHex] = stored.split(':');
  const expected = Buffer.from(hashHex, 'hex');
  const actual = scryptSync(String(password), Buffer.from(saltHex, 'hex'), 64);
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

// RFC 6238 TOTP (SHA-1, 30s, 6 digits) — real authenticator codes.
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
export function totpSecret() {
  const bytes = randomBytes(20);
  let bits = 0; let value = 0; let out = '';
  for (const b of bytes) {
    value = (value << 8) | b; bits += 8;
    while (bits >= 5) { out += B32[(value >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}

function base32Decode(s) {
  let bits = 0; let value = 0; const out = [];
  for (const ch of String(s).toUpperCase().replace(/=+$/, '')) {
    const idx = B32.indexOf(ch);
    if (idx < 0) continue;
    value = (value << 5) | idx; bits += 5;
    if (bits >= 8) { out.push((value >>> (bits - 8)) & 255); bits -= 8; }
  }
  return Buffer.from(out);
}

export function totpCode(secret, atMs = Date.now()) {
  const counter = Math.floor(atMs / 30000);
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(counter));
  const digest = createHmac('sha1', base32Decode(secret)).update(msg).digest();
  const offset = digest[digest.length - 1] & 15;
  const code = ((digest[offset] & 127) << 24) | (digest[offset + 1] << 16)
    | (digest[offset + 2] << 8) | digest[offset + 3];
  return String(code % 1000000).padStart(6, '0');
}

export function verifyTotp(secret, code, atMs = Date.now()) {
  if (!secret || !/^\d{6}$/.test(String(code || ''))) return false;
  return [-30000, 0, 30000].some((d) => totpCode(secret, atMs + d) === String(code));
}

function publicUser(u) {
  return {
    id: u.id, email: u.email, username: u.username || null,
    displayName: u.displayName, role: u.role,
    emailVerified: Boolean(u.emailVerified),
    totpEnabled: Boolean(u.totpEnabled),
    mustChangePassword: Boolean(u.mustChangePassword),
    disabled: Boolean(u.disabled),
    isMaster: isMaster(u),
  };
}

export async function createHorizonServer(options = {}) {
  const env = options.env || process.env;
  const store = options.store || await createStore(env);
  const secret = env.SESSION_SECRET || randomBytes(32).toString('hex');
  const fetchImpl = options.fetchImpl || fetch;
  const loginAttempts = new Map(); // ip+login -> {count, until}
  const envMail = mailConfigFromEnv(env);
  const isHttps = (req) => Boolean(req.socket?.encrypted)
    || String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim() === 'https';
  const publicBase = (req) => envMail.publicUrl
    || `${isHttps(req) ? 'https' : 'http'}://${req.headers.host}`;
  // Effective SMTP: Settings > Mail (saved by an admin, password
  // encrypted at rest) wins; HORIZON_SMTP_* env is bootstrap fallback.
  // Loaded per send so saving settings takes effect without restart.
  async function mailRecord() {
    const saved = await store.getSetting(SMTP_SETTING_KEY);
    if (saved && (saved.host || saved.fromEmail)) return { record: saved, source: 'settings' };
    if (envMail.configured) {
      return { source: 'environment', record: {
        host: envMail.host, port: envMail.port, encryption: envMail.encryption,
        username: envMail.user, fromName: envMail.fromName || '',
        fromEmail: envMail.from, passwordEncrypted: envMail.pass ? 'env' : null,
        status: saved?.status, lastError: saved?.lastError,
        lastTestAt: saved?.lastTestAt, verifiedAt: saved?.verifiedAt,
      } };
    }
    return { record: saved || null, source: 'settings' };
  }
  async function mailConfig() {
    const { record, source } = await mailRecord();
    const status = smtpStatus(record, source);
    if (!status.configured) return { ...status, pass: '', publicUrl: envMail.publicUrl };
    const pass = source === 'environment' ? envMail.pass
      : record.passwordEncrypted ? decryptSecret(record.passwordEncrypted, secret) : '';
    return {
      ...status, configured: true, user: record.username || '',
      pass: pass ?? '', passwordDecryptFailed: Boolean(record.passwordEncrypted && pass === null),
      from: record.fromEmail, fromName: record.fromName || '',
      publicUrl: envMail.publicUrl,
    };
  }
  async function recordMailTest(ok, error) {
    const saved = (await store.getSetting(SMTP_SETTING_KEY)) || {};
    const now = new Date().toISOString();
    await store.setSetting(SMTP_SETTING_KEY, {
      ...saved, status: ok ? 'verified' : 'failed',
      lastError: ok ? null : String(error?.message || error || 'Test send failed').slice(0, 300),
      lastTestAt: now, verifiedAt: ok ? now : (saved.verifiedAt || null),
    });
  }
  async function sendHorizonMail(message) {
    const config = await mailConfig();
    if (!config.configured) throw new Error('SMTP is not configured on this Horizon instance');
    if (config.passwordDecryptFailed) {
      throw new Error('Saved SMTP password could not be decrypted (instance secret changed). Re-enter it in Settings > Mail.');
    }
    return sendMail(config, message,
      options.mailConnect ? { connect: options.mailConnect } : {});
  }
  async function sendTemplateMail(key, to, vars, req) {
    const stored = await store.getSetting(TEMPLATES_SETTING_KEY);
    const template = effectiveTemplates(stored)[key];
    const rendered = renderTemplate(template, vars,
      { publicUrl: req ? publicBase(req) : envMail.publicUrl });
    await sendHorizonMail({ to, ...rendered });
    return rendered;
  }

  const sign = (payload) => {
    const body = b64url(JSON.stringify(payload));
    const sig = b64url(createHmac('sha256', secret).update(body).digest());
    return `${body}.${sig}`;
  };
  const unsign = (token) => {
    if (!token || !token.includes('.')) return null;
    const [body, sig] = token.split('.');
    const expected = b64url(createHmac('sha256', secret).update(body).digest());
    if (sig.length !== expected.length
      || !timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) return null;
    try {
      const payload = JSON.parse(Buffer.from(body, 'base64url').toString());
      if (payload.exp && payload.exp < Date.now()) return null;
      return payload;
    } catch { return null; }
  };

  // Server-side session registry (v0.6): every sign-in creates a session
  // record the user can see and revoke in Settings > Account security.
  // The cookie still carries the signed payload; the record is what makes
  // per-device sign-out real. Pre-v0.6 cookies without a session id stay
  // valid until they expire (upgrade path) and are reported as legacy.
  const SESSION_TTL_MS = 7 * 24 * 3600 * 1000;
  const MAX_SESSIONS_PER_USER = 20;
  const clientIp = (req) => String(
    req.headers['x-forwarded-for'] || req.socket.remoteAddress || '',
  ).split(',')[0].trim().slice(0, 64) || null;

  async function issueSession(user, req, authMethod = 'password') {
    const active = await store.listSessions(user.id);
    // Bound growth: oldest sessions beyond the cap are revoked first.
    for (const old of active.slice(MAX_SESSIONS_PER_USER - 1)) {
      await store.revokeSession(old.id, user.id);
    }
    const now = new Date();
    const record = await store.createSession({
      id: newId(), userId: user.id,
      createdAt: now.toISOString(), lastSeenAt: now.toISOString(),
      expiresAt: new Date(now.getTime() + SESSION_TTL_MS).toISOString(),
      ip: clientIp(req),
      userAgent: String(req.headers['user-agent'] || '').slice(0, 200) || null,
      authMethod,
    });
    const token = sign({
      sub: user.id, sv: user.sessionVersion || 1, sid: record.id,
      exp: now.getTime() + SESSION_TTL_MS,
    });
    return `horizon_session=${token}; HttpOnly; Path=/; SameSite=Lax; Max-Age=${SESSION_TTL_MS / 1000}${isHttps(req) ? '; Secure' : ''}`;
  }
  const clearSessionCookie =
    'horizon_session=; HttpOnly; Path=/; SameSite=Lax; Max-Age=0';

  async function currentUser(req) {
    const cookie = req.headers.cookie || '';
    const match = cookie.match(/horizon_session=([^;]+)/);
    const payload = match && unsign(decodeURIComponent(match[1]));
    if (!payload?.sub) return null;
    const user = await store.getUserById(payload.sub);
    if (!user || user.disabled || (user.sessionVersion || 1) !== payload.sv) return null;
    if (payload.sid) {
      const record = await store.getSession(payload.sid);
      if (!record || record.userId !== user.id || record.revokedAt
        || new Date(record.expiresAt).getTime() <= Date.now()) return null;
      // Last-seen is throttled so ordinary requests do not write storage.
      if (Date.now() - new Date(record.lastSeenAt).getTime() > 5 * 60 * 1000) {
        await store.touchSession(record.id, new Date().toISOString());
      }
    }
    return { user, payload };
  }

  const envAppConfig = (kind) => {
    const key = `HORIZON_APP_${kind.toUpperCase()}`;
    return {
      url: env[`${key}_URL`] || '',
      health: env[`${key}_HEALTH`] || '/api/health',
      // SSO launch: deep-link path on the app origin where that app
      // starts its NovaGate OIDC login (e.g. /auth/novagate). Horizon
      // never mints tokens for suite apps; SSO happens at the app.
      launchPath: env[`${key}_LAUNCH_PATH`] || '',
      sso: env[`${key}_SSO`] === '1' || env[`${key}_SSO`] === 'true',
      // Deep status: optional app endpoint reporting attention/metrics.
      // The bearer token is environment-only (never stored in Settings,
      // never returned to the browser); only its presence is reported.
      statusPath: env[`${key}_STATUS_PATH`] || '',
      statusTokenConfigured: Boolean(env[`${key}_STATUS_TOKEN`]),
      // Embedded launch: only when the operator marks the app as
      // frame-embeddable (the app must also allow framing itself).
      embeddable: env[`${key}_EMBEDDABLE`] === '1'
        || env[`${key}_EMBEDDABLE`] === 'true',
      // Cloud provisioning endpoint on the app (path), called on
      // first launch to create the tenant workspace inside the app.
      provisionPath: env[`${key}_PROVISION_PATH`] || '',
      ssoSecretConfigured: Boolean(env[`${key}_SSO_SECRET`]),
    };
  };

  /** Effective suite config: Settings-saved values win over environment. */
  async function suiteConfig() {
    const saved = (await store.getSetting('suiteApps')) || {};
    const config = {};
    for (const [kind] of SUITE_APPS) {
      if (saved[kind]) {
        config[kind] = {
          url: saved[kind].url || '',
          health: saved[kind].health || '/api/health',
          launchPath: saved[kind].launchPath || '',
          sso: Boolean(saved[kind].sso),
          statusPath: saved[kind].statusPath || '',
          statusTokenConfigured: Boolean(env[`HORIZON_APP_${kind.toUpperCase()}_STATUS_TOKEN`]),
          embeddable: Boolean(saved[kind].embeddable),
          provisionPath: saved[kind].provisionPath || '',
          ssoSecretConfigured: Boolean(env[`HORIZON_APP_${kind.toUpperCase()}_SSO_SECRET`]),
          source: saved[kind].url ? 'settings' : 'not-configured',
        };
      } else {
        const fromEnv = envAppConfig(kind);
        config[kind] = { ...fromEnv, source: fromEnv.url ? 'environment' : 'not-configured' };
      }
    }
    return config;
  }

  async function workspaceNameFor(user) {
    return (await store.getSetting('workspaceName'))
      || user?.workspaceName || env.HORIZON_WORKSPACE_NAME || null;
  }

  // --- Workspaces, per-workspace/per-user app access, preferences,
  // calendar. All persisted through horizon_settings (PostgreSQL or the
  // JSON fallback), so no schema migration is needed on upgrade and a
  // v0.9.x instance keeps its users/apps/mail exactly as they were.
  const cleanAppAccess = (input) => {
    const out = {};
    if (input && typeof input === 'object') {
      for (const [kind] of SUITE_APPS) {
        if (typeof input[kind] === 'boolean') out[kind] = input[kind];
      }
    }
    return out;
  };
  const cleanUserAppAccess = (input) => {
    const out = {};
    if (input && typeof input === 'object') {
      for (const [userId, access] of Object.entries(input).slice(0, 500)) {
        const cleaned = cleanAppAccess(access);
        if (Object.keys(cleaned).length) out[String(userId).slice(0, 80)] = cleaned;
      }
    }
    return out;
  };
  async function loadWorkspaces() {
    const saved = await store.getSetting('workspaces');
    if (Array.isArray(saved) && saved.length) {
      return saved.map((w) => ({
        id: String(w.id), name: String(w.name || 'Workspace').slice(0, 120),
        description: String(w.description || '').slice(0, 400),
        createdAt: w.createdAt || null,
        memberIds: Array.isArray(w.memberIds) ? w.memberIds.map(String) : [],
        tenantId: String(w.tenantId || 'default'),
        appAccess: cleanAppAccess(w.appAccess),
        userAppAccess: cleanUserAppAccess(w.userAppAccess),
      }));
    }
    const users = await store.listUsers();
    const legacyName = await workspaceNameFor(users[0] || null);
    const initial = [{
      id: 'default', name: legacyName || 'My Workspace',
      description: '', createdAt: new Date().toISOString(),
      memberIds: users.map((u) => u.id), tenantId: 'default',
      appAccess: {}, userAppAccess: {},
    }];
    await store.setSetting('workspaces', initial);
    return initial;
  }
  async function saveWorkspaces(list) {
    await store.setSetting('workspaces', list);
    if (list[0]) await store.setSetting('workspaceName', list[0].name);
    return list;
  }
  const visibleWorkspaces = (list, user, tenants = null) => {
    if (isMaster(user)) return list;
    // Tenant isolation: workspace membership alone is not enough —
    // the user must also belong to the workspace's tenant.
    const tenantIds = tenants
      ? new Set(visibleTenants(tenants, user).map((t) => t.id)) : null;
    return list.filter((w) => w.memberIds.includes(user.id)
      && (!tenantIds || tenantIds.has(w.tenantId || 'default')));
  };
  async function activeWorkspace(user, requestedId = null) {
    const list = await loadWorkspaces();
    const { tenants } = await loadTenancy();
    const visible = visibleWorkspaces(list, user, tenants);
    const prefs = (await store.getSetting('activeWorkspaceByUser')) || {};
    const wanted = requestedId || prefs[user.id];
    const active = visible.find((w) => w.id === wanted) || visible[0] || null;
    return { list, visible, active };
  }
  // Effective access: an explicit per-user override wins, otherwise the
  // workspace switch, otherwise enabled (the pre-v0.10 behaviour).
  const appEnabledFor = (workspace, user, kind) => {
    if (!workspace) return false;
    const override = workspace.userAppAccess?.[user.id]?.[kind];
    if (typeof override === 'boolean') return override;
    if (typeof workspace.appAccess?.[kind] === 'boolean') return workspace.appAccess[kind];
    return true;
  };
  // Master invisibility: hiddenIds (master ids, for non-master
  // viewers) are removed from member lists/counts and per-user access.
  const publicWorkspace = (w, user, hiddenIds = new Set()) => ({
    id: w.id, name: w.name, description: w.description,
    tenantId: w.tenantId || 'default',
    createdAt: w.createdAt,
    memberIds: w.memberIds.filter((id) => !hiddenIds.has(id)),
    memberCount: w.memberIds.filter((id) => !hiddenIds.has(id)).length,
    appAccess: Object.fromEntries(SUITE_APPS.map(([kind]) => [
      kind, typeof w.appAccess?.[kind] === 'boolean' ? w.appAccess[kind] : true])),
    userAppAccess: Object.fromEntries(Object.entries(w.userAppAccess || {})
      .filter(([id]) => !hiddenIds.has(id))),
    enabledApps: SUITE_APPS.filter(([kind]) => appEnabledFor(w, user, kind))
      .map(([kind]) => kind),
  });
  const DEFAULT_PREFERENCES = {
    theme: 'system', density: 'comfortable', sidebarCollapsed: false,
    landingTab: 'home', timezone: '', reduceMotion: false,
  };
  async function preferencesFor(user) {
    const all = (await store.getSetting('userPreferences')) || {};
    return { ...DEFAULT_PREFERENCES, ...(all[user.id] || {}) };
  }
  async function loadCalendarEvents() {
    const saved = await store.getSetting('calendarEvents');
    return Array.isArray(saved) ? saved : [];
  }

  // --- Multi-tenancy (v0.11). Master admin (existing admin role)
  // delegates tenant organizations; tenant isolation is enforced
  // server-side on every tenant/workspace/calendar/audit read.
  const ALL_KINDS = SUITE_APPS.map(([k]) => k);
  async function deploymentMode() {
    const fromEnv = String(env.HORIZON_DEPLOYMENT_MODE || '').toLowerCase();
    if (fromEnv === 'cloud' || fromEnv === 'self-hosted') return fromEnv;
    const saved = await store.getSetting('deploymentMode');
    return saved === 'cloud' ? 'cloud' : 'self-hosted';
  }
  async function loadTenancy() {
    const plans = effectivePlans(await store.getSetting('plans'), ALL_KINDS);
    const saved = await store.getSetting('tenants');
    let tenants = Array.isArray(saved)
      ? saved.map((t) => cleanTenant(t, ALL_KINDS)).filter(Boolean) : [];
    if (!tenants.some((t) => t.id === 'default')) {
      // Upgrade path: pre-v0.11 workspaces/users join a legacy
      // default tenant with no plan assigned (unrestricted until a
      // master admin assigns one — nobody loses apps on upgrade).
      const users = await store.listUsers();
      const legacyName = await workspaceNameFor(users[0] || null);
      tenants = [{
        id: 'default', name: legacyName || 'Default tenant',
        slug: 'default', planId: null, status: 'active',
        memberRoles: Object.fromEntries(users
          .filter((u) => !isMaster(u)).map((u) => [u.id, 'member'])),
        appOverrides: {}, billing: null,
        createdAt: new Date().toISOString(), createdBy: null,
      }, ...tenants];
      await store.setSetting('tenants', tenants);
    }
    return { tenants, plans, deployment: await deploymentMode() };
  }
  const saveTenants = (tenants) => store.setSetting('tenants', tenants);
  async function loadProvisioning() {
    const saved = await store.getSetting('provisioning');
    return Array.isArray(saved) ? saved : [];
  }
  // Groups & permissions (v0.11.6), persisted like tenancy: no schema
  // migration, a pre-v0.11.6 instance simply has no groups yet.
  const loadGroups = async () => cleanGroups(
    await store.getSetting('groups'));
  const saveGroups = (groups) => store.setSetting('groups', groups);
  const hiddenMasterIdsFor = async (viewer) => (isMaster(viewer)
    ? new Set() : masterIdsOf(await store.listUsers()));
  const publicGroup = (group, users) => ({
    ...group,
    members: group.memberIds.map((id) => {
      const member = users.find((u) => u.id === id);
      return member && !isMaster(member) ? {
        id, email: member.email, displayName: member.displayName,
      } : null;
    }).filter(Boolean),
  });
  // Tenant-scoped audit log (separate from the legacy activity feed,
  // which has no tenant column). Capped; newest kept.
  async function audit(user, tenantId, action, detail = '') {
    const rows = (await store.getSetting('auditLog')) || [];
    rows.push({
      id: newId(), at: new Date().toISOString(),
      actorId: user?.id || null, actorEmail: user?.email || null,
      tenantId: tenantId || null, action, detail: String(detail).slice(0, 400),
    });
    await store.setSetting('auditLog', rows.slice(-1000));
  }
  const publicTenant = (tenant, plans, user, workspaces = []) => {
    const ent = entitlementsFor(tenant, plans, ALL_KINDS);
    return {
      id: tenant.id, name: tenant.name, slug: tenant.slug,
      planId: tenant.planId, status: tenant.status,
      createdAt: tenant.createdAt,
      role: tenantRoleOf(tenant, user),
      memberCount: Object.keys(tenant.memberRoles || {}).length,
      workspaceCount: workspaces
        .filter((w) => (w.tenantId || 'default') === tenant.id).length,
      appOverrides: tenant.appOverrides || {},
      billing: effectiveBilling(tenant),
      entitlements: ent,
    };
  };
  // SSO handoff token (HS256 JWT) signed with the per-app shared
  // secret from the environment only. No secret -> no token, said
  // plainly; Horizon never mints an unverifiable token.
  const usedJtis = new Map(); // jti -> exp ms (single-use verify)
  function mintHandoff(user, tenant, workspace, kind) {
    const appSecret = env[`HORIZON_APP_${kind.toUpperCase()}_SSO_SECRET`] || '';
    if (!appSecret) return null;
    const now = Math.floor(Date.now() / 1000);
    const header = b64url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
    const claims = {
      iss: 'nova-horizon', aud: kind, sub: user.id,
      email: user.email, name: user.displayName,
      tenantId: tenant?.id || null, tenantSlug: tenant?.slug || null,
      workspaceId: workspace?.id || null,
      role: tenantRoleOf(tenant, user) || user.role,
      iat: now, exp: now + 300, jti: newId(),
    };
    const body = b64url(JSON.stringify(claims));
    const sig = b64url(createHmac('sha256', appSecret)
      .update(`${header}.${body}`).digest());
    return { token: `${header}.${body}.${sig}`, claims };
  }
  // Auto-provision on first launch (cloud only): create the tenant's
  // Horizon workspace for this app, then call the app's provisioning
  // endpoint if one is configured. States stay honest: no endpoint
  // -> not_configured (workspace exists, app-side pending setup);
  // endpoint error -> failed with the real detail.
  async function ensureProvisioned(user, tenant, kind, config) {
    const mode = await deploymentMode();
    const records = await loadProvisioning();
    let record = records.find(
      (r) => r.tenantId === tenant.id && r.kind === kind);
    if (mode !== 'cloud') {
      return record || {
        tenantId: tenant.id, kind, status: 'not_available_self_hosted',
        detail: 'Auto-provisioning is cloud-only; this is a self-hosted Horizon instance.',
        workspaceId: null, updatedAt: null,
      };
    }
    if (record?.status === 'provisioned') return record;
    const workspaces = await loadWorkspaces();
    let workspace = record?.workspaceId
      ? workspaces.find((w) => w.id === record.workspaceId) : null;
    if (!workspace) {
      const appName = SUITE_APPS.find(([k]) => k === kind)?.[1] || kind;
      workspace = {
        id: newId(), name: `${tenant.name} — ${appName}`,
        description: `Auto-provisioned ${appName} workspace for ${tenant.name}.`,
        createdAt: new Date().toISOString(), tenantId: tenant.id,
        memberIds: [...new Set([user.id,
          ...Object.keys(tenant.memberRoles || {})])],
        appAccess: Object.fromEntries(ALL_KINDS.map((k) => [k, k === kind])),
        userAppAccess: {},
      };
      workspaces.push(workspace);
      await saveWorkspaces(workspaces);
    }
    const cfg = config[kind];
    let status; let detail;
    if (!cfg.url || !cfg.provisionPath) {
      status = 'not_configured';
      detail = 'Horizon workspace created. The app provisioning endpoint is not configured yet (set its provision path in Settings), so app-side setup is pending.';
    } else {
      try {
        const appSecret = env[`HORIZON_APP_${kind.toUpperCase()}_SSO_SECRET`] || '';
        const res = await fetchImpl(new URL(cfg.provisionPath, cfg.url), {
          method: 'POST',
          headers: { 'content-type': 'application/json',
            ...(appSecret ? { authorization: `Bearer ${appSecret}` } : {}) },
          body: JSON.stringify({
            app: kind, workspaceId: workspace.id,
            tenant: { id: tenant.id, name: tenant.name, slug: tenant.slug },
            requestedBy: { id: user.id, email: user.email },
          }),
          signal: AbortSignal.timeout(5000),
        });
        if (res.ok) {
          status = 'provisioned';
          detail = 'App confirmed the tenant workspace.';
        } else {
          status = 'failed';
          detail = `App provisioning endpoint answered HTTP ${res.status}. Retry from Provisioning.`;
        }
      } catch (error) {
        status = 'failed';
        detail = `App provisioning endpoint unreachable: ${error.message}. Retry from Provisioning.`;
      }
    }
    record = {
      id: record?.id || newId(), tenantId: tenant.id, kind, status,
      detail, workspaceId: workspace.id,
      createdAt: record?.createdAt || new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    const next = records.filter(
      (r) => !(r.tenantId === tenant.id && r.kind === kind));
    next.push(record);
    await store.setSetting('provisioning', next);
    await audit(user, tenant.id, `provision.${status}`,
      `${kind}: ${detail}`);
    return record;
  }

  // Tenant lifecycle propagation (v0.11.1): when the master suspends
  // or reactivates a tenant, tell every provisioned app (cloud only)
  // so its claimed tenant/workspace suspends too and sessions there
  // are revoked app-side. Failures are reported honestly per app;
  // the Horizon launch gate blocks launches either way.
  async function propagateLifecycle(user, tenant, action) {
    const results = [];
    if ((await deploymentMode()) !== 'cloud') return results;
    const config = await suiteConfig();
    const records = await loadProvisioning();
    // Provisioned apps get the lifecycle call; apps whose provisioning
    // never completed (e.g. NovaEcoms not configured yet) are reported
    // honestly instead of silently skipped. The launch gate blocks
    // either way.
    for (const record of records.filter(
      (r) => r.tenantId === tenant.id
        && ['provisioned', 'not_configured', 'failed'].includes(r.status))) {
      if (record.status !== 'provisioned') {
        results.push({ kind: record.kind, ok: false,
          detail: `Provisioning is ${record.status.replaceAll('_', ' ')}; app-side ${action} not sent. Horizon launches are blocked while suspended.` });
        continue;
      }
      const cfg = config[record.kind];
      if (!cfg?.url || !cfg.provisionPath) {
        results.push({ kind: record.kind, ok: false,
          detail: 'Provisioning endpoint not configured; app-side lifecycle not sent.' });
        continue;
      }
      try {
        const appSecret = env[`HORIZON_APP_${record.kind.toUpperCase()}_SSO_SECRET`] || '';
        const res = await fetchImpl(new URL(cfg.provisionPath, cfg.url), {
          method: 'POST',
          headers: { 'content-type': 'application/json',
            ...(appSecret ? { authorization: `Bearer ${appSecret}` } : {}) },
          body: JSON.stringify({ app: record.kind, action,
            tenant: { id: tenant.id, name: tenant.name, slug: tenant.slug } }),
          signal: AbortSignal.timeout(5000),
        });
        results.push({ kind: record.kind, ok: res.ok,
          detail: res.ok ? `App confirmed ${action}.`
            : `App answered HTTP ${res.status} for ${action}.` });
      } catch (error) {
        results.push({ kind: record.kind, ok: false,
          detail: `App unreachable for ${action}: ${error.message}` });
      }
    }
    for (const r of results) {
      await audit(user, tenant.id, `lifecycle.${action}.${r.ok ? 'ok' : 'failed'}`,
        `${r.kind}: ${r.detail}`);
    }
    return results;
  }

  // Tile probes are cached briefly so the dashboard does not hammer
  // every suite app on each load; ?refresh=1 on home bypasses the cache.
  const probeCache = new Map(); // kind -> {at, key, tile}
  const PROBE_CACHE_MS = 15_000;

  async function probeDeepStatus(kind, url, statusPath) {
    if (!statusPath) return null;
    const token = env[`HORIZON_APP_${kind.toUpperCase()}_STATUS_TOKEN`] || '';
    try {
      const res = await fetchImpl(new URL(statusPath, url), {
        signal: AbortSignal.timeout(3000),
        headers: token ? { authorization: `Bearer ${token}` } : {},
      });
      if (!res.ok) return { reachable: false, httpStatus: res.status, attention: null, metrics: null };
      const body = JSON.parse((await res.text()).slice(0, 16384));
      if (!body || typeof body !== 'object') {
        return { reachable: false, httpStatus: res.status, attention: null, metrics: null };
      }
      const attention = Number.isFinite(Number(body.attention)) && body.attention !== null
        && body.attention !== undefined ? Math.max(0, Math.trunc(Number(body.attention))) : null;
      let metrics = null;
      if (body.metrics && typeof body.metrics === 'object' && !Array.isArray(body.metrics)) {
        metrics = {};
        for (const [key, value] of Object.entries(body.metrics).slice(0, 8)) {
          if (typeof value === 'number' && Number.isFinite(value)) metrics[String(key).slice(0, 40)] = value;
          else if (typeof value === 'string') metrics[String(key).slice(0, 40)] = value.slice(0, 60);
        }
        if (!Object.keys(metrics).length) metrics = null;
      }
      return { reachable: true, httpStatus: res.status, attention, metrics };
    } catch {
      return { reachable: false, httpStatus: null, attention: null, metrics: null };
    }
  }

  async function probeTile(kind, name, config, refresh = false) {
    const { url, health, sso, launchPath, statusPath } = config[kind];
    const category = categoryForKind(kind);
    const base = { kind, name, category: category.id,
      categoryLabel: category.label,
      ssoConfigured: Boolean(sso && launchPath),
      deepStatusConfigured: Boolean(statusPath) };
    if (!url) {
      return { ...base, status: 'not-configured', detail: 'Not configured on this Horizon instance yet.', launchable: false };
    }
    const cacheKey = `${url}|${health}|${launchPath || ''}|${sso ? 1 : 0}|${statusPath || ''}`;
    const cached = probeCache.get(kind);
    if (!refresh && cached && cached.key === cacheKey && Date.now() - cached.at < PROBE_CACHE_MS) {
      return cached.tile;
    }
    const started = Date.now();
    let tile;
    try {
      const res = await fetchImpl(new URL(health, url), { signal: AbortSignal.timeout(3000) });
      const latencyMs = Date.now() - started;
      // Read a bounded health body: real app version/status when the
      // app reports them, never invented when it does not.
      let appVersion = null; let appStatus = null; let reportedOk = null;
      try {
        const text = (await res.text()).slice(0, 8192);
        const body = JSON.parse(text);
        if (body && typeof body === 'object') {
          appVersion = typeof body.version === 'string' ? body.version.slice(0, 40) : null;
          appStatus = typeof body.status === 'string' ? body.status.slice(0, 40) : null;
          reportedOk = typeof body.ok === 'boolean' ? body.ok : null;
        }
      } catch { /* non-JSON health body: HTTP status is the signal */ }
      const unhealthy = reportedOk === false
        || ['unhealthy', 'degraded', 'down', 'error'].includes(String(appStatus || '').toLowerCase());
      if (res.ok && !unhealthy) {
        tile = { ...base, status: 'online', detail: `Online · ${latencyMs} ms`, launchable: true,
          latencyMs, httpStatus: res.status, appVersion, appStatus, checkedAt: new Date().toISOString() };
      } else {
        tile = { ...base, status: 'degraded', launchable: true, latencyMs,
          httpStatus: res.status, appVersion, appStatus, checkedAt: new Date().toISOString(),
          detail: res.ok
            ? `Reachable but reporting ${appStatus || 'not ok'}.`
            : `Health check answered HTTP ${res.status}.` };
      }
    } catch {
      tile = { ...base, status: 'offline', detail: 'Configured, but not reachable right now.',
        launchable: true, latencyMs: Date.now() - started, httpStatus: null,
        appVersion: null, appStatus: null, checkedAt: new Date().toISOString() };
    }
    if (statusPath && tile.status !== 'offline') {
      const deep = await probeDeepStatus(kind, url, statusPath);
      tile = { ...tile, attention: deep?.attention ?? null, metrics: deep?.metrics ?? null,
        deepStatusReachable: Boolean(deep?.reachable) };
      if (deep && !deep.reachable && tile.status === 'online') {
        tile = { ...tile, status: 'degraded',
          detail: `Online, but its status endpoint is not answering${deep.httpStatus ? ` (HTTP ${deep.httpStatus})` : ''}.` };
      }
    } else {
      tile = { ...tile, attention: null, metrics: null, deepStatusReachable: null };
    }
    probeCache.set(kind, { at: Date.now(), key: cacheKey, tile });
    return tile;
  }

  // Live NovaCloud link probe (infrastructure Horizon runs on; the
  // console itself stays separate and is never linked as a tile).
  async function probeNovaCloud(refresh = false) {
    if (!env.NOVACLOUD_URL) {
      return { configured: false, reachable: false, latencyMs: null, summary: null,
        summaryConfigured: Boolean(env.NOVACLOUD_STATUS_TOKEN) };
    }
    const cached = probeCache.get('__novacloud');
    if (!refresh && cached && cached.key === env.NOVACLOUD_URL
      && Date.now() - cached.at < PROBE_CACHE_MS) return cached.tile;
    const started = Date.now();
    let result;
    try {
      const res = await fetchImpl(new URL('/api/health', env.NOVACLOUD_URL),
        { signal: AbortSignal.timeout(3000) });
      result = { configured: true, reachable: res.ok, httpStatus: res.status,
        latencyMs: Date.now() - started, checkedAt: new Date().toISOString(),
        summary: null, summaryConfigured: Boolean(env.NOVACLOUD_STATUS_TOKEN) };
      if (res.ok && env.NOVACLOUD_STATUS_TOKEN) {
        try {
          const summaryRes = await fetchImpl(
            new URL('/api/horizon/infra-summary', env.NOVACLOUD_URL), {
              signal: AbortSignal.timeout(3000),
              headers: { authorization: `Bearer ${env.NOVACLOUD_STATUS_TOKEN}` },
            });
          if (summaryRes.ok) {
            const body = JSON.parse((await summaryRes.text()).slice(0, 8192));
            const count = (v) => (Number.isFinite(Number(v)) ? Math.max(0, Math.trunc(Number(v))) : null);
            result.summary = {
              hosts: count(body.hosts), hostsOnline: count(body.hostsOnline),
              vms: count(body.vms), containers: count(body.containers),
              networks: count(body.networks), volumes: count(body.volumes),
              tenants: count(body.tenants), attention: count(body.attention),
            };
          }
        } catch { /* summary stays null; health reachability already reported */ }
      }
    } catch {
      result = { configured: true, reachable: false, httpStatus: null,
        latencyMs: Date.now() - started, checkedAt: new Date().toISOString(),
        summary: null, summaryConfigured: Boolean(env.NOVACLOUD_STATUS_TOKEN) };
    }
    probeCache.set('__novacloud', { at: Date.now(), key: env.NOVACLOUD_URL, tile: result });
    return result;
  }

  // v0.8 health monitoring: every real probe (dashboard or background
  // monitor) is recorded; uptime comes from recorded checks only.
  // Status changes write activity and, when configured, fire a signed
  // webhook (HORIZON_ALERT_WEBHOOK_URL/_SECRET, environment-only) and
  // an email to administrators (HORIZON_ALERT_EMAIL=1, needs mail).
  const alertWebhookUrl = env.HORIZON_ALERT_WEBHOOK_URL || '';
  const alertEmail = env.HORIZON_ALERT_EMAIL === '1' || env.HORIZON_ALERT_EMAIL === 'true';
  let historyCache = null;
  let historyWrite = Promise.resolve();
  async function loadHistory() {
    if (!historyCache) {
      const saved = await store.getSetting(HISTORY_SETTING_KEY);
      historyCache = Array.isArray(saved) ? saved : [];
    }
    return historyCache;
  }
  async function sendTransitionAlerts(transition) {
    const title = transition.recovered
      ? `${transition.name} recovered (online)`
      : `${transition.name} is ${transition.to}`;
    const detail = `Status changed ${transition.from} -> ${transition.to} at ${transition.at}.`;
    await activity(null, 'health', title, detail);
    if (alertWebhookUrl) {
      try {
        const body = JSON.stringify(alertPayload(transition, VERSION));
        const signature = signWebhookBody(body, env.HORIZON_ALERT_WEBHOOK_SECRET || '');
        await fetchImpl(alertWebhookUrl, {
          method: 'POST',
          headers: { 'content-type': 'application/json',
            ...(signature ? { 'x-horizon-signature': signature } : {}) },
          body, signal: AbortSignal.timeout(5000),
        });
      } catch (error) {
        console.error('[horizon] alert webhook failed:', error.message);
      }
    }
    if (alertEmail && (await mailConfig()).configured) {
      try {
        const admins = (await store.listUsers())
          .filter((u) => u.role === 'admin' && !u.disabled && u.email);
        for (const admin of admins) {
          await sendTemplateMail('alert', admin.email, {
            name: admin.displayName || admin.email, email: admin.email,
            title, detail, appUrl: envMail.publicUrl || '',
          });
        }
      } catch (error) {
        console.error('[horizon] alert email failed:', error.message);
      }
    }
  }
  function recordProbes(tiles) {
    const entries = tiles.map((t) => historyEntry(t)).filter(Boolean);
    if (!entries.length) return Promise.resolve([]);
    // Serialize writes so a dashboard load and a monitor tick cannot
    // overwrite each other's history.
    historyWrite = historyWrite.then(async () => {
      const current = await loadHistory();
      const result = appendHistory(current, entries);
      historyCache = result.entries;
      if (result.appended.length) {
        await store.setSetting(HISTORY_SETTING_KEY, result.entries);
      }
      for (const transition of result.transitions) {
        await sendTransitionAlerts(transition);
      }
      return result.transitions;
    }).catch((error) => {
      console.error('[horizon] health history failed:', error.message);
      return [];
    });
    return historyWrite;
  }
  async function monitorRunOnce() {
    const config = await suiteConfig();
    const tiles = await Promise.all(
      SUITE_APPS.map(([k, n]) => probeTile(k, n, config, true)));
    const novaCloud = await probeNovaCloud(true);
    const recorded = [...tiles];
    if (novaCloud.configured) {
      recorded.push({ kind: 'novacloud', name: 'NovaCloud',
        status: novaCloud.reachable ? 'online' : 'offline',
        latencyMs: novaCloud.latencyMs, httpStatus: novaCloud.httpStatus ?? null,
        checkedAt: novaCloud.checkedAt });
    }
    const transitions = await recordProbes(recorded);
    return { checked: recorded.filter((t) => t.status !== 'not-configured').length,
      transitions };
  }
  const monitor = createMonitor({
    intervalSeconds: options.monitorIntervalSeconds
      ?? env.HORIZON_MONITOR_INTERVAL_SECONDS ?? 300,
    runOnce: monitorRunOnce,
  });
  const monitoringStatus = () => ({
    enabled: monitor.enabled,
    intervalSeconds: monitor.intervalSeconds,
    webhookConfigured: Boolean(alertWebhookUrl),
    emailAlerts: Boolean(alertEmail), // sends only when SMTP is also configured
  });

  const novagate = {
    issuer: env.NOVAGATE_ISSUER || '',
    clientId: env.NOVAGATE_CLIENT_ID || '',
    clientSecret: env.NOVAGATE_CLIENT_SECRET || '',
    label: env.NOVAGATE_LABEL || 'NovaGate',
    get configured() { return Boolean(this.issuer && this.clientId); },
  };
  let discoveryCache = null;
  async function discovery() {
    if (discoveryCache) return discoveryCache;
    const res = await fetchImpl(`${novagate.issuer.replace(/\/$/, '')}/.well-known/openid-configuration`,
      { signal: AbortSignal.timeout(5000) });
    if (!res.ok) throw new Error(`NovaGate discovery answered HTTP ${res.status}`);
    discoveryCache = await res.json();
    return discoveryCache;
  }

  async function activity(user, kind, title, detail = '') {
    await store.addActivity({
      id: newId(), userId: user?.id || null, kind, title, detail,
      createdAt: new Date().toISOString(),
    });
  }

  function send(res, status, body, headers = {}) {
    const data = typeof body === 'string' ? body : JSON.stringify(body);
    res.writeHead(status, {
      'content-type': typeof body === 'string' ? 'text/html; charset=utf-8' : 'application/json',
      ...headers,
    });
    res.end(data);
  }

  async function readJson(req) {
    const chunks = [];
    for await (const chunk of req) {
      chunks.push(chunk);
      if (Buffer.concat(chunks).length > 1024 * 1024) throw new Error('body too large');
    }
    if (!chunks.length) return {};
    return JSON.parse(Buffer.concat(chunks).toString() || '{}');
  }

  // v0.7: HTTPS on the instance itself. The installer generates a
  // self-signed certificate (own instance trust; browsers warn until the
  // operator installs a publicly trusted certificate) and points these
  // at it. Without them the server stays plain HTTP for local dev only.
  const tlsCertFile = options.tlsCertFile || env.HORIZON_TLS_CERT_FILE || '';
  const tlsKeyFile = options.tlsKeyFile || env.HORIZON_TLS_KEY_FILE || '';
  const tlsOptions = (tlsCertFile && tlsKeyFile)
    ? { cert: readFileSync(tlsCertFile), key: readFileSync(tlsKeyFile) }
    : (options.tls || null);
  const handler = async (req, res) => {
    try {
      const url = new URL(req.url, 'http://localhost');
      const route = `${req.method} ${url.pathname}`;

      if (route === 'GET /api/health') {
        return send(res, 200, { ok: true, product: 'Nova Horizon', version: VERSION, store: store.kind, tls: Boolean(tlsOptions) });
      }

      if (route === 'GET /api/auth/config') {
        return send(res, 200, {
          setupRequired: (await store.countUsers()) === 0,
          adminTotpRequired: env.HORIZON_ADMIN_TOTP_REQUIRED === 'true',
          externalOidc: { configured: novagate.configured, label: novagate.label },
          mail: { configured: (await mailConfig()).configured, status: (await mailConfig()).status },
          store: store.kind,
        });
      }

      if (route === 'POST /api/setup') {
        if ((await store.countUsers()) > 0) {
          return send(res, 409, { error: 'This Nova Horizon instance is already set up. Sign in instead.' });
        }
        const { email, password, displayName } = await readJson(req);
        if (!email || !String(email).includes('@')) return send(res, 400, { error: 'Enter a valid email address.' });
        if (!password || String(password).length < 10) return send(res, 400, { error: 'Password must be at least 10 characters.' });
        const user = await store.createUser({
          id: newId(), email: String(email).trim().toLowerCase(),
          username: String(email).split('@')[0].toLowerCase(),
          displayName: String(displayName || email).trim(), role: 'admin',
          passwordHash: hashPassword(password), emailVerified: true,
          workspaceName: env.HORIZON_WORKSPACE_NAME || null,
          createdAt: new Date().toISOString(),
        });
        await activity(user, 'setup', 'Nova Horizon instance set up', user.email);
        return send(res, 201, { user: publicUser(user) },
          { 'set-cookie': await issueSession(user, req, 'setup') });
      }

      if (route === 'POST /api/auth/login') {
        const { email, password, totpCode: code } = await readJson(req);
        const key = `${req.socket.remoteAddress}:${String(email || '').toLowerCase()}`;
        const attempt = loginAttempts.get(key);
        if (attempt && attempt.until > Date.now()) {
          return send(res, 429, { error: 'Too many sign-in attempts. Wait a few minutes and try again.' });
        }
        const user = await store.getUserByLogin(email);
        if (!user || user.disabled || !verifyPassword(password, user.passwordHash)) {
          const next = { count: (attempt?.count || 0) + 1, until: 0 };
          if (next.count >= 8) { next.until = Date.now() + 5 * 60 * 1000; next.count = 0; }
          loginAttempts.set(key, next);
          return send(res, 401, { error: 'Email or password is incorrect.' });
        }
        if (user.totpEnabled && !verifyTotp(user.totpSecret, code)) {
          return send(res, 401, { error: 'Enter the code from your authenticator app.', code: 'totp_required' });
        }
        loginAttempts.delete(key);
        await activity(user, 'login', 'Signed in', user.email);
        return send(res, 200, { user: publicUser(user) },
          { 'set-cookie': await issueSession(user, req, 'password') });
      }

      if (route === 'POST /api/auth/logout') {
        const match = (req.headers.cookie || '').match(/horizon_session=([^;]+)/);
        const payload = match && unsign(decodeURIComponent(match[1]));
        if (payload?.sid && payload?.sub) {
          await store.revokeSession(payload.sid, payload.sub);
        }
        return send(res, 200, { ok: true }, { 'set-cookie': clearSessionCookie });
      }

      if (route === 'POST /api/auth/forgot-password') {
        const { email } = await readJson(req);
        if (!(await mailConfig()).configured) {
          // Honest: no mail sender is configured inside Horizon itself.
          return send(res, 200, {
            message: 'If that account exists, a reset link can be sent once NovaMail/SMTP is configured for this instance. Ask your administrator to reset it meanwhile.',
          });
        }
        const key = `forgot:${req.socket.remoteAddress}:${String(email || '').toLowerCase()}`;
        const attempt = loginAttempts.get(key);
        if (!attempt || attempt.until <= Date.now()) {
          loginAttempts.set(key, { count: 0, until: Date.now() + 60 * 1000 });
          const user = email ? await store.getUserByLogin(email) : null;
          if (user && !user.disabled && user.passwordHash) {
            const token = b64url(randomBytes(32));
            await store.updateUser(user.id, {
              resetTokenHash: sha256(token),
              resetExpiresAt: new Date(Date.now() + 3600 * 1000).toISOString(),
            });
            try {
              await sendTemplateMail('forgot_password', user.email, {
                name: user.displayName || user.email, email: user.email,
                resetUrl: `${publicBase(req)}/?resetToken=${token}`,
                expiresIn: '1 hour',
              }, req);
              await activity(user, 'security', 'Password reset email sent', user.email);
            } catch (error) {
              console.error('[horizon] reset email failed:', error.message);
              await activity(user, 'security', 'Password reset email failed', error.message.slice(0, 200));
            }
          }
        }
        // Same answer whether or not the account exists.
        return send(res, 200, {
          message: 'If that account exists, a password reset link has been sent to its email address.',
        });
      }

      if (route === 'POST /api/auth/reset-password') {
        const { token, newPassword } = await readJson(req);
        if (!token || !newPassword || String(newPassword).length < 10) {
          return send(res, 400, { error: 'Reset token and a password of at least 10 characters are required.' });
        }
        // Tokens are issued by an administrator and stored hashed; the
        // lookup runs in whichever store is configured (PG or JSON).
        const candidate = await store.getUserByTokenHash('reset', sha256(token));
        const user = candidate && !candidate.disabled
          && candidate.resetExpiresAt && new Date(candidate.resetExpiresAt) > new Date()
          ? candidate : null;
        if (!user) return send(res, 400, { error: 'That reset link is invalid or expired.' });
        await store.updateUser(user.id, {
          passwordHash: hashPassword(newPassword), resetTokenHash: null,
          resetExpiresAt: null, sessionVersion: (user.sessionVersion || 1) + 1,
        });
        await store.revokeUserSessions(user.id);
        return send(res, 200, { message: 'Password updated. Sign in with your new password.' });
      }

      if (route === 'POST /api/auth/verify-email') {
        const { token } = await readJson(req);
        const user = token
          ? await store.getUserByTokenHash('verify', sha256(token)) : null;
        if (!user) return send(res, 400, { error: 'That verification link is invalid.' });
        await store.updateUser(user.id, { emailVerified: true, verifyTokenHash: null });
        return send(res, 200, { message: 'Email verified.' });
      }

      // NovaGate SSO (OIDC authorization code + PKCE). Horizon is the
      // relying party; NovaGate inside NovaCloud is the identity provider.
      if (route === 'GET /api/auth/external/start') {
        if (!novagate.configured) {
          return send(res, 501, { error: 'NovaGate single sign-on is not configured on this Horizon instance yet.' });
        }
        const disc = await discovery();
        const verifier = b64url(randomBytes(32));
        const challenge = b64url(createHash('sha256').update(verifier).digest());
        const state = b64url(randomBytes(16));
        const redirectUri = env.NOVAGATE_REDIRECT_URI
          || `${url.protocol}//${req.headers.host}/api/auth/external/callback`;
        const authUrl = new URL(disc.authorization_endpoint);
        authUrl.searchParams.set('response_type', 'code');
        authUrl.searchParams.set('client_id', novagate.clientId);
        authUrl.searchParams.set('redirect_uri', redirectUri);
        authUrl.searchParams.set('scope', 'openid profile email');
        authUrl.searchParams.set('state', state);
        authUrl.searchParams.set('code_challenge', challenge);
        authUrl.searchParams.set('code_challenge_method', 'S256');
        const pending = sign({ pendingOidc: { verifier, state, redirectUri }, exp: Date.now() + 10 * 60 * 1000 });
        res.writeHead(302, {
          location: authUrl.toString(),
          'set-cookie': `horizon_oidc=${pending}; HttpOnly; Path=/; SameSite=Lax; Max-Age=600`,
        });
        return res.end();
      }

      if (route === 'GET /api/auth/external/callback') {
        if (!novagate.configured) return send(res, 501, { error: 'NovaGate SSO is not configured.' });
        const cookie = (req.headers.cookie || '').match(/horizon_oidc=([^;]+)/);
        const pending = cookie && unsign(decodeURIComponent(cookie[1]))?.pendingOidc;
        if (!pending || pending.state !== url.searchParams.get('state')) {
          return send(res, 400, { error: 'Single sign-on state did not match. Start again from the sign-in page.' });
        }
        const disc = await discovery();
        const tokenRes = await fetchImpl(disc.token_endpoint, {
          method: 'POST',
          headers: { 'content-type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({
            grant_type: 'authorization_code',
            code: url.searchParams.get('code') || '',
            redirect_uri: pending.redirectUri,
            client_id: novagate.clientId,
            client_secret: novagate.clientSecret,
            code_verifier: pending.verifier,
          }),
          signal: AbortSignal.timeout(8000),
        });
        if (!tokenRes.ok) return send(res, 502, { error: 'NovaGate did not complete sign-in.' });
        const tokens = await tokenRes.json();
        const claims = await verifyIdToken(tokens.id_token, disc, novagate);
        const email = String(claims.email || claims.preferred_username || '').toLowerCase();
        if (!email) return send(res, 502, { error: 'NovaGate did not return an email claim.' });
        let user = await store.getUserByLogin(email);
        if (user?.disabled) {
          return send(res, 403, { error: 'This account is disabled. Ask your administrator.' });
        }
        if (!user) {
          user = await store.createUser({
            id: newId(), email, username: email.split('@')[0],
            displayName: claims.name || email,
            role: (await store.countUsers()) === 0 ? 'admin' : 'member',
            passwordHash: null, emailVerified: Boolean(claims.email_verified),
            workspaceName: env.HORIZON_WORKSPACE_NAME || null,
            createdAt: new Date().toISOString(),
          });
        }
        await activity(user, 'login', 'Signed in with NovaGate', email);
        res.writeHead(302, {
          location: '/',
          'set-cookie': [await issueSession(user, req, 'novagate'),
            'horizon_oidc=; HttpOnly; Path=/; SameSite=Lax; Max-Age=0'],
        });
        return res.end();
      }

      // SSO handoff verification (app server-to-server): the app
      // presents its shared secret; Horizon verifies signature,
      // audience, expiry, and single use. See docs/SSO-HANDOFF.md.
      if (route === 'POST /api/horizon/sso/verify') {
        const { app, token } = await readJson(req);
        const kind = String(app || '');
        if (!SUITE_APPS.some(([k]) => k === kind)) {
          return send(res, 404, { ok: false, error: 'Unknown Nova app.' });
        }
        const appSecret = env[`HORIZON_APP_${kind.toUpperCase()}_SSO_SECRET`] || '';
        if (!appSecret) {
          return send(res, 501, { ok: false, configured: false,
            error: 'SSO handoff is not configured for this app (no shared secret set on Horizon).' });
        }
        const presented = String(req.headers['x-horizon-app-secret'] || '');
        if (presented.length !== appSecret.length
          || !timingSafeEqual(Buffer.from(presented), Buffer.from(appSecret))) {
          return send(res, 401, { ok: false, error: 'App secret did not match.' });
        }
        const parts = String(token || '').split('.');
        if (parts.length !== 3) return send(res, 400, { ok: false, error: 'Malformed token.' });
        const expected = b64url(createHmac('sha256', appSecret)
          .update(`${parts[0]}.${parts[1]}`).digest());
        if (parts[2].length !== expected.length
          || !timingSafeEqual(Buffer.from(parts[2]), Buffer.from(expected))) {
          return send(res, 401, { ok: false, error: 'Token signature did not verify.' });
        }
        let claims;
        try {
          claims = JSON.parse(Buffer.from(parts[1], 'base64url').toString());
        } catch { return send(res, 400, { ok: false, error: 'Malformed token claims.' }); }
        if (claims.aud !== kind || claims.iss !== 'nova-horizon') {
          return send(res, 401, { ok: false, error: 'Token audience/issuer mismatch.' });
        }
        if (!claims.exp || claims.exp * 1000 <= Date.now()) {
          return send(res, 401, { ok: false, error: 'Token expired. Launch the app again from Horizon.' });
        }
        if (usedJtis.has(claims.jti)) {
          return send(res, 401, { ok: false, error: 'Token already used (single-use handoff).' });
        }
        usedJtis.set(claims.jti, claims.exp * 1000);
        for (const [jti, exp] of usedJtis) {
          if (exp <= Date.now()) usedJtis.delete(jti);
        }
        return send(res, 200, { ok: true, claims });
      }

      // Everything below requires a Horizon session.
      const session = await currentUser(req);
      if (url.pathname.startsWith('/api/')) {
        if (!session) return send(res, 401, { error: 'Sign in to Nova Horizon.' });
        const { user } = session;

        if (route === 'GET /api/auth/me') return send(res, 200, { user: publicUser(user) });

        if (route === 'GET /api/auth/sessions') {
          const sessions = await store.listSessions(user.id);
          return send(res, 200, {
            legacyCurrent: !session.payload.sid,
            sessions: sessions.map((record) => ({
              id: record.id,
              createdAt: record.createdAt, lastSeenAt: record.lastSeenAt,
              expiresAt: record.expiresAt, ip: record.ip,
              userAgent: record.userAgent, authMethod: record.authMethod,
              current: record.id === session.payload.sid,
            })),
          });
        }

        if (route === 'POST /api/auth/sessions/revoke-others') {
          await readJson(req);
          if (session.payload.sid) {
            const revoked = await store.revokeUserSessions(user.id, session.payload.sid);
            await activity(user, 'security', 'Signed out other devices', `${revoked} session(s)`);
            return send(res, 200, { ok: true, revoked });
          }
          // Legacy (pre-registry) cookie: bump the session version so old
          // cookies die, revoke registered sessions, and hand this device
          // a fresh registered session so it stays signed in.
          const updated = await store.updateUser(user.id, {
            sessionVersion: (user.sessionVersion || 1) + 1,
          });
          const revoked = await store.revokeUserSessions(user.id);
          await activity(user, 'security', 'Signed out other devices', `${revoked} session(s) + legacy cookies`);
          return send(res, 200, { ok: true, revoked },
            { 'set-cookie': await issueSession(updated, req, 'password') });
        }

        const sessionRevokeMatch = url.pathname.match(
          /^\/api\/auth\/sessions\/([^/]+)\/revoke$/);
        if (req.method === 'POST' && sessionRevokeMatch) {
          await readJson(req);
          const targetId = decodeURIComponent(sessionRevokeMatch[1]);
          const revoked = await store.revokeSession(targetId, user.id);
          if (!revoked) return send(res, 404, { error: 'That session was not found or is already signed out.' });
          await activity(user, 'security', 'Session signed out', targetId === session.payload.sid ? 'current device' : 'another device');
          if (targetId === session.payload.sid) {
            return send(res, 200, { ok: true, current: true },
              { 'set-cookie': clearSessionCookie });
          }
          return send(res, 200, { ok: true, current: false });
        }

        if (route === 'POST /api/auth/change-password') {
          const { currentPassword, newPassword } = await readJson(req);
          if (!verifyPassword(currentPassword, user.passwordHash)) {
            return send(res, 400, { error: 'Current password is incorrect.' });
          }
          if (!newPassword || String(newPassword).length < 10) {
            return send(res, 400, { error: 'New password must be at least 10 characters.' });
          }
          const updated = await store.updateUser(user.id, {
            passwordHash: hashPassword(newPassword), mustChangePassword: false,
            sessionVersion: (user.sessionVersion || 1) + 1,
          });
          // Changing the password signs out every other device; this
          // device gets a fresh registered session.
          await store.revokeUserSessions(user.id);
          await activity(user, 'security', 'Password changed', user.email);
          return send(res, 200, { ok: true },
            { 'set-cookie': await issueSession(updated, req, 'password') });
        }

        if (route === 'POST /api/auth/email-verification/request') {
          await readJson(req);
          if (user.emailVerified) return send(res, 200, { message: 'Your email is already verified.' });
          if (!(await mailConfig()).configured) {
            // Honest state, never a block or a loop: the account keeps
            // working; an admin configures SMTP in Settings > Mail.
            return send(res, 200, {
              ok: false, configured: false, status: 'not_configured',
              message: 'Email sending is not configured yet, so no verification email was sent. Your account still works; ask an administrator to configure SMTP in Settings > Mail.',
            });
          }
          const token = b64url(randomBytes(32));
          await store.updateUser(user.id, { verifyTokenHash: sha256(token) });
          try {
            await sendTemplateMail('verify_email', user.email, {
              name: user.displayName || user.email, email: user.email,
              verifyUrl: `${publicBase(req)}/?verifyToken=${token}`,
            }, req);
          } catch (error) {
            return send(res, 502, { error: `Verification email could not be sent: ${error.message}` });
          }
          await activity(user, 'security', 'Verification email sent', user.email);
          return send(res, 200, { message: 'Verification email sent. Check your inbox.' });
        }

        if (route === 'POST /api/auth/totp/enroll') {
          const { password } = await readJson(req);
          if (!verifyPassword(password, user.passwordHash)) {
            return send(res, 400, { error: 'Enter your current password to set up two-factor authentication.' });
          }
          const secretValue = totpSecret();
          await store.updateUser(user.id, { totpSecret: secretValue, totpEnabled: false });
          const label = encodeURIComponent(`Nova Horizon:${user.email}`);
          const otpauthUrl = `otpauth://totp/${label}?secret=${secretValue}`
            + '&issuer=Nova%20Horizon&algorithm=SHA1&digits=6&period=30';
          // QR first (scan it), manual secret as backup. The SVG is
          // generated locally; the secret never leaves this instance.
          return send(res, 200, {
            secret: secretValue, otpauthUrl,
            qrSvg: renderSVG(otpauthUrl, { border: 2 }),
          });
        }

        if (route === 'POST /api/auth/totp/confirm') {
          const { code } = await readJson(req);
          if (!verifyTotp(user.totpSecret, code)) {
            return send(res, 400, { error: 'That code did not match. Check your authenticator app and try again.' });
          }
          await store.updateUser(user.id, { totpEnabled: true });
          await activity(user, 'security', 'Two-factor authentication enabled', user.email);
          return send(res, 200, { ok: true });
        }

        if (route === 'POST /api/auth/totp/disable') {
          const { password, code } = await readJson(req);
          if (!verifyPassword(password, user.passwordHash) || !verifyTotp(user.totpSecret, code)) {
            return send(res, 400, { error: 'Password or two-factor code is incorrect.' });
          }
          await store.updateUser(user.id, { totpEnabled: false, totpSecret: null });
          return send(res, 200, { ok: true });
        }

        if (route === 'POST /api/auth/totp/complete') {
          const { code } = await readJson(req);
          if (!user.totpEnabled || !verifyTotp(user.totpSecret, code)) {
            return send(res, 400, { error: 'That code did not match.' });
          }
          return send(res, 200, { ok: true });
        }

        if (route === 'GET /api/horizon/home') {
          const refresh = url.searchParams.get('refresh') === '1';
          const config = await suiteConfig();
          const { visible, active } = await activeWorkspace(
            user, url.searchParams.get('workspaceId'));
          const [allTiles, novaCloud] = await Promise.all([
            Promise.all(SUITE_APPS.map(([k, n]) => probeTile(k, n, config, refresh))),
            probeNovaCloud(refresh),
          ]);
          const { tenants, plans, deployment } = await loadTenancy();
          const tenant = tenants.find(
            (t) => t.id === (active?.tenantId || 'default')) || tenants[0] || null;
          const ent = entitlementsFor(tenant, plans, ALL_KINDS);
          const provisionRecords = await loadProvisioning();
          const tiles = allTiles
            .filter((t) => appEnabledFor(active, user, t.kind))
            .map((t) => {
              const entitled = appEntitled(tenant, plans, ALL_KINDS, t.kind);
              const record = provisionRecords.find(
                (r) => r.tenantId === tenant?.id && r.kind === t.kind);
              return { ...t, entitled, locked: !entitled,
                planName: ent.planName,
                embeddable: Boolean(config[t.kind].embeddable),
                provisionState: record?.status
                  || (deployment === 'cloud' ? 'not_started'
                    : 'not_available_self_hosted'),
                launchable: t.launchable && entitled
                  && tenant?.status !== 'suspended'
                  && effectiveBilling(tenant).allowed };
            });
          await recordProbes(tiles);
          const history = await loadHistory();
          for (const tile of tiles) tile.history = summarizeHistory(history, tile.kind);
          const online = tiles.filter((t) => t.status === 'online').length;
          const configured = tiles.filter((t) => t.status !== 'not-configured').length;
          const needsAttention = [];
          if (user.termsVersion !== TERMS.version) {
            needsAttention.push({ severity: 'medium', title: 'Accept the current terms', detail: 'Review and accept the Nova Horizon terms in Settings.' });
          }
          for (const t of tiles.filter((x) => x.status === 'offline' || x.status === 'degraded')) {
            needsAttention.push({ severity: 'high', title: `${t.name} needs attention`, detail: t.detail });
          }
          for (const t of tiles.filter((x) => typeof x.attention === 'number' && x.attention > 0)) {
            needsAttention.push({ severity: 'medium', title: `${t.name} reports ${t.attention} item(s) needing attention`,
              detail: 'Reported by the app itself through its Horizon status endpoint.' });
          }
          if (novaCloud.summary && typeof novaCloud.summary.attention === 'number'
            && novaCloud.summary.attention > 0) {
            needsAttention.push({ severity: 'high', title: 'NovaCloud infrastructure needs attention',
              detail: 'NovaCloud reports its compute host(s) offline in its Horizon summary.' });
          }
          if (user.role === 'admin' && !(await mailConfig()).configured) {
            needsAttention.push({ severity: 'medium', title: 'Finish mail setup', detail: 'Password-reset and verification emails cannot be sent until SMTP (NovaMail) is configured for this instance. See Settings > Mail.' });
          }
          if (user.role === 'admin' && configured === 0) {
            needsAttention.push({ severity: 'medium', title: 'Finish suite setup', detail: 'Connect your Nova apps in Settings so their tiles go live.' });
          }
          for (const r of provisionRecords.filter(
            (x) => x.tenantId === tenant?.id
              && ['failed', 'not_configured'].includes(x.status))) {
            needsAttention.push({ severity: r.status === 'failed' ? 'high' : 'medium',
              title: `${SUITE_APPS.find(([k]) => k === r.kind)?.[1] || r.kind} provisioning ${r.status.replaceAll('_', ' ')}`,
              detail: r.detail });
          }
          const homeBilling = effectiveBilling(tenant);
          if (homeBilling.attention) {
            needsAttention.push({ severity: homeBilling.allowed ? 'medium' : 'high',
              title: `${tenant.name} billing: ${homeBilling.status.replaceAll('_', ' ')}`,
              detail: homeBilling.detail });
          }
          if (tenant?.status === 'suspended') {
            needsAttention.push({ severity: 'high', title: `${tenant.name} is suspended`,
              detail: 'App launches are blocked until the master administrator reactivates this tenant.' });
          }
          if (novaCloud.configured && !novaCloud.reachable) {
            needsAttention.push({ severity: 'high', title: 'NovaCloud needs attention', detail: 'Horizon is linked to NovaCloud but its health check is not answering.' });
          }
          const ssoReady = tiles.filter((t) => t.status !== 'not-configured' && t.ssoConfigured).length;
          if (user.role === 'admin' && novagate.configured && configured > 0 && ssoReady < configured) {
            needsAttention.push({ severity: 'medium', title: 'Finish SSO launch setup', detail: `${configured - ssoReady} configured app(s) have no NovaGate SSO launch path yet. Set each app's SSO launch path in Settings.` });
          }
          const homeHidden = await hiddenMasterIdsFor(user);
          const homeGroups = await loadGroups();
          return send(res, 200, {
            user: { ...publicUser(user),
              permissions: permissionsForUser(user, homeGroups),
              groups: groupsForUser(user, homeGroups).map((g) => g.name) },
            workspaceName: active ? active.name : await workspaceNameFor(user),
            workspaces: visible.map((w) => publicWorkspace(w, user, homeHidden)),
            categories: APP_CATEGORIES.map((c) => ({ ...c,
              apps: tiles.filter((t) => t.category === c.id)
                .map((t) => t.kind) })).filter((c) => c.apps.length),
            activeWorkspaceId: active ? active.id : null,
            preferences: await preferencesFor(user),
            disabledApps: SUITE_APPS
              .filter(([kind]) => !appEnabledFor(active, user, kind))
              .map(([kind, name]) => ({ kind, name,
                category: categoryForKind(kind).id,
                categoryLabel: categoryForKind(kind).label })),
            tagline: 'Endless solutions. Endless support.',
            deploymentMode: deployment,
            tenant: tenant ? publicTenant(tenant, plans, user,
              (await loadWorkspaces())) : null,
            tenants: visibleTenants(tenants, user)
              .map((t) => publicTenant(t, plans, user, [])),
            tiles, needsAttention,
            suiteHealth: [
              { label: 'Apps online', value: `${online} of ${configured} configured` },
              { label: 'Apps configured', value: `${configured} of ${tiles.length}` },
              { label: 'SSO launch', value: `${ssoReady} of ${configured} configured apps` },
              { label: 'NovaGate SSO', value: novagate.configured ? 'Configured' : 'Not configured' },
              { label: 'NovaCloud link', value: !novaCloud.configured ? 'Not linked'
                : novaCloud.reachable ? `Reachable · ${novaCloud.latencyMs} ms` : 'Unreachable' },
              { label: 'Apps needing attention', value: `${tiles.filter((t) => typeof t.attention === 'number' && t.attention > 0).length} of ${tiles.filter((t) => t.deepStatusConfigured).length} reporting` },
              ...(novaCloud.summary ? [{
                label: 'NovaCloud infrastructure',
                value: `${novaCloud.summary.hostsOnline ?? '—'} of ${novaCloud.summary.hosts ?? '—'} hosts · ${novaCloud.summary.vms ?? '—'} VMs · ${novaCloud.summary.containers ?? '—'} containers · ${novaCloud.summary.networks ?? '—'} networks`,
              }] : []),
              { label: 'Mail sending', value: (await mailConfig()).status.replaceAll('_', ' ') },
              { label: 'Health monitoring', value: monitor.enabled
                ? `Every ${monitor.intervalSeconds}s${alertWebhookUrl ? ' · webhook alerts' : ''}${alertEmail ? ' · email alerts when SMTP configured' : ''}`
                : 'Dashboard checks only' },
              { label: 'Tenant', value: tenant ? `${tenant.name} · ${ent.planName}${ent.priceLabel ? ` · ${ent.priceLabel}` : ''}` : '—' },
              { label: 'Deployment', value: deployment === 'cloud' ? 'Cloud (auto-provisioning on)' : 'Self-hosted (no auto-provisioning)' },
              { label: 'Storage', value: store.kind === 'postgresql' ? 'PostgreSQL' : 'Local file (configure PostgreSQL)' },
            ],
            infrastructure: {
              label: 'NovaCloud',
              configured: novaCloud.configured,
              reachable: novaCloud.reachable,
              latencyMs: novaCloud.latencyMs,
              detail: !novaCloud.configured
                ? 'NovaCloud is not linked to this Horizon instance yet (set NOVACLOUD_URL).'
                : novaCloud.reachable
                  ? 'Nova Horizon is running on NovaCloud infrastructure; the infrastructure console stays separate.'
                  : 'Linked to NovaCloud, but its health check is not answering right now.',
              summary: novaCloud.summary || null,
              summaryConfigured: Boolean(novaCloud.summaryConfigured),
            },
            termsAccepted: user.termsVersion === TERMS.version,
          });
        }

        const launchMatch = url.pathname.match(/^\/api\/horizon\/apps\/([a-z]+)\/launch$/);
        if (req.method === 'POST' && launchMatch) {
          const kind = launchMatch[1];
          const app = SUITE_APPS.find(([k]) => k === kind);
          if (!app) return send(res, 404, { error: 'Unknown Nova app.' });
          const { active } = await activeWorkspace(user);
          if (!appEnabledFor(active, user, kind)) {
            return send(res, 403, {
              error: `${app[1]} is turned off for you in ${active ? active.name : 'this workspace'}. Ask an administrator to enable it in Settings > Workspaces.`,
            });
          }
          const config = await suiteConfig();
          const { tenants, plans, deployment } = await loadTenancy();
          const tenant = tenants.find(
            (t) => t.id === (active?.tenantId || 'default')) || tenants[0];
          const records = await loadProvisioning();
          const existing = records.find(
            (r) => r.tenantId === tenant.id && r.kind === kind);
          const decision = launchDecision({
            tenant, plans, allKinds: ALL_KINDS, kind,
            appConfigured: Boolean(config[kind].url),
            deploymentMode: deployment, provisionRecord: existing,
            billing: effectiveBilling(tenant),
          });
          if (!decision.allowed) {
            await audit(user, tenant.id, 'launch.denied',
              `${kind}: ${decision.error}`);
            return send(res, decision.status,
              { error: decision.error, code: decision.code || null });
          }
          // First click in cloud mode auto-provisions the tenant
          // workspace for this entitled app (honest states inside).
          const provision = await ensureProvisioned(user, tenant, kind, config);
          const { url: appUrl, launchPath, sso, embeddable } = config[kind];
          const ent = entitlementsFor(tenant, plans, ALL_KINDS);
          const handoff = ent.features.ssoHandoff
            ? mintHandoff(user, tenant, active, kind) : null;
          // Deliver the handoff token to the app in the URL fragment
          // (v0.11.1): fragments are never sent to a server or logged,
          // the app console exchanges it at POST /api/horizon/sso and
          // strips it. Without this the minted token never reached
          // the app and embedded launch could not sign anyone in.
          const baseLaunchUrl = launchPath
            ? new URL(launchPath, appUrl).toString() : appUrl;
          const launchUrl = handoff
            ? `${baseLaunchUrl}#horizon_token=${encodeURIComponent(handoff.token)}`
            : baseLaunchUrl;
          const embedAllowed = Boolean(embeddable && ent.features.embeddedLaunch);
          const mode = embedAllowed ? 'embedded'
            : (sso && launchPath ? 'sso' : 'direct');
          await activity(user, 'launch', `Opened ${app[1]} (${mode})`, launchUrl);
          await audit(user, tenant.id, 'launch',
            `${kind} via ${mode}; provisioning ${provision.status}`);
          return send(res, 200, {
            url: launchUrl, mode, kind,
            category: categoryForKind(kind).id,
            categoryLabel: categoryForKind(kind).label,
            embed: { allowed: embedAllowed, url: embedAllowed ? launchUrl : null,
              note: embedAllowed
                ? 'Opens inside Horizon. If the app refuses framing, use Open full window.'
                : 'This app is not marked embeddable; it opens from the Horizon shell.' },
            provisioning: provision,
            handoff: handoff
              ? { configured: true, token: handoff.token,
                  expiresAt: new Date(handoff.claims.exp * 1000).toISOString(),
                  audience: kind, tenantId: tenant.id,
                  verifyPath: '/api/horizon/sso/verify' }
              : { configured: false,
                  reason: !ent.features.ssoHandoff
                    ? `SSO handoff is not included in the ${ent.planName} plan.`
                    : 'No per-app SSO shared secret is configured on Horizon yet.' },
            note: mode === 'embedded'
              ? `Opening ${app[1]} inside Horizon.`
              : mode === 'sso'
                ? `Opening ${app[1]} through NovaGate SSO.`
                : `${app[1]} has no SSO launch path configured yet; opening it directly.`,
          });
        }

        // --- Admin full setup: suite apps, workspace, people. Settings
        // values persist in the store and win over environment bootstrap.
        const adminOnly = () => {
          if (user.role !== 'admin') {
            send(res, 403, { error: 'Only a Nova Horizon administrator can change setup.' });
            return false;
          }
          return true;
        };
        // Group permission gate (v0.11.6): master always passes; a
        // member passes only with the named permission from a group.
        const requirePermission = async (permission) => {
          if (isMaster(user)) return true;
          if (hasPermission(user, permission, await loadGroups())) {
            return true;
          }
          send(res, 403, { error: `You do not have the ${permission} permission. Ask the master administrator.` });
          return false;
        };

        if (route === 'GET /api/horizon/admin/config') {
          const configGroups = await loadGroups();
          const myPermissions = permissionsForUser(user, configGroups);
          if (!isMaster(user) && !myPermissions.length) {
            return send(res, 403, { error: 'Only a Nova Horizon administrator can change setup.' });
          }
          const config = await suiteConfig();
          const allUsers = await store.listUsers();
          const users = visibleUsersFor(user, allUsers);
          const tenancy = await loadTenancy();
          const allWorkspaces = await loadWorkspaces();
          const configHidden = await hiddenMasterIdsFor(user);
          return send(res, 200, {
            permissions: PERMISSIONS,
            myPermissions,
            categories: APP_CATEGORIES,
            groups: (isMaster(user)
              || myPermissions.includes('groups.manage'))
              ? configGroups.map((g) => publicGroup(g, allUsers)) : [],
            workspaceName: await workspaceNameFor(user),
            // Mail/templates stay master-only; a group permission
            // holder sees only the areas their permissions cover.
            mail: isMaster(user)
              ? smtpStatus((await mailRecord()).record, (await mailRecord()).source)
              : { status: 'not_configured', configured: false,
                detail: 'Mail settings are managed by the master administrator.' },
            emailTemplates: isMaster(user)
              ? Object.values(effectiveTemplates(
                await store.getSetting(TEMPLATES_SETTING_KEY))) : [],
            monitoring: monitoringStatus(),
            workspaces: (isMaster(user) ? allWorkspaces
              : visibleWorkspaces(allWorkspaces, user, tenancy.tenants))
              .map((w) => publicWorkspace(w, user, configHidden)),
            preferences: await preferencesFor(user),
            deploymentMode: await deploymentMode(),
            tenants: visibleTenants(tenancy.tenants, user)
              .map((t) => publicTenant(t, tenancy.plans, user, allWorkspaces)),
            plans: tenancy.plans,
            apps: (isMaster(user)
              || myPermissions.includes('apps.configure'))
              ? SUITE_APPS.map(([kind, name]) => ({ kind, name,
                category: categoryForKind(kind).id,
                categoryLabel: categoryForKind(kind).label,
                ...config[kind] })) : [],
            users: (isMaster(user)
              || myPermissions.includes('users.manage')
              || myPermissions.includes('groups.manage'))
              ? users.map((u) => ({
              ...publicUser(u), createdAt: u.createdAt || null,
              termsAccepted: u.termsVersion === TERMS.version,
              groups: groupsForUser(u, configGroups)
                .map((g) => ({ id: g.id, name: g.name })),
              permissions: permissionsForUser(u, configGroups),
            })) : [],
          });
        }

        if (route === 'PUT /api/horizon/admin/apps') {
          if (!(await requirePermission('apps.configure'))) return;
          const { apps } = await readJson(req);
          if (!apps || typeof apps !== 'object') {
            return send(res, 400, { error: 'Send the suite app configuration.' });
          }
          const saved = { ...((await store.getSetting('suiteApps')) || {}) };
          for (const [kind, value] of Object.entries(apps)) {
            if (!SUITE_APPS.some(([k]) => k === kind)) {
              return send(res, 400, { error: `Unknown Nova app: ${kind}` });
            }
            const appUrl = String(value?.url || '').trim();
            const health = String(value?.health || '/api/health').trim() || '/api/health';
            if (appUrl) {
              let parsed;
              try { parsed = new URL(appUrl); } catch {
                return send(res, 400, { error: `${kind} URL is not a valid URL.` });
              }
              if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password) {
                return send(res, 400, { error: `${kind} URL must be http(s) without embedded credentials.` });
              }
            }
            if (!health.startsWith('/') || /\s/.test(health)) {
              return send(res, 400, { error: `${kind} health path must start with / and contain no spaces.` });
            }
            const launchPath = String(value?.launchPath || '').trim();
            if (launchPath && (!launchPath.startsWith('/') || launchPath.startsWith('//')
              || /[\s\\]/.test(launchPath))) {
              return send(res, 400, { error: `${kind} SSO launch path must be a path on the app (starting with /, no spaces).` });
            }
            const statusPath = String(value?.statusPath || '').trim();
            if (statusPath && (!statusPath.startsWith('/') || statusPath.startsWith('//')
              || /[\s\\]/.test(statusPath))) {
              return send(res, 400, { error: `${kind} status path must be a path on the app (starting with /, no spaces).` });
            }
            const provisionPath = String(value?.provisionPath || '').trim();
            if (provisionPath && (!provisionPath.startsWith('/')
              || provisionPath.startsWith('//') || /[\s\\]/.test(provisionPath))) {
              return send(res, 400, { error: `${kind} provision path must be a path on the app (starting with /, no spaces).` });
            }
            saved[kind] = { url: appUrl, health, launchPath,
              sso: Boolean(value?.sso), statusPath,
              embeddable: Boolean(value?.embeddable), provisionPath };
          }
          await store.setSetting('suiteApps', saved);
          await activity(user, 'setup', 'Suite app configuration saved',
            Object.entries(saved).filter(([, v]) => v.url).map(([k]) => k).join(', ') || 'none configured');
          const config = await suiteConfig();
          return send(res, 200, {
            ok: true,
            apps: SUITE_APPS.map(([kind, name]) => ({ kind, name,
              category: categoryForKind(kind).id,
              categoryLabel: categoryForKind(kind).label,
              ...config[kind] })),
          });
        }

        if (route === 'PUT /api/horizon/admin/mail') {
          if (!adminOnly()) return;
          const input = await readJson(req);
          const { value, error } = validateSmtpInput(input);
          if (error) return send(res, 400, { error });
          const saved = (await store.getSetting(SMTP_SETTING_KEY)) || {};
          // Password is write-only: a non-empty value replaces it,
          // empty keeps the saved one, clearPassword removes it.
          // It is encrypted at rest and never returned or logged.
          let passwordEncrypted = saved.passwordEncrypted || null;
          if (input.clearPassword) passwordEncrypted = null;
          else if (typeof input.password === 'string' && input.password) {
            passwordEncrypted = encryptSecret(input.password, secret);
          }
          const record = {
            ...value, passwordEncrypted,
            // Any settings change must be re-verified by a test send.
            status: value.host && value.fromEmail ? 'configured_unverified' : 'not_configured',
            lastError: null, lastTestAt: saved.lastTestAt || null, verifiedAt: null,
          };
          await store.setSetting(SMTP_SETTING_KEY, record);
          await activity(user, 'setup', 'SMTP settings saved',
            record.host ? `${record.host}:${record.port} (${record.encryption}) as ${record.fromEmail || '(no from address)'}` : '(cleared)');
          return send(res, 200, { ok: true, mail: smtpStatus(record, 'settings') });
        }

        if (route === 'POST /api/horizon/admin/mail/discover') {
          if (!adminOnly()) return;
          const { email } = await readJson(req);
          const result = await discoverMail(email,
            options.mailDiscover ? options.mailDiscover : {});
          if (result.error) return send(res, 400, result);
          await activity(user, 'setup', 'Mail settings discovery', result.domain);
          return send(res, 200, { ok: true, ...result });
        }

        if (route === 'POST /api/horizon/admin/mail/test') {
          if (!adminOnly()) return;
          const { to } = await readJson(req);
          const config = await mailConfig();
          if (!config.configured) {
            return send(res, 501, { error: config.detail, mail: config });
          }
          const target = String(to || user.email).trim();
          if (!isEmail(target)) return send(res, 400, { error: 'Enter a valid test recipient email address.' });
          try {
            await sendTemplateMail('test', target, {
              name: user.displayName || user.email, email: target,
            }, req);
          } catch (error) {
            await recordMailTest(false, error);
            const { record, source } = await mailRecord();
            return send(res, 502, {
              error: `Test email could not be sent: ${error.message}`,
              mail: smtpStatus(record, source),
            });
          }
          await recordMailTest(true);
          await activity(user, 'setup', 'Test email sent', target);
          const { record, source } = await mailRecord();
          return send(res, 200, {
            ok: true, message: `Test email sent to ${target}. SMTP verified.`,
            mail: smtpStatus(record, source),
          });
        }

        const templateMatch = url.pathname.match(
          /^\/api\/horizon\/admin\/mail\/templates\/([a-z_]+)(\/(preview|test|reset))?$/);
        if (templateMatch && ['GET', 'PUT', 'POST'].includes(req.method)) {
          if (!adminOnly()) return;
          const [, key, , action] = templateMatch;
          if (!DEFAULT_TEMPLATES[key]) return send(res, 404, { error: 'Unknown email template.' });
          const stored = (await store.getSetting(TEMPLATES_SETTING_KEY)) || {};
          if (req.method === 'PUT' && !action) {
            const { value, error } = validateTemplateInput(await readJson(req));
            if (error) return send(res, 400, { error });
            stored[key] = value;
            await store.setSetting(TEMPLATES_SETTING_KEY, stored);
            await activity(user, 'setup', 'Email template saved', key);
            return send(res, 200, { ok: true, template: effectiveTemplates(stored)[key] });
          }
          if (req.method === 'POST' && action === 'reset') {
            await readJson(req);
            delete stored[key];
            await store.setSetting(TEMPLATES_SETTING_KEY, stored);
            await activity(user, 'setup', 'Email template reset to default', key);
            return send(res, 200, { ok: true, template: effectiveTemplates(stored)[key] });
          }
          if (req.method === 'POST' && action === 'preview') {
            const input = await readJson(req);
            const draft = input.subject || input.body
              ? { ...effectiveTemplates(stored)[key], ...input }
              : effectiveTemplates(stored)[key];
            const rendered = renderTemplate(draft, {
              ...SAMPLE_VARS, name: user.displayName || SAMPLE_VARS.name,
              appUrl: `${publicBase(req)}/`,
              resetUrl: `${publicBase(req)}/?resetToken=SAMPLE`,
              verifyUrl: `${publicBase(req)}/?verifyToken=SAMPLE`,
            }, { publicUrl: publicBase(req) });
            return send(res, 200, { ok: true, sample: true, ...rendered });
          }
          if (req.method === 'POST' && action === 'test') {
            const { to } = await readJson(req);
            const config = await mailConfig();
            if (!config.configured) return send(res, 501, { error: config.detail, mail: config });
            const target = String(to || user.email).trim();
            if (!isEmail(target)) return send(res, 400, { error: 'Enter a valid test recipient email address.' });
            try {
              await sendTemplateMail(key, target, {
                ...SAMPLE_VARS, name: user.displayName || SAMPLE_VARS.name, email: target,
                appUrl: `${publicBase(req)}/`,
                resetUrl: `${publicBase(req)}/?resetToken=SAMPLE`,
                verifyUrl: `${publicBase(req)}/?verifyToken=SAMPLE`,
              }, req);
            } catch (error) {
              await recordMailTest(false, error);
              return send(res, 502, { error: `Template test email could not be sent: ${error.message}` });
            }
            await recordMailTest(true);
            await activity(user, 'setup', 'Template test email sent', `${key} -> ${target}`);
            return send(res, 200, { ok: true, message: `Test "${key}" email sent to ${target}.` });
          }
          return send(res, 200, { template: effectiveTemplates(stored)[key] });
        }

        if (route === 'PUT /api/horizon/admin/workspace') {
          if (!adminOnly()) return;
          const { workspaceName } = await readJson(req);
          const name = String(workspaceName || '').trim().slice(0, 120);
          await store.setSetting('workspaceName', name || null);
          if (name) {
            const list = await loadWorkspaces();
            if (list[0]) { list[0].name = name; await saveWorkspaces(list); }
          }
          await activity(user, 'setup', 'Workspace name saved', name || '(cleared)');
          return send(res, 200, { ok: true, workspaceName: name || null });
        }

        if (route === 'GET /api/horizon/admin/users.csv') {
          if (!adminOnly()) return;
          // People inventory CSV (v0.10.4): admin-only, allowlisted
          // fields only — never password hashes, TOTP secrets, or
          // reset/verify token hashes. Formula-safe for spreadsheets.
          const cell = (v) => {
            let text = v === null || v === undefined ? '' : String(v);
            if (/^[\s\uFEFF]*[=+\-@\t\r|%]/.test(text)) text = `'${text}`;
            return `"${text.replace(/"/g, '""')}"`;
          };
          const users = await store.listUsers();
          const headers = ['ID', 'Display Name', 'Email', 'Username', 'Role',
            'Disabled', 'Email Verified', 'Two-Factor Enabled',
            'Must Change Password', 'Terms Accepted', 'Created At'];
          const rows = users.map((u) => [u.id, u.displayName, u.email,
            u.username || '', u.role, u.disabled ? 'yes' : 'no',
            u.emailVerified ? 'yes' : 'no', u.totpEnabled ? 'yes' : 'no',
            u.mustChangePassword ? 'yes' : 'no',
            u.termsVersion === TERMS.version ? 'yes' : 'no',
            u.createdAt || '']);
          const csv = '\uFEFF' + [headers, ...rows]
            .map((row) => row.map(cell).join(',')).join('\r\n') + '\r\n';
          await activity(user, 'security', 'People CSV exported',
            `${rows.length} people`);
          res.writeHead(200, {
            'content-type': 'text/csv; charset=utf-8',
            'content-disposition': 'attachment; filename="nova-horizon-people.csv"',
            'cache-control': 'no-store',
            'x-total-count': String(rows.length),
          });
          return res.end(csv);
        }

        if (route === 'POST /api/horizon/admin/users') {
          if (!(await requirePermission('users.manage'))) return;
          const { email, displayName, role, password } = await readJson(req);
          const cleanEmail = String(email || '').trim().toLowerCase();
          if (!cleanEmail.includes('@')) return send(res, 400, { error: 'Enter a valid email address.' });
          if (!password || String(password).length < 10) {
            return send(res, 400, { error: 'Temporary password must be at least 10 characters.' });
          }
          if (!['admin', 'member'].includes(role || 'member')) {
            return send(res, 400, { error: 'Role must be admin or member.' });
          }
          if ((role || 'member') === 'admin' && !isMaster(user)) {
            return send(res, 403, { error: 'Only the master administrator can create another administrator.' });
          }
          if (await store.getUserByLogin(cleanEmail)) {
            return send(res, 409, { error: 'That email already has a Nova Horizon account.' });
          }
          const created = await store.createUser({
            id: newId(), email: cleanEmail,
            username: cleanEmail.split('@')[0],
            displayName: String(displayName || cleanEmail).trim(),
            role: role || 'member',
            passwordHash: hashPassword(password),
            emailVerified: false, mustChangePassword: true,
            workspaceName: await workspaceNameFor(user),
            createdAt: new Date().toISOString(),
          });
          await activity(user, 'setup', 'Person added', `${cleanEmail} (${created.role})`);
          if (!isMaster(created)) {
            const { tenants } = await loadTenancy();
            const def = tenants.find((t) => t.id === 'default');
            if (def && !def.memberRoles[created.id]) {
              def.memberRoles[created.id] = 'member';
              await saveTenants(tenants);
            }
          }
          await audit(user, 'default', 'user.created', cleanEmail);
          let inviteEmail = { sent: false, configured: (await mailConfig()).configured };
          if (inviteEmail.configured) {
            try {
              await sendTemplateMail('invite', cleanEmail, {
                name: created.displayName, email: cleanEmail, role: created.role,
                appUrl: `${publicBase(req)}/`,
              }, req);
              inviteEmail = { sent: true, configured: true };
            } catch (error) {
              inviteEmail = { sent: false, configured: true, error: error.message.slice(0, 300) };
            }
          }
          return send(res, 201, { user: publicUser(created), inviteEmail });
        }

        const adminUserMatch = url.pathname.match(
          /^\/api\/horizon\/admin\/users\/([^/]+)\/(reset-link|disabled|role)$/);
        if (req.method === 'POST' && adminUserMatch) {
          if (!(await requirePermission('users.manage'))) return;
          const target = await store.getUserById(decodeURIComponent(adminUserMatch[1]));
          if (!target || (!isMaster(user) && isMaster(target))) {
            return send(res, 404, { error: 'Person not found.' });
          }
          // Role changes (promote/demote) stay master-only.
          if (adminUserMatch[2] === 'role' && !isMaster(user)) {
            return send(res, 403, { error: 'Only the master administrator can change roles.' });
          }
          if (adminUserMatch[2] === 'role') {
            // v0.10.3: promote/demote in Settings > People. Role was
            // previously fixed at account creation. A role change
            // signs the person out everywhere so the new role is the
            // one their next session carries.
            const { role } = await readJson(req);
            if (!['admin', 'member'].includes(role)) {
              return send(res, 400, { error: 'Role must be admin or member.' });
            }
            if (target.id === user.id) {
              return send(res, 400, { error: 'You cannot change your own role. Ask another administrator.' });
            }
            if (role === target.role) {
              return send(res, 200, { user: publicUser(target), unchanged: true });
            }
            if (role === 'member' && target.role === 'admin' && !target.disabled) {
              const admins = (await store.listUsers())
                .filter((u) => u.role === 'admin' && !u.disabled);
              if (admins.length <= 1) {
                return send(res, 400, { error: 'Keep at least one enabled administrator.' });
              }
            }
            const updated = await store.updateUser(target.id, {
              role, sessionVersion: (target.sessionVersion || 1) + 1,
            });
            await store.revokeUserSessions(target.id);
            await activity(user, 'security', 'Role changed',
              `${target.email}: ${target.role} -> ${role}`);
            return send(res, 200, { user: publicUser(updated) });
          }
          if (adminUserMatch[2] === 'reset-link') {
            if (target.disabled) return send(res, 400, { error: 'Enable the account before issuing a reset link.' });
            const token = b64url(randomBytes(32));
            const expiresAt = new Date(Date.now() + 24 * 3600 * 1000).toISOString();
            await store.updateUser(target.id, {
              resetTokenHash: sha256(token), resetExpiresAt: expiresAt,
            });
            await activity(user, 'security', 'Password reset link issued', target.email);
            // Shown once to the admin; only the hash is stored.
            return send(res, 200, { resetPath: `/?resetToken=${token}`, expiresAt });
          }
          const { disabled } = await readJson(req);
          if (disabled && target.id === user.id) {
            return send(res, 400, { error: 'You cannot disable your own administrator account.' });
          }
          if (disabled && target.role === 'admin') {
            const admins = (await store.listUsers())
              .filter((u) => u.role === 'admin' && !u.disabled);
            if (admins.length <= 1) {
              return send(res, 400, { error: 'Keep at least one enabled administrator.' });
            }
          }
          const updated = await store.updateUser(target.id, {
            disabled: Boolean(disabled),
            sessionVersion: (target.sessionVersion || 1) + (disabled ? 1 : 0),
          });
          if (disabled) await store.revokeUserSessions(target.id);
          await activity(user, 'security',
            disabled ? 'Account disabled' : 'Account enabled', target.email);
          return send(res, 200, { user: publicUser(updated) });
        }


        // --- Groups & permissions (v0.11.6): master, or a
        // groups.manage holder who may only grant permissions they
        // themselves hold and may never add the master (invisible).
        const validateGroupInput = async (body, existingId = null) => {
          const name = String(body.name || '').trim().slice(0, 80);
          if (!name) return { error: 'Give the group a name.' };
          const groups = await loadGroups();
          if (groups.some((g) => g.id !== existingId
            && g.name.toLowerCase() === name.toLowerCase())) {
            return { error: 'A group with that name already exists.' };
          }
          const permissions = [...new Set((Array.isArray(body.permissions)
            ? body.permissions : []).map(String))];
          if (permissions.some((p) => !PERMISSION_IDS.includes(p))) {
            return { error: 'Unknown permission in group.' };
          }
          if (!isMaster(user)) {
            const mine = permissionsForUser(user, groups);
            if (permissions.some((p) => !mine.includes(p))) {
              return { error: 'You can only grant permissions you hold yourself.' };
            }
          }
          const allUsers = await store.listUsers();
          const memberIds = [...new Set((Array.isArray(body.memberIds)
            ? body.memberIds : []).map(String))];
          for (const id of memberIds) {
            const member = allUsers.find((u) => u.id === id);
            if (!member) return { error: 'A group member was not found.' };
            if (isMaster(member)) {
              return { error: 'The master administrator cannot be added to a group.' };
            }
          }
          return { groups, allUsers, value: {
            name,
            description: String(body.description || '').trim().slice(0, 300),
            permissions, memberIds,
          } };
        };
        if (route === 'GET /api/horizon/admin/groups') {
          if (!(await requirePermission('groups.manage'))) return;
          const allUsers = await store.listUsers();
          return send(res, 200, { permissions: PERMISSIONS,
            groups: (await loadGroups())
              .map((g) => publicGroup(g, allUsers)) });
        }
        if (route === 'POST /api/horizon/admin/groups') {
          if (!(await requirePermission('groups.manage'))) return;
          const body = await readJson(req);
          const { error, groups, allUsers, value } =
            await validateGroupInput(body);
          if (error) return send(res, 400, { error });
          const group = { id: newId(), ...value,
            createdAt: new Date().toISOString(), createdBy: user.id,
            updatedAt: new Date().toISOString() };
          groups.push(group);
          await saveGroups(groups);
          await audit(user, null, 'group.created',
            `${group.name}: ${group.permissions.join(', ') || 'no permissions'}`);
          return send(res, 201, { group: publicGroup(group, allUsers) });
        }
        const groupMatch = url.pathname.match(
          /^\/api\/horizon\/admin\/groups\/([^/]+)$/);
        if (groupMatch && ['PUT', 'DELETE'].includes(req.method)) {
          if (!(await requirePermission('groups.manage'))) return;
          const groups = await loadGroups();
          const target = groups.find(
            (g) => g.id === decodeURIComponent(groupMatch[1]));
          if (!target) return send(res, 404, { error: 'Group not found.' });
          if (req.method === 'DELETE') {
            await saveGroups(groups.filter((g) => g.id !== target.id));
            await audit(user, null, 'group.deleted', target.name);
            return send(res, 200, { ok: true });
          }
          const body = await readJson(req);
          const { error, allUsers, value } = await validateGroupInput(
            { name: body.name ?? target.name,
              description: body.description ?? target.description,
              permissions: body.permissions ?? target.permissions,
              memberIds: body.memberIds ?? target.memberIds }, target.id);
          if (error) return send(res, 400, { error });
          Object.assign(target, value,
            { updatedAt: new Date().toISOString() });
          await saveGroups(groups);
          await audit(user, null, 'group.updated',
            `${target.name}: ${target.permissions.join(', ') || 'no permissions'}; ${target.memberIds.length} member(s)`);
          return send(res, 200, { group: publicGroup(target, allUsers) });
        }

        // --- Workspaces: switch (any member), create/rename/delete and
        // per-workspace + per-user app access (admin).
        if (route === 'POST /api/horizon/workspaces/active') {
          const { workspaceId } = await readJson(req);
          const { visible, active } = await activeWorkspace(user, String(workspaceId || ''));
          if (!active || active.id !== String(workspaceId || '')) {
            return send(res, 403, { error: 'You are not a member of that workspace.' });
          }
          const prefs = (await store.getSetting('activeWorkspaceByUser')) || {};
          prefs[user.id] = active.id;
          await store.setSetting('activeWorkspaceByUser', prefs);
          await activity(user, 'workspace', 'Switched workspace', active.name);
          const switchHidden = await hiddenMasterIdsFor(user);
          return send(res, 200, {
            ok: true, activeWorkspaceId: active.id,
            workspaces: visible.map((w) => publicWorkspace(w, user, switchHidden)),
          });
        }
        if (route === 'POST /api/horizon/admin/workspaces') {
          const { name, description, memberIds, appAccess, tenantId } = await readJson(req);
          const { tenants, plans } = await loadTenancy();
          const tenant = tenants.find((t) => t.id === (tenantId || 'default'));
          if (!tenant) return send(res, 404, { error: 'Tenant not found.' });
          if (!canAdminTenant(tenant, user)) {
            return send(res, 403, { error: 'Only the master administrator or this tenant\'s administrator can create workspaces here.' });
          }
          const ent = entitlementsFor(tenant, plans, ALL_KINDS);
          const existingCount = (await loadWorkspaces())
            .filter((w) => (w.tenantId || 'default') === tenant.id).length;
          if (ent.limits.workspaces !== null
            && existingCount >= ent.limits.workspaces && !isMaster(user)) {
            return send(res, 403, { error: `The ${ent.planName} plan allows ${ent.limits.workspaces} workspace(s) for ${tenant.name}.` });
          }
          const cleanName = String(name || '').trim().slice(0, 120);
          if (!cleanName) return send(res, 400, { error: 'Give the workspace a name.' });
          const list = await loadWorkspaces();
          if (list.some((w) => w.name.toLowerCase() === cleanName.toLowerCase())) {
            return send(res, 409, { error: 'A workspace with that name already exists.' });
          }
          const users = await store.listUsers();
          const members = Array.isArray(memberIds)
            ? memberIds.map(String).filter((id) => users.some((u) => u.id === id)
                && (isMaster(users.find((u) => u.id === id))
                  || tenant.memberRoles[id]))
            : users.filter((u) => isMaster(u) || tenant.memberRoles[u.id])
              .map((u) => u.id);
          if (!members.includes(user.id)) members.push(user.id);
          const created = {
            id: newId(), name: cleanName,
            description: String(description || '').trim().slice(0, 400),
            createdAt: new Date().toISOString(), memberIds: members,
            tenantId: tenant.id,
            appAccess: cleanAppAccess(appAccess), userAppAccess: {},
          };
          list.push(created);
          await saveWorkspaces(list);
          await activity(user, 'workspace', 'Workspace created', cleanName);
          await audit(user, tenant.id, 'workspace.created', cleanName);
          const createHidden = await hiddenMasterIdsFor(user);
          return send(res, 201, {
            workspace: publicWorkspace(created, user, createHidden),
            workspaces: (isMaster(user) ? list
              : visibleWorkspaces(list, user, tenants))
              .map((w) => publicWorkspace(w, user, createHidden)) });
        }
        const workspaceMatch = url.pathname.match(
          /^\/api\/horizon\/admin\/workspaces\/([^/]+)$/);
        if (workspaceMatch && (req.method === 'PUT' || req.method === 'DELETE')) {
          if (!adminOnly()) return;
          const list = await loadWorkspaces();
          const target = list.find((w) => w.id === decodeURIComponent(workspaceMatch[1]));
          if (!target) return send(res, 404, { error: 'Workspace not found.' });
          if (req.method === 'DELETE') {
            if (list.length <= 1) {
              return send(res, 400, { error: 'Keep at least one workspace.' });
            }
            const remaining = list.filter((w) => w.id !== target.id);
            await saveWorkspaces(remaining);
            const prefs = (await store.getSetting('activeWorkspaceByUser')) || {};
            for (const [uid, wid] of Object.entries(prefs)) {
              if (wid === target.id) prefs[uid] = remaining[0].id;
            }
            await store.setSetting('activeWorkspaceByUser', prefs);
            await activity(user, 'workspace', 'Workspace deleted', target.name);
            return send(res, 200, { ok: true,
              workspaces: remaining.map((w) => publicWorkspace(w, user)) });
          }
          const body = await readJson(req);
          if (body.name !== undefined) {
            const cleanName = String(body.name || '').trim().slice(0, 120);
            if (!cleanName) return send(res, 400, { error: 'Give the workspace a name.' });
            if (list.some((w) => w.id !== target.id
              && w.name.toLowerCase() === cleanName.toLowerCase())) {
              return send(res, 409, { error: 'A workspace with that name already exists.' });
            }
            target.name = cleanName;
          }
          if (body.description !== undefined) {
            target.description = String(body.description || '').trim().slice(0, 400);
          }
          if (body.memberIds !== undefined) {
            const users = await store.listUsers();
            target.memberIds = Array.isArray(body.memberIds)
              ? body.memberIds.map(String).filter((id) => users.some((u) => u.id === id))
              : target.memberIds;
            if (!target.memberIds.includes(user.id)) target.memberIds.push(user.id);
          }
          if (body.appAccess !== undefined) target.appAccess = cleanAppAccess(body.appAccess);
          if (body.userAppAccess !== undefined) {
            target.userAppAccess = cleanUserAppAccess(body.userAppAccess);
          }
          await saveWorkspaces(list);
          await activity(user, 'workspace', 'Workspace updated', target.name);
          return send(res, 200, { workspace: publicWorkspace(target, user),
            workspaces: list.map((w) => publicWorkspace(w, user)) });
        }

        // --- Preferences + profile (more Settings, per person).
        if (route === 'GET /api/horizon/preferences') {
          return send(res, 200, { preferences: await preferencesFor(user) });
        }
        if (route === 'PUT /api/horizon/preferences') {
          const body = await readJson(req);
          const current = await preferencesFor(user);
          const next = { ...current };
          if (['system', 'light', 'dark'].includes(body.theme)) next.theme = body.theme;
          if (['comfortable', 'compact'].includes(body.density)) next.density = body.density;
          if (typeof body.sidebarCollapsed === 'boolean') next.sidebarCollapsed = body.sidebarCollapsed;
          if (['home', 'apps', 'tenants', 'plans', 'users', 'provisioning',
            'billing', 'activity', 'health', 'calendar', 'integrations']
            .includes(body.landingTab)) {
            next.landingTab = body.landingTab;
          }
          if (typeof body.reduceMotion === 'boolean') next.reduceMotion = body.reduceMotion;
          if (typeof body.timezone === 'string') {
            const tz = body.timezone.trim().slice(0, 80);
            if (tz) {
              try { Intl.DateTimeFormat('en-US', { timeZone: tz }); } catch {
                return send(res, 400, { error: 'That timezone is not recognized (use e.g. America/New_York).' });
              }
            }
            next.timezone = tz;
          }
          const all = (await store.getSetting('userPreferences')) || {};
          all[user.id] = next;
          await store.setSetting('userPreferences', all);
          return send(res, 200, { preferences: next });
        }
        if (route === 'PUT /api/auth/profile') {
          const { displayName } = await readJson(req);
          const clean = String(displayName || '').trim().slice(0, 120);
          if (!clean) return send(res, 400, { error: 'Enter your name.' });
          const updated = await store.updateUser(user.id, { displayName: clean });
          await activity(user, 'profile', 'Profile updated', clean);
          return send(res, 200, { user: publicUser(updated) });
        }

        // --- Calendar: real events people create here, scoped to a
        // workspace they belong to. No invented events.
        if (route === 'GET /api/horizon/calendar') {
          const { visible, active } = await activeWorkspace(
            user, url.searchParams.get('workspaceId'));
          const visibleIds = new Set(visible.map((w) => w.id));
          const calHidden = await hiddenMasterIdsFor(user);
          const events = (await loadCalendarEvents())
            .filter((e) => visibleIds.has(e.workspaceId)
              && (!active || e.workspaceId === active.id))
            .sort((a, b) => String(a.start).localeCompare(String(b.start)))
            .map((e) => (calHidden.has(e.createdBy)
              ? { ...e, createdBy: null, createdByName: null } : e));
          return send(res, 200, {
            workspaceId: active ? active.id : null, events,
            note: events.length ? '' : 'No events in this workspace yet. Add the first one.',
          });
        }
        if (route === 'POST /api/horizon/calendar/events') {
          const body = await readJson(req);
          const { visible, active } = await activeWorkspace(
            user, body.workspaceId ? String(body.workspaceId) : null);
          if (!active || !visible.some((w) => w.id === active.id)) {
            return send(res, 403, { error: 'You are not a member of that workspace.' });
          }
          const title = String(body.title || '').trim().slice(0, 200);
          const start = new Date(body.start || '');
          const end = body.end ? new Date(body.end) : new Date(start.getTime() + 3600000);
          if (!title || Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())
            || end <= start) {
            return send(res, 400, { error: 'Give the event a title and a valid start/end.' });
          }
          const event = {
            id: newId(), title, start: start.toISOString(), end: end.toISOString(),
            notes: String(body.notes || '').trim().slice(0, 1000),
            workspaceId: active.id, createdBy: user.id,
            createdByName: user.displayName, createdAt: new Date().toISOString(),
          };
          const events = await loadCalendarEvents();
          events.push(event);
          await store.setSetting('calendarEvents', events.slice(-2000));
          await activity(user, 'calendar', 'Event created', `${title} (${active.name})`);
          return send(res, 201, { event });
        }
        const calendarMatch = url.pathname.match(
          /^\/api\/horizon\/calendar\/events\/([^/]+)$/);
        if (calendarMatch && req.method === 'PATCH') {
          const body = await readJson(req);
          const events = await loadCalendarEvents();
          const target = events.find((e) => e.id === decodeURIComponent(calendarMatch[1]));
          if (!target) return send(res, 404, { error: 'Event not found.' });
          const { visible: calVisible } = await activeWorkspace(user);
          if (!calVisible.some((w) => w.id === target.workspaceId)) {
            return send(res, 404, { error: 'Event not found.' });
          }
          if (!isMaster(user) && target.createdBy !== user.id) {
            return send(res, 403, { error: 'Only the event creator or an administrator can edit it.' });
          }
          const title = body.title === undefined ? target.title
            : String(body.title || '').trim().slice(0, 200);
          const start = body.start === undefined ? new Date(target.start)
            : new Date(body.start || '');
          const end = body.end === undefined ? new Date(target.end)
            : new Date(body.end || '');
          if (!title || Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())
            || end <= start) {
            return send(res, 400, { error: 'Give the event a title and a valid start/end.' });
          }
          target.title = title;
          target.start = start.toISOString();
          target.end = end.toISOString();
          if (body.notes !== undefined) {
            target.notes = String(body.notes || '').trim().slice(0, 1000);
          }
          target.updatedBy = user.id;
          target.updatedAt = new Date().toISOString();
          await store.setSetting('calendarEvents', events.slice(-2000));
          await activity(user, 'calendar', 'Event updated', title);
          return send(res, 200, { event: target });
        }
        if (calendarMatch && req.method === 'DELETE') {
          const events = await loadCalendarEvents();
          const target = events.find((e) => e.id === decodeURIComponent(calendarMatch[1]));
          if (!target) return send(res, 404, { error: 'Event not found.' });
          const { visible: calVisibleDel } = await activeWorkspace(user);
          if (!calVisibleDel.some((w) => w.id === target.workspaceId)) {
            return send(res, 404, { error: 'Event not found.' });
          }
          if (!isMaster(user) && target.createdBy !== user.id) {
            return send(res, 403, { error: 'Only the event creator or an administrator can delete it.' });
          }
          await store.setSetting('calendarEvents',
            events.filter((e) => e.id !== target.id));
          await activity(user, 'calendar', 'Event deleted', target.title);
          return send(res, 200, { ok: true });
        }

        // --- Integrations: one honest status/setup view over every
        // suite app plus NovaCloud/NovaGate/mail, with a live test.
        if (route === 'GET /api/horizon/integrations') {
          const config = await suiteConfig();
          const { active } = await activeWorkspace(user);
          const [tiles, novaCloud] = await Promise.all([
            Promise.all(SUITE_APPS.map(([k, n]) => probeTile(k, n, config, false))),
            probeNovaCloud(false),
          ]);
          const history = await loadHistory();
          const mail = await mailConfig();
          return send(res, 200, {
            workspaceId: active ? active.id : null,
            workspaceName: active ? active.name : null,
            integrations: tiles.map((tile) => {
              const cfg = config[tile.kind];
              const enabled = appEnabledFor(active, user, tile.kind);
              return {
                ...tile, enabled,
                url: user.role === 'admin' ? cfg.url : (cfg.url ? 'configured' : ''),
                healthPath: cfg.health, launchPath: cfg.launchPath,
                statusPath: cfg.statusPath, source: cfg.source,
                history: summarizeHistory(history, tile.kind),
                nextStep: !cfg.url
                  ? 'Add the app address in Settings > Integrations setup, then Test connection.'
                  : tile.status !== 'online'
                    ? 'Check the app is running and its health path answers, then Test connection.'
                    : !tile.ssoConfigured
                      ? 'Online. Add its NovaGate SSO launch path for one-login launch.'
                      : 'Online with SSO launch. Nothing needed.',
              };
            }),
            platform: [
              { kind: 'novacloud', name: 'NovaCloud', status: !novaCloud.configured
                  ? 'not-configured' : novaCloud.reachable ? 'online' : 'offline',
                detail: !novaCloud.configured ? 'Not linked (set NOVACLOUD_URL).'
                  : novaCloud.reachable ? `Reachable · ${novaCloud.latencyMs} ms` : 'Linked but not answering.' },
              { kind: 'novagate', name: 'NovaGate SSO', status: novagate.configured ? 'online' : 'not-configured',
                detail: novagate.configured ? 'Configured for one-login launch.' : 'Not configured yet.' },
              { kind: 'mail', name: 'Mail (SMTP)', status: mail.configured ? 'online' : 'not-configured',
                detail: `Status: ${mail.status.replaceAll('_', ' ')}.` },
            ],
          });
        }
        const integrationTestMatch = url.pathname.match(
          /^\/api\/horizon\/admin\/apps\/([a-z]+)\/test$/);
        if (integrationTestMatch && req.method === 'POST') {
          if (!adminOnly()) return;
          const kind = integrationTestMatch[1];
          const app = SUITE_APPS.find(([k]) => k === kind);
          if (!app) return send(res, 404, { error: 'Unknown Nova app.' });
          await readJson(req).catch(() => ({}));
          const config = await suiteConfig();
          const tile = await probeTile(kind, app[1], config, true);
          await activity(user, 'integration', `Tested ${app[1]}`, tile.status);
          return send(res, 200, { integration: tile });
        }

        if (route === 'GET /api/horizon/health-history') {
          const kind = url.searchParams.get('kind') || '';
          const limit = Math.min(500, Math.max(1,
            Number(url.searchParams.get('limit')) || 100));
          const history = await loadHistory();
          const kinds = [...SUITE_APPS.map(([k]) => k), 'novacloud'];
          if (kind && !kinds.includes(kind)) {
            return send(res, 400, { error: 'Unknown Nova app.' });
          }
          const rows = history.filter((e) => !kind || e.kind === kind);
          return send(res, 200, {
            monitoring: monitoringStatus(),
            summaries: Object.fromEntries(kinds.map((k) => [
              k, summarizeHistory(history, k)])),
            entries: rows.slice(-limit).reverse(),
          });
        }

        if (route === 'GET /api/horizon/about') {
          return send(res, 200, {
            product: 'Nova Horizon', version: VERSION,
            tagline: 'Endless solutions. Endless support.',
            note: 'Own instance running on NovaCloud infrastructure, separate from the NovaCloud console. One account for every Nova app, protected by Cyverax Horus Shield.',
          });
        }

        if (route === 'GET /api/terms/current') return send(res, 200, TERMS);

        if (route === 'POST /api/terms/accept') {
          const { version } = await readJson(req);
          if (version !== TERMS.version) return send(res, 400, { error: 'Terms version changed. Reload and review the current terms.' });
          await store.updateUser(user.id, {
            termsVersion: TERMS.version, termsAcceptedAt: new Date().toISOString(),
          });
          await activity(user, 'terms', 'Accepted terms', TERMS.version);
          return send(res, 200, { ok: true, version: TERMS.version });
        }

        if (route === 'GET /api/activity') {
          const allRows = await store.listActivity(200);
          // Isolation: non-master users see only their own activity.
          const rows = (isMaster(user) ? allRows
            : allRows.filter((r) => r.userId === user.id)).slice(0, 50);
          return send(res, 200, rows.map((r) => ({
            id: r.id, kind: r.kind, title: r.title, detail: r.detail || '',
            createdAt: r.createdAt,
          })));
        }

        if (route === 'GET /api/novagate/status') {
          if (!env.NOVACLOUD_URL) {
            return send(res, 200, {
              configured: false,
              note: 'NovaCloud/NovaGate is not linked to this Horizon instance yet (set NOVACLOUD_URL and NOVAGATE_*).',
              sso: { configured: novagate.configured, label: novagate.label },
            });
          }
          try {
            const res2 = await fetchImpl(new URL('/api/novagate/status', env.NOVACLOUD_URL),
              { signal: AbortSignal.timeout(4000) });
            if (!res2.ok) throw new Error(`HTTP ${res2.status}`);
            return send(res, 200, await res2.json());
          } catch (err) {
            return send(res, 200, {
              configured: true, reachable: false,
              note: `NovaCloud NovaGate status could not be read: ${err.message}`,
              sso: { configured: novagate.configured, label: novagate.label },
            });
          }
        }

        // --- Zoho-like depth (v0.11): tenants, plans/entitlements,
        // users/roles, provisioning, billing, audit, dashboard.
        const tenantFromQuery = async () => {
          const { tenants, plans, deployment } = await loadTenancy();
          const wanted = url.searchParams.get('tenantId');
          const { active } = await activeWorkspace(user);
          const tenant = tenants.find((t) => t.id === wanted)
            || tenants.find((t) => t.id === (active?.tenantId || 'default'))
            || visibleTenants(tenants, user)[0] || null;
          return { tenants, plans, deployment, tenant, active };
        };

        if (route === 'GET /api/horizon/dashboard') {
          const { tenants, plans, deployment, tenant } = await tenantFromQuery();
          if (!tenant || !visibleTenants(tenants, user)
            .some((t) => t.id === tenant.id)) {
            return send(res, 404, { error: 'Tenant not found.' });
          }
          const workspaces = (await loadWorkspaces())
            .filter((w) => (w.tenantId || 'default') === tenant.id);
          const records = (await loadProvisioning())
            .filter((r) => r.tenantId === tenant.id);
          const config = await suiteConfig();
          const ent = entitlementsFor(tenant, plans, ALL_KINDS);
          const dashHidden = await hiddenMasterIdsFor(user);
          const auditRows = ((await store.getSetting('auditLog')) || [])
            .filter((r) => (isMaster(user) || r.tenantId === tenant.id)
              && !dashHidden.has(r.actorId))
            .slice(-10).reverse();
          return send(res, 200, {
            deploymentMode: deployment,
            tenant: publicTenant(tenant, plans, user, await loadWorkspaces()),
            tenants: visibleTenants(tenants, user)
              .map((t) => publicTenant(t, plans, user, [])),
            counts: {
              workspaces: workspaces.length,
              members: Object.keys(tenant.memberRoles || {}).length,
              appsEntitled: ALL_KINDS.filter(
                (k) => appEntitled(tenant, plans, ALL_KINDS, k)).length,
              appsTotal: ALL_KINDS.length,
              appsConfigured: ALL_KINDS.filter((k) => config[k].url).length,
              provisioned: records.filter((r) => r.status === 'provisioned').length,
              provisioningAttention: records.filter(
                (r) => ['failed', 'not_configured'].includes(r.status)).length,
            },
            provisioning: records,
            billing: { ...effectiveBilling(tenant),
              planName: ent.planName, priceLabel: ent.priceLabel },
            recentAudit: auditRows,
          });
        }

        if (route === 'GET /api/horizon/tenants') {
          const { tenants, plans, deployment } = await loadTenancy();
          const workspaces = await loadWorkspaces();
          return send(res, 200, {
            deploymentMode: deployment, isMaster: isMaster(user),
            tenants: visibleTenants(tenants, user)
              .map((t) => publicTenant(t, plans, user, workspaces)),
          });
        }
        if (route === 'POST /api/horizon/admin/tenants') {
          if (!(await requirePermission('tenants.manage'))) return;
          const body = await readJson(req);
          const name = String(body.name || '').trim().slice(0, 120);
          if (!name) return send(res, 400, { error: 'Give the tenant organization a name.' });
          const planId = body.planId === null || body.planId === ''
            ? null : String(body.planId || 'free');
          if (planId !== null && !PLAN_IDS.includes(planId)) {
            return send(res, 400, { error: 'Plan must be free, premium, or enterprise.' });
          }
          const { tenants, plans } = await loadTenancy();
          const slug = slugify(body.slug || name);
          if (tenants.some((t) => t.slug === slug)) {
            return send(res, 409, { error: 'A tenant with that slug already exists.' });
          }
          const memberRoles = {};
          if (body.adminEmail) {
            const adminUser = await store.getUserByLogin(
              String(body.adminEmail).trim().toLowerCase());
            if (!adminUser) {
              return send(res, 400, { error: 'Tenant admin email has no Horizon account yet. Create the person first, then delegate.' });
            }
            if (!isMaster(adminUser)) memberRoles[adminUser.id] = 'tenant_admin';
          }
          const tenant = {
            id: newId(), name, slug, planId, status: 'active',
            memberRoles, appOverrides: {}, billing: null,
            createdAt: new Date().toISOString(), createdBy: user.id,
          };
          tenants.push(tenant);
          await saveTenants(tenants);
          await audit(user, tenant.id, 'tenant.created',
            `${name} on ${planId || 'no plan'}`);
          return send(res, 201, {
            tenant: publicTenant(tenant, plans, user, []) });
        }
        const tenantMatch = url.pathname.match(
          /^\/api\/horizon\/(admin\/)?tenants\/([^/]+)$/);
        if (tenantMatch && req.method === 'GET' && !tenantMatch[1]) {
          const { tenants, plans } = await loadTenancy();
          const tenant = tenants.find(
            (t) => t.id === decodeURIComponent(tenantMatch[2]));
          if (!tenant || !visibleTenants(tenants, user)
            .some((t) => t.id === tenant.id)) {
            return send(res, 404, { error: 'Tenant not found.' });
          }
          const users = await store.listUsers();
          return send(res, 200, {
            tenant: publicTenant(tenant, plans, user, await loadWorkspaces()),
            members: Object.entries(tenant.memberRoles || {}).map(([uid, role]) => {
              const member = users.find((u) => u.id === uid);
              return member ? { id: uid, email: member.email,
                displayName: member.displayName, role,
                disabled: Boolean(member.disabled) } : null;
            }).filter(Boolean),
            workspaces: (await loadWorkspaces())
              .filter((w) => (w.tenantId || 'default') === tenant.id)
              .map((w) => publicWorkspace(w, user,
                masterIdsOf(users).size && !isMaster(user)
                  ? masterIdsOf(users) : new Set())),
          });
        }
        if (tenantMatch && req.method === 'PUT' && tenantMatch[1]) {
          if (!(await requirePermission('tenants.manage'))) return;
          const body = await readJson(req);
          const { tenants, plans } = await loadTenancy();
          const tenant = tenants.find(
            (t) => t.id === decodeURIComponent(tenantMatch[2]));
          if (!tenant) return send(res, 404, { error: 'Tenant not found.' });
          if (body.name !== undefined) {
            const name = String(body.name || '').trim().slice(0, 120);
            if (!name) return send(res, 400, { error: 'Give the tenant a name.' });
            tenant.name = name;
          }
          if (body.planId !== undefined) {
            if (body.planId !== null && !PLAN_IDS.includes(body.planId)) {
              return send(res, 400, { error: 'Plan must be free, premium, enterprise, or null (no plan).' });
            }
            tenant.planId = body.planId;
          }
          let lifecycle = [];
          const previousStatus = tenant.status;
          if (body.status !== undefined) {
            if (!['active', 'suspended'].includes(body.status)) {
              return send(res, 400, { error: 'Status must be active or suspended.' });
            }
            tenant.status = body.status;
          }
          if (body.appOverrides !== undefined) {
            tenant.appOverrides = Object.fromEntries(ALL_KINDS
              .filter((k) => typeof body.appOverrides?.[k] === 'boolean')
              .map((k) => [k, body.appOverrides[k]]));
          }
          await saveTenants(tenants);
          if (body.status !== undefined && body.status !== previousStatus) {
            lifecycle = await propagateLifecycle(user, tenant,
              body.status === 'suspended' ? 'suspend' : 'reactivate');
          }
          await audit(user, tenant.id, 'tenant.updated',
            `plan=${tenant.planId || 'none'} status=${tenant.status}`);
          return send(res, 200, { lifecycle,
            tenant: publicTenant(tenant, plans, user, await loadWorkspaces()) });
        }
        const tenantMemberMatch = url.pathname.match(
          /^\/api\/horizon\/tenants\/([^/]+)\/members(?:\/([^/]+))?$/);
        if (tenantMemberMatch && ['POST', 'PUT', 'DELETE'].includes(req.method)) {
          const { tenants, plans } = await loadTenancy();
          const tenant = tenants.find(
            (t) => t.id === decodeURIComponent(tenantMemberMatch[1]));
          if (!tenant || !visibleTenants(tenants, user)
            .some((t) => t.id === tenant.id)) {
            return send(res, 404, { error: 'Tenant not found.' });
          }
          if (!canAdminTenant(tenant, user)) {
            return send(res, 403, { error: 'Only the master administrator or this tenant\'s administrator can manage its people.' });
          }
          const body = req.method === 'DELETE' ? {} : await readJson(req);
          const ent = entitlementsFor(tenant, plans, ALL_KINDS);
          if (req.method === 'DELETE') {
            const targetId = decodeURIComponent(tenantMemberMatch[2] || '');
            if (!tenant.memberRoles[targetId]) {
              return send(res, 404, { error: 'That person is not in this tenant.' });
            }
            delete tenant.memberRoles[targetId];
            const workspaces = await loadWorkspaces();
            for (const w of workspaces) {
              if ((w.tenantId || 'default') === tenant.id) {
                w.memberIds = w.memberIds.filter((id) => id !== targetId);
              }
            }
            await saveWorkspaces(workspaces);
            await saveTenants(tenants);
            await audit(user, tenant.id, 'tenant.member_removed', targetId);
            return send(res, 200, { ok: true });
          }
          const role = String(body.role || 'member');
          if (!TENANT_ROLES.includes(role)) {
            return send(res, 400, { error: 'Role must be tenant_admin, member, or viewer.' });
          }
          let target = null;
          if (tenantMemberMatch[2]) {
            target = await store.getUserById(
              decodeURIComponent(tenantMemberMatch[2]));
          } else if (body.email && body.password) {
            // Tenant admin creates a person inside their tenant only;
            // global role stays member, never master.
            const cleanEmail = String(body.email).trim().toLowerCase();
            if (!cleanEmail.includes('@')) {
              return send(res, 400, { error: 'Enter a valid email address.' });
            }
            if (String(body.password).length < 10) {
              return send(res, 400, { error: 'Temporary password must be at least 10 characters.' });
            }
            if (await store.getUserByLogin(cleanEmail)) {
              return send(res, 409, { error: 'That email already has a Horizon account. Add them by email without a password instead.' });
            }
            if (ent.limits.seats !== null
              && Object.keys(tenant.memberRoles).length >= ent.limits.seats
              && !isMaster(user)) {
              return send(res, 403, { error: `The ${ent.planName} plan allows ${ent.limits.seats} seat(s) for ${tenant.name}.` });
            }
            target = await store.createUser({
              id: newId(), email: cleanEmail,
              username: cleanEmail.split('@')[0],
              displayName: String(body.displayName || cleanEmail).trim(),
              role: 'member', passwordHash: hashPassword(body.password),
              emailVerified: false, mustChangePassword: true,
              workspaceName: tenant.name,
              createdAt: new Date().toISOString(),
            });
          } else if (body.email || body.userId) {
            target = body.userId
              ? await store.getUserById(String(body.userId))
              : await store.getUserByLogin(String(body.email).trim().toLowerCase());
            if (!target) {
              return send(res, 404, { error: 'No Horizon account with that email. Create them with a temporary password.' });
            }
            if (isMaster(target)) {
              return send(res, 400, { error: 'The master administrator already reaches every tenant.' });
            }
            if (!tenant.memberRoles[target.id]
              && ent.limits.seats !== null
              && Object.keys(tenant.memberRoles).length >= ent.limits.seats
              && !isMaster(user)) {
              return send(res, 403, { error: `The ${ent.planName} plan allows ${ent.limits.seats} seat(s) for ${tenant.name}.` });
            }
          }
          if (!target) return send(res, 400, { error: 'Send an email or userId.' });
          tenant.memberRoles[target.id] = role;
          await saveTenants(tenants);
          await audit(user, tenant.id, 'tenant.member_set',
            `${target.email} as ${role}`);
          return send(res, 200, { ok: true,
            member: { id: target.id, email: target.email,
              displayName: target.displayName, role } });
        }

        if (route === 'GET /api/horizon/plans') {
          const { plans, tenant } = await tenantFromQuery();
          return send(res, 200, {
            plans, isMaster: isMaster(user),
            currentTenantId: tenant?.id || null,
            entitlements: tenant
              ? entitlementsFor(tenant, plans, ALL_KINDS) : null,
            note: 'Prices are not set until the master administrator configures a price label. No price is invented.',
          });
        }
        if (route === 'PUT /api/horizon/admin/plans') {
          if (!(await requirePermission('plans.manage'))) return;
          const { plans: input } = await readJson(req);
          if (!input || typeof input !== 'object') {
            return send(res, 400, { error: 'Send the plan configuration.' });
          }
          const saved = { ...((await store.getSetting('plans')) || {}) };
          for (const id of PLAN_IDS) {
            if (input[id] && typeof input[id] === 'object') saved[id] = input[id];
          }
          await store.setSetting('plans', saved);
          await audit(user, null, 'plans.updated',
            Object.keys(saved).join(', '));
          return send(res, 200, {
            ok: true, plans: effectivePlans(saved, ALL_KINDS) });
        }
        if (route === 'PUT /api/horizon/admin/deployment') {
          if (!adminOnly()) return;
          const { deploymentMode: mode } = await readJson(req);
          if (!['cloud', 'self-hosted'].includes(mode)) {
            return send(res, 400, { error: 'Deployment mode must be cloud or self-hosted.' });
          }
          await store.setSetting('deploymentMode', mode);
          await audit(user, null, 'deployment.updated', mode);
          return send(res, 200, { ok: true,
            deploymentMode: await deploymentMode(),
            envOverride: Boolean(env.HORIZON_DEPLOYMENT_MODE) });
        }

        if (route === 'GET /api/horizon/provisioning') {
          const { tenants, plans, deployment, tenant } = await tenantFromQuery();
          if (!tenant || !visibleTenants(tenants, user)
            .some((t) => t.id === tenant.id)) {
            return send(res, 404, { error: 'Tenant not found.' });
          }
          const config = await suiteConfig();
          const records = await loadProvisioning();
          return send(res, 200, {
            deploymentMode: deployment, tenantId: tenant.id,
            apps: SUITE_APPS.map(([kind, name]) => {
              const record = records.find(
                (r) => r.tenantId === tenant.id && r.kind === kind);
              return { kind, name,
                category: categoryForKind(kind).id,
                categoryLabel: categoryForKind(kind).label,
                entitled: appEntitled(tenant, plans, ALL_KINDS, kind),
                configured: Boolean(config[kind].url),
                provisionEndpointConfigured: Boolean(config[kind].provisionPath),
                status: record?.status || (deployment === 'cloud'
                  ? 'not_started' : 'not_available_self_hosted'),
                detail: record?.detail || (deployment === 'cloud'
                  ? 'Provisions automatically on first launch.'
                  : 'Auto-provisioning is cloud-only; this instance is self-hosted.'),
                workspaceId: record?.workspaceId || null,
                updatedAt: record?.updatedAt || null };
            }),
          });
        }
        const provisionRetryMatch = url.pathname.match(
          /^\/api\/horizon\/provisioning\/([a-z]+)\/retry$/);
        if (provisionRetryMatch && req.method === 'POST') {
          const body = await readJson(req).catch(() => ({}));
          const { tenants, plans } = await loadTenancy();
          const tenant = tenants.find((t) => t.id === body.tenantId)
            || visibleTenants(tenants, user)[0];
          if (!tenant || !visibleTenants(tenants, user)
            .some((t) => t.id === tenant.id)) {
            return send(res, 404, { error: 'Tenant not found.' });
          }
          if (!canAdminTenant(tenant, user)
            && !hasPermission(user, 'provisioning.manage',
              await loadGroups())) {
            return send(res, 403, { error: 'Only the master administrator or this tenant\'s administrator can retry provisioning.' });
          }
          const kind = provisionRetryMatch[1];
          if (!SUITE_APPS.some(([k]) => k === kind)) {
            return send(res, 404, { error: 'Unknown Nova app.' });
          }
          if (!appEntitled(tenant, plans, ALL_KINDS, kind)) {
            return send(res, 403, { error: 'That app is not in this tenant\'s plan.' });
          }
          if (tenant.status === 'suspended') {
            return send(res, 403, { error: `${tenant.name} is suspended. Ask the master administrator.` });
          }
          const retryBilling = effectiveBilling(tenant);
          if (!retryBilling.allowed) {
            return send(res, 403, { error: retryBilling.detail,
              code: 'billing_blocked' });
          }
          if ((await deploymentMode()) !== 'cloud') {
            return send(res, 501, { error: 'Auto-provisioning is cloud-only; this instance is self-hosted.' });
          }
          const record = await ensureProvisioned(
            user, tenant, kind, await suiteConfig());
          return send(res, 200, { provisioning: record });
        }

        if (route === 'GET /api/horizon/billing') {
          const { tenants, plans, tenant } = await tenantFromQuery();
          if (!tenant || !visibleTenants(tenants, user)
            .some((t) => t.id === tenant.id)) {
            return send(res, 404, { error: 'Tenant not found.' });
          }
          const ent = entitlementsFor(tenant, plans, ALL_KINDS);
          const billing = effectiveBilling(tenant);
          const usage = usageSummary({
            tenant, entitlements: ent,
            workspaces: await loadWorkspaces(),
            provisionRecords: await loadProvisioning(),
            entitledKinds: ALL_KINDS.filter(
              (k) => appEntitled(tenant, plans, ALL_KINDS, k)),
            allKinds: ALL_KINDS,
          });
          return send(res, 200, {
            ...billing, provider: null,
            isMaster: isMaster(user),
            tenantId: tenant.id, tenantName: tenant.name,
            planId: ent.planId, planName: ent.planName,
            priceLabel: ent.priceLabel, // null = not set, never invented
            seatsUsed: usage.seats.used, seatsLimit: usage.seats.limit,
            usage, invoices: [],
            // Operator note is master-only, never tenant-visible.
            note: isMaster(user) ? (tenant.billing?.note || '') : undefined,
            detail: `${billing.detail} No payment provider is connected and no invoices exist; billing is managed manually by the master administrator. Plan price labels are set in Plans & Entitlements.`,
          });
        }
        const billingMatch = url.pathname.match(
          /^\/api\/horizon\/admin\/billing\/([^/]+)$/);
        if (billingMatch && req.method === 'PUT') {
          if (!(await requirePermission('billing.manage'))) return;
          const body = await readJson(req);
          const { error, record } = validateBillingInput(body);
          if (error) return send(res, 400, { error });
          const { tenants, plans } = await loadTenancy();
          const tenant = tenants.find(
            (t) => t.id === decodeURIComponent(billingMatch[1]));
          if (!tenant) return send(res, 404, { error: 'Tenant not found.' });
          tenant.billing = record ? {
            ...record, updatedAt: new Date().toISOString(),
            updatedBy: user.id,
          } : null;
          await saveTenants(tenants);
          const billing = effectiveBilling(tenant);
          await audit(user, tenant.id, 'billing.updated',
            `${billing.status} allowed=${billing.allowed}`);
          return send(res, 200, { ok: true, billing,
            tenant: publicTenant(tenant, plans, user,
              await loadWorkspaces()) });
        }

        // One visibility rule for the audit JSON and its CSV export
        // (v0.11.2): master sees all (or one tenant), a tenant admin
        // sees only their tenant when the plan includes the audit
        // log, everyone else sees only their own entries.
        const visibleAudit = async () => {
          const { plans, tenant } = await tenantFromQuery();
          const allRows = (await store.getSetting('auditLog')) || [];
          if (isMaster(user)) {
            return { visible: url.searchParams.get('tenantId')
              ? allRows.filter((r) => r.tenantId === url.searchParams.get('tenantId'))
              : allRows };
          }
          // Master invisible in audit for everyone else.
          const hidden = await hiddenMasterIdsFor(user);
          const rows = allRows.filter((r) => !hidden.has(r.actorId));
          if (tenant && (canAdminTenant(tenant, user)
            || hasPermission(user, 'audit.view', await loadGroups()))) {
            const ent = entitlementsFor(tenant, plans, ALL_KINDS);
            if (!ent.features.auditLog) {
              return { error: { code: 'not_entitled',
                error: `The audit log is not included in the ${ent.planName} plan.` } };
            }
            return { visible: rows.filter((r) => r.tenantId === tenant.id) };
          }
          return { visible: rows.filter((r) => r.actorId === user.id) };
        };

        if (route === 'GET /api/horizon/audit') {
          const limit = Math.min(500, Math.max(1,
            Number(url.searchParams.get('limit')) || 100));
          const { visible, error } = await visibleAudit();
          if (error) return send(res, 403, error);
          return send(res, 200, { entries: visible.slice(-limit).reverse() });
        }

        if (route === 'GET /api/horizon/audit.csv') {
          // Audit CSV export (v0.11.2): every entry the caller may
          // already see in the audit log (same visibility rule,
          // newest first), allowlisted fields only, formula-safe.
          // Exporting launches, provisions and changes nothing.
          const { visible, error } = await visibleAudit();
          if (error) return send(res, 403, error);
          const cell = (v) => {
            let text = v === null || v === undefined ? '' : String(v);
            if (/^[\s\uFEFF]*[=+\-@\t\r|%]/.test(text)) text = `'${text}`;
            return `"${text.replace(/"/g, '""')}"`;
          };
          const headers = ['ID', 'At', 'Actor Email', 'Tenant ID', 'Action', 'Detail'];
          const rows = [...visible].reverse()
            .map((r) => [r.id, r.at, r.actorEmail || '', r.tenantId || '',
              r.action, r.detail || '']);
          const csv = '\uFEFF' + [headers, ...rows]
            .map((row) => row.map(cell).join(',')).join('\r\n') + '\r\n';
          await activity(user, 'security', 'Audit CSV exported',
            `${rows.length} entries`);
          res.writeHead(200, {
            'content-type': 'text/csv; charset=utf-8',
            'content-disposition': 'attachment; filename="nova-horizon-audit.csv"',
            'cache-control': 'no-store',
            'x-total-count': String(rows.length),
          });
          return res.end(csv);
        }

        if (route === 'GET /api/horizon/users-roles') {
          const { tenants, tenant } = await tenantFromQuery();
          if (!tenant || !visibleTenants(tenants, user)
            .some((t) => t.id === tenant.id)) {
            return send(res, 404, { error: 'Tenant not found.' });
          }
          const users = await store.listUsers();
          const rosterGroups = await loadGroups();
          // Master invisible: only the master sees the master here.
          const roster = visibleUsersFor(user, users)
            .filter((u) => isMaster(u) || tenant.memberRoles[u.id])
            .map((u) => ({ id: u.id, email: u.email,
              displayName: u.displayName, globalRole: u.role,
              tenantRole: tenantRoleOf(tenant, u),
              disabled: Boolean(u.disabled),
              emailVerified: Boolean(u.emailVerified),
              totpEnabled: Boolean(u.totpEnabled),
              groups: groupsForUser(u, rosterGroups).map((g) => g.name),
              permissions: (canAdminTenant(tenant, user)
                || u.id === user.id)
                ? permissionsForUser(u, rosterGroups) : [] }));
          return send(res, 200, { tenantId: tenant.id,
            canManage: canAdminTenant(tenant, user), users: roster });
        }

        if (route === 'GET /api/horizon/sso-contract') {
          return send(res, 200, {
            contract: 'nova-horizon-sso-handoff/v1',
            token: 'HS256 JWT signed with the per-app shared secret (HORIZON_APP_<APP>_SSO_SECRET, environment only)',
            claims: ['iss=nova-horizon', 'aud=<app kind>', 'sub', 'email',
              'name', 'tenantId', 'tenantSlug', 'workspaceId', 'role',
              'iat', 'exp (5 minutes)', 'jti (single-use)'],
            verify: 'POST /api/horizon/sso/verify with header x-horizon-app-secret and JSON {app, token}; returns claims once, replay is rejected.',
            configuredApps: SUITE_APPS
              .filter(([k]) => env[`HORIZON_APP_${k.toUpperCase()}_SSO_SECRET`])
              .map(([k]) => k),
          });
        }

        return send(res, 404, { error: 'Not found.' });
      }

      // Static frontend (built dist) with SPA fallback; /horizon is the
      // old in-NovaCloud path and redirects to this instance's root.
      if (url.pathname === '/horizon' || url.pathname.startsWith('/horizon/')) {
        res.writeHead(302, { location: '/' });
        return res.end();
      }
      const dist = path.join(ROOT, 'dist');
      const requested = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
      const filePath = path.join(dist, requested);
      if (!filePath.startsWith(dist)) return send(res, 400, 'Bad path');
      try {
        const data = await readFile(filePath);
        const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.webp': 'image/webp', '.json': 'application/json' };
        res.writeHead(200, { 'content-type': types[path.extname(filePath)] || 'application/octet-stream', 'cache-control': requested.startsWith('assets/') ? 'public, max-age=31536000, immutable' : 'no-cache' });
        return res.end(data);
      } catch {
        try {
          const index = await readFile(path.join(dist, 'index.html'));
          res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
          return res.end(index);
        } catch {
          return send(res, 503, 'Nova Horizon frontend is not built yet. Run npm run build.');
        }
      }
    } catch (err) {
      return send(res, 500, { error: `Nova Horizon error: ${err.message}` });
    }
  };
  const server = tlsOptions ? httpsCreateServer(tlsOptions, handler) : httpCreateServer(handler);

  return { server, store, tls: Boolean(tlsOptions), monitor };
}

async function verifyIdToken(idToken, disc, novagate) {
  if (!idToken) throw new Error('NovaGate returned no id_token');
  const [headerB64, payloadB64, signatureB64] = idToken.split('.');
  const header = JSON.parse(Buffer.from(headerB64, 'base64url').toString());
  const claims = JSON.parse(Buffer.from(payloadB64, 'base64url').toString());
  if (claims.exp && claims.exp * 1000 < Date.now()) throw new Error('id_token expired');
  if (claims.aud !== novagate.clientId) throw new Error('id_token audience mismatch');
  const jwksRes = await fetch(disc.jwks_uri, { signal: AbortSignal.timeout(5000) });
  if (!jwksRes.ok) throw new Error('Could not read NovaGate JWKS');
  const jwks = await jwksRes.json();
  const jwk = jwks.keys.find((k) => k.kid === header.kid) || jwks.keys[0];
  if (!jwk) throw new Error('NovaGate JWKS has no signing key');
  const key = createPublicKey({ key: jwk, format: 'jwk' });
  const ok = cryptoVerify('RSA-SHA256', Buffer.from(`${headerB64}.${payloadB64}`),
    key, Buffer.from(signatureB64, 'base64url'));
  if (!ok) throw new Error('id_token signature did not verify');
  return claims;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const wanted = Number(process.env.PORT || 3000);
  const { server, store, tls } = await createHorizonServer();
  const scheme = tls ? 'https' : 'http';
  // Free-port: if the wanted port is taken by something else, walk up
  // (installer normally pre-picks a free port and records it in .env).
  let port = wanted;
  server.on('error', (err) => {
    if (err.code === 'EADDRINUSE' && port < wanted + 50) {
      port += 1;
      console.log(`Port ${port - 1} is in use; trying ${port}...`);
      server.listen(port);
    } else { console.error(err); process.exit(1); }
  });
  server.listen(port, () => {
    console.log(`Nova Horizon ${VERSION} listening on ${scheme}://0.0.0.0:${port} (storage: ${store.kind})`);
    console.log(`Open ${scheme}://<this-host>:${port} and create the first administrator in the web GUI.`);
  });
}
