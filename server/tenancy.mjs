// Nova Horizon multi-tenancy (v0.11): master admin delegates tenant
// organizations; each tenant has a plan whose entitlements gate which
// suite apps/features it may use. Pure helpers — persistence lives in
// horizon_settings (no schema migration; a v0.10.x instance upgrades
// in place and its existing workspaces join a legacy default tenant
// with no plan assigned, i.e. unrestricted until a master admin
// deliberately assigns a plan). No invented prices: a plan price is
// null ("Not set") until the operator configures a label.

import { cleanBilling } from './billing.mjs';

export const PLAN_IDS = ['free', 'premium', 'enterprise'];
export const TENANT_ROLES = ['tenant_admin', 'member', 'viewer'];
export const PROVISION_STATES = [
  'not_started', 'pending', 'provisioned', 'not_configured',
  'failed', 'suspended', 'not_available_self_hosted',
];

const apps = (kinds, all) => Object.fromEntries(
  all.map((kind) => [kind, kinds.includes(kind)]));

/** Default plans. `allKinds` = SUITE_APPS kinds from server.mjs. */
export function defaultPlans(allKinds) {
  return {
    free: {
      id: 'free', name: 'Free', priceLabel: null,
      description: 'Core collaboration apps for a small tenant.',
      apps: apps(['workspace', 'novamail', 'sites'], allKinds),
      features: {
        ssoHandoff: false, auditLog: false, embeddedLaunch: true,
        autoProvision: true, apiAccess: false, prioritySupport: false,
      },
      limits: { seats: 5, workspaces: 2 },
    },
    premium: {
      id: 'premium', name: 'Premium', priceLabel: null,
      description: 'Business apps, SSO handoff, and audit log.',
      apps: apps(['workspace', 'novamail', 'sites', 'horussupport',
        'nexuscrm', 'novamdm', 'lightnas', 'ledgerlens'], allKinds),
      features: {
        ssoHandoff: true, auditLog: true, embeddedLaunch: true,
        autoProvision: true, apiAccess: false, prioritySupport: false,
      },
      limits: { seats: 50, workspaces: 10 },
    },
    enterprise: {
      id: 'enterprise', name: 'Enterprise', priceLabel: null,
      description: 'Every Nova app including Cyverax Horus Shield, NexusRMM, NovaEcoms and NovaCloud infrastructure.',
      apps: apps(allKinds, allKinds),
      features: {
        ssoHandoff: true, auditLog: true, embeddedLaunch: true,
        autoProvision: true, apiAccess: true, prioritySupport: true,
      },
      limits: { seats: null, workspaces: null },
    },
  };
}

/** Merge operator-saved plan overrides over defaults, allowlisted. */
export function effectivePlans(saved, allKinds) {
  const plans = defaultPlans(allKinds);
  if (saved && typeof saved === 'object') {
    for (const id of PLAN_IDS) {
      const over = saved[id];
      if (!over || typeof over !== 'object') continue;
      if (typeof over.name === 'string' && over.name.trim()) {
        plans[id].name = over.name.trim().slice(0, 60);
      }
      // Price is a display label the operator sets; never invented.
      plans[id].priceLabel = typeof over.priceLabel === 'string'
        && over.priceLabel.trim()
        ? over.priceLabel.trim().slice(0, 60) : null;
      if (typeof over.description === 'string') {
        plans[id].description = over.description.trim().slice(0, 300);
      }
      if (over.apps && typeof over.apps === 'object') {
        for (const kind of allKinds) {
          if (typeof over.apps[kind] === 'boolean') plans[id].apps[kind] = over.apps[kind];
        }
      }
      if (over.features && typeof over.features === 'object') {
        for (const key of Object.keys(plans[id].features)) {
          if (typeof over.features[key] === 'boolean') {
            plans[id].features[key] = over.features[key];
          }
        }
      }
      if (over.limits && typeof over.limits === 'object') {
        for (const key of ['seats', 'workspaces']) {
          const v = over.limits[key];
          if (v === null) plans[id].limits[key] = null;
          else if (Number.isFinite(Number(v)) && Number(v) > 0) {
            plans[id].limits[key] = Math.trunc(Number(v));
          }
        }
      }
    }
  }
  return plans;
}

export const isMaster = (user) => Boolean(user)
  && (user.role === 'admin' || user.role === 'master_admin');

/**
 * Entitlements for a tenant. A tenant with no plan assigned (legacy
 * default tenant from a pre-v0.11 instance) is unrestricted and says
 * so; assigning any plan turns gating on.
 */
export function entitlementsFor(tenant, plans, allKinds) {
  if (!tenant || !tenant.planId || !plans[tenant.planId]) {
    return {
      planId: null, planName: 'No plan assigned', priceLabel: null,
      unrestricted: true,
      apps: Object.fromEntries(allKinds.map((k) => [k, true])),
      features: {
        ssoHandoff: true, auditLog: true, embeddedLaunch: true,
        autoProvision: true, apiAccess: true, prioritySupport: true,
      },
      limits: { seats: null, workspaces: null },
    };
  }
  const plan = plans[tenant.planId];
  return {
    planId: plan.id, planName: plan.name, priceLabel: plan.priceLabel,
    unrestricted: false, apps: { ...plan.apps },
    features: { ...plan.features }, limits: { ...plan.limits },
  };
}

export const slugify = (name) => String(name || '').toLowerCase()
  .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48)
  || 'tenant';

export function cleanTenant(raw, allKinds) {
  if (!raw || typeof raw !== 'object' || !raw.id) return null;
  const memberRoles = {};
  if (raw.memberRoles && typeof raw.memberRoles === 'object') {
    for (const [uid, role] of Object.entries(raw.memberRoles).slice(0, 1000)) {
      if (TENANT_ROLES.includes(role)) memberRoles[String(uid).slice(0, 80)] = role;
    }
  }
  return {
    id: String(raw.id),
    name: String(raw.name || 'Tenant').slice(0, 120),
    slug: slugify(raw.slug || raw.name),
    planId: PLAN_IDS.includes(raw.planId) ? raw.planId : null,
    status: raw.status === 'suspended' ? 'suspended' : 'active',
    memberRoles,
    createdAt: raw.createdAt || null,
    createdBy: raw.createdBy || null,
    // Per-tenant entitlement overrides set by the master admin; they
    // win over the plan (e.g. grant one extra app to one tenant).
    appOverrides: Object.fromEntries(allKinds
      .filter((k) => typeof raw.appOverrides?.[k] === 'boolean')
      .map((k) => [k, raw.appOverrides[k]])),
    // Manual subscription record (v0.11.4); null = not configured,
    // unrestricted exactly as before billing existed.
    billing: cleanBilling(raw.billing),
  };
}

/** Plan entitlement with per-tenant overrides applied. */
export function appEntitled(tenant, plans, allKinds, kind) {
  if (tenant && typeof tenant.appOverrides?.[kind] === 'boolean') {
    return tenant.appOverrides[kind];
  }
  return Boolean(entitlementsFor(tenant, plans, allKinds).apps[kind]);
}

export const tenantRoleOf = (tenant, user) => {
  if (!tenant || !user) return null;
  if (isMaster(user)) return 'master_admin';
  return tenant.memberRoles?.[user.id] || null;
};

export const canAdminTenant = (tenant, user) => {
  const role = tenantRoleOf(tenant, user);
  return role === 'master_admin' || role === 'tenant_admin';
};

/** Tenants a user may see at all (isolation boundary). */
export const visibleTenants = (tenants, user) => (isMaster(user)
  ? tenants
  : tenants.filter((t) => Boolean(t.memberRoles?.[user.id])));

/**
 * Decide a launch. Pure so the gating order is testable:
 * suspended tenant > plan entitlement > workspace switch (checked by
 * caller) > app configured. Provisioning is cloud-only.
 */
export function launchDecision({
  tenant, plans, allKinds, kind, appConfigured, deploymentMode,
  provisionRecord, billing,
}) {
  if (tenant && tenant.status === 'suspended') {
    return { allowed: false, status: 403,
      error: `${tenant.name} is suspended. Ask the master administrator.` };
  }
  // Billing gate (v0.11.4): only a master-saved record can block
  // (expired trial / canceled / period ended with cancel scheduled).
  // No record derives allowed=true, so legacy tenants never lock out.
  if (billing && !billing.allowed) {
    return { allowed: false, status: 403, code: 'billing_blocked',
      error: billing.detail };
  }
  if (!appEntitled(tenant, plans, allKinds, kind)) {
    const ent = entitlementsFor(tenant, plans, allKinds);
    return { allowed: false, status: 403, code: 'not_entitled',
      error: `This app is not included in the ${ent.planName} plan for ${tenant?.name || 'your tenant'}. Ask the master administrator to change the plan or grant it.` };
  }
  if (!appConfigured) {
    return { allowed: false, status: 501, code: 'not_configured',
      error: 'This app is not configured on this Horizon instance yet.' };
  }
  const cloud = deploymentMode === 'cloud';
  const needsProvision = cloud && !provisionRecord;
  return {
    allowed: true,
    needsProvision,
    provisionState: provisionRecord?.status
      || (cloud ? 'not_started' : 'not_available_self_hosted'),
  };
}

// --- App categories (v0.11.6): every suite app belongs to exactly one
// launcher category; Finance holds LedgerLens, Commerce NovaEcoms.
export const APP_CATEGORIES = [
  { id: 'security', label: 'Security' },
  { id: 'it-operations', label: 'IT Operations' },
  { id: 'business', label: 'Business' },
  { id: 'commerce', label: 'Commerce' },
  { id: 'finance', label: 'Finance' },
  { id: 'collaboration', label: 'Collaboration' },
];
export const APP_CATEGORY_BY_KIND = {
  horus: 'security',
  nexusrmm: 'it-operations', novamdm: 'it-operations',
  lightnas: 'it-operations', novacloud: 'it-operations',
  horussupport: 'business', nexuscrm: 'business',
  novaecoms: 'commerce',
  ledgerlens: 'finance',
  workspace: 'collaboration', novamail: 'collaboration',
  sites: 'collaboration',
};
export const categoryForKind = (kind) => {
  const id = APP_CATEGORY_BY_KIND[kind] || 'business';
  return APP_CATEGORIES.find((c) => c.id === id)
    || { id, label: id };
};

// --- Groups & permissions (v0.11.6): the master administrator (or a
// groups.manage holder, within their own permissions) delegates named
// groups; membership grants permissions server-side. The master holds
// every permission implicitly and is never a group member.
export const PERMISSIONS = [
  { id: 'apps.configure', label: 'Configure suite apps' },
  { id: 'users.manage', label: 'Manage people' },
  { id: 'tenants.manage', label: 'Manage tenants' },
  { id: 'plans.manage', label: 'Manage plans & entitlements' },
  { id: 'billing.manage', label: 'Manage billing records' },
  { id: 'provisioning.manage', label: 'Retry provisioning' },
  { id: 'audit.view', label: 'View tenant audit log' },
  { id: 'groups.manage', label: 'Manage groups & permissions' },
];
export const PERMISSION_IDS = PERMISSIONS.map((p) => p.id);

export function cleanGroup(raw) {
  if (!raw || typeof raw !== 'object' || !raw.id) return null;
  const name = String(raw.name || '').trim().slice(0, 80);
  if (!name) return null;
  return {
    id: String(raw.id).slice(0, 80),
    name,
    description: String(raw.description || '').trim().slice(0, 300),
    permissions: [...new Set((Array.isArray(raw.permissions)
      ? raw.permissions : []).filter((p) => PERMISSION_IDS.includes(p)))],
    memberIds: [...new Set((Array.isArray(raw.memberIds)
      ? raw.memberIds : []).map(String).slice(0, 1000))],
    createdAt: raw.createdAt || null,
    createdBy: raw.createdBy || null,
    updatedAt: raw.updatedAt || null,
  };
}
export const cleanGroups = (saved) => (Array.isArray(saved)
  ? saved.map(cleanGroup).filter(Boolean) : []);

export function permissionsForUser(user, groups) {
  if (!user) return [];
  if (isMaster(user)) return [...PERMISSION_IDS];
  const granted = new Set();
  for (const group of cleanGroups(groups)) {
    if (group.memberIds.includes(user.id)) {
      for (const p of group.permissions) granted.add(p);
    }
  }
  return PERMISSION_IDS.filter((p) => granted.has(p));
}
export const hasPermission = (user, permission, groups) =>
  permissionsForUser(user, groups).includes(permission);
export const groupsForUser = (user, groups) => (user
  ? cleanGroups(groups).filter((g) => g.memberIds.includes(user.id))
  : []);

// Master invisibility (v0.11.6): non-master people never see the
// master administrator in rosters, member lists, or audit actors.
// The master sees everyone, including themselves.
export const visibleUsersFor = (viewer, users) => (isMaster(viewer)
  ? users
  : users.filter((u) => !isMaster(u)));
export const masterIdsOf = (users) => new Set(
  users.filter((u) => isMaster(u)).map((u) => u.id));
