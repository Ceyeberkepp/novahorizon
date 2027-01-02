// Nova Horizon billing lifecycle (v0.11.4): a per-tenant subscription
// record the master administrator manages by hand (offline/manual
// billing). There is still no payment provider connected and no
// invoice exists until one is; prices stay operator-set labels on the
// plan, never invented here. A tenant with no billing record is
// exactly as before this slice: not_configured and unrestricted, so
// upgrading never locks anyone out. Only a record the master
// deliberately saved can change access:
//   trialing  -> allowed until trialEndsAt, then blocked
//   active    -> allowed; past currentPeriodEnd it reads past_due
//                (grace, needs attention) unless cancelAtPeriodEnd,
//                in which case access ends at currentPeriodEnd
//   past_due  -> allowed, needs attention
//   canceled  -> blocked, unless cancelAtPeriodEnd with a future
//                currentPeriodEnd (allowed until that date)

export const BILLING_STATUSES = [
  'not_configured', 'trialing', 'active', 'past_due', 'canceled',
];

const cleanDate = (value) => {
  if (value === null || value === undefined || value === '') return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
};

/** Allowlisted billing record from stored tenant JSON, or null. */
export function cleanBilling(raw) {
  if (!raw || typeof raw !== 'object') return null;
  if (!BILLING_STATUSES.includes(raw.status)
    || raw.status === 'not_configured') return null;
  const trialEndsAt = cleanDate(raw.trialEndsAt);
  const currentPeriodStart = cleanDate(raw.currentPeriodStart);
  const currentPeriodEnd = cleanDate(raw.currentPeriodEnd);
  if (trialEndsAt === undefined || currentPeriodStart === undefined
    || currentPeriodEnd === undefined) return null;
  return {
    status: raw.status,
    trialEndsAt, currentPeriodStart, currentPeriodEnd,
    cancelAtPeriodEnd: Boolean(raw.cancelAtPeriodEnd),
    // Operator note (e.g. how this tenant pays offline). Master-only
    // in API responses; never shown to the tenant.
    note: typeof raw.note === 'string' ? raw.note.slice(0, 300) : '',
    updatedAt: cleanDate(raw.updatedAt) || null,
    updatedBy: raw.updatedBy ? String(raw.updatedBy).slice(0, 80) : null,
  };
}

/**
 * Validate master input for PUT /api/horizon/admin/billing/:tenantId.
 * Returns { error } or { record } (record null clears billing back to
 * not_configured/unrestricted). Dates must parse; a period end must
 * come after its start; trialing needs a trial end date so an expired
 * trial is never ambiguous.
 */
export function validateBillingInput(body) {
  if (!body || typeof body !== 'object') {
    return { error: 'Send the billing status.' };
  }
  const status = String(body.status || '');
  if (!BILLING_STATUSES.includes(status)) {
    return { error: `Billing status must be one of: ${BILLING_STATUSES.join(', ')}.` };
  }
  if (status === 'not_configured') return { record: null };
  const trialEndsAt = cleanDate(body.trialEndsAt);
  const currentPeriodStart = cleanDate(body.currentPeriodStart);
  const currentPeriodEnd = cleanDate(body.currentPeriodEnd);
  if (trialEndsAt === undefined) return { error: 'Trial end must be a valid date.' };
  if (currentPeriodStart === undefined) return { error: 'Period start must be a valid date.' };
  if (currentPeriodEnd === undefined) return { error: 'Period end must be a valid date.' };
  if (status === 'trialing' && !trialEndsAt) {
    return { error: 'A trial needs a trial end date.' };
  }
  if (currentPeriodStart && currentPeriodEnd
    && currentPeriodEnd <= currentPeriodStart) {
    return { error: 'Period end must be after period start.' };
  }
  const cancelAtPeriodEnd = Boolean(body.cancelAtPeriodEnd);
  if (cancelAtPeriodEnd && !currentPeriodEnd) {
    return { error: 'Cancel at period end needs a period end date.' };
  }
  return {
    record: {
      status, trialEndsAt, currentPeriodStart, currentPeriodEnd,
      cancelAtPeriodEnd,
      note: typeof body.note === 'string' ? body.note.trim().slice(0, 300) : '',
    },
  };
}

/**
 * Derived billing state for a tenant at `nowMs`. `status` is what the
 * UI shows (a stored active past its period end reads past_due, an
 * expired trial reads trial_expired); `allowed` is the launch gate;
 * `attention` feeds Needs attention. No record = not_configured and
 * allowed (legacy behavior preserved).
 */
export function effectiveBilling(tenant, nowMs = Date.now()) {
  const record = cleanBilling(tenant?.billing);
  if (!record) {
    return {
      configured: false, status: 'not_configured', storedStatus: null,
      allowed: true, attention: false,
      trialEndsAt: null, currentPeriodStart: null, currentPeriodEnd: null,
      cancelAtPeriodEnd: false, updatedAt: null,
      detail: 'Billing is not configured for this tenant. No payment provider is connected and no invoices exist.',
    };
  }
  const base = {
    configured: true, storedStatus: record.status,
    trialEndsAt: record.trialEndsAt,
    currentPeriodStart: record.currentPeriodStart,
    currentPeriodEnd: record.currentPeriodEnd,
    cancelAtPeriodEnd: record.cancelAtPeriodEnd,
    updatedAt: record.updatedAt,
  };
  const past = (iso) => iso !== null && new Date(iso).getTime() <= nowMs;
  if (record.status === 'trialing') {
    if (past(record.trialEndsAt)) {
      return { ...base, status: 'trial_expired', allowed: false,
        attention: true,
        detail: `The trial ended ${record.trialEndsAt}. App launches are blocked until the master administrator activates billing.` };
    }
    return { ...base, status: 'trialing', allowed: true, attention: false,
      detail: `Trial runs until ${record.trialEndsAt}.` };
  }
  if (record.status === 'canceled') {
    if (record.cancelAtPeriodEnd && !past(record.currentPeriodEnd)) {
      return { ...base, status: 'canceled', allowed: true, attention: true,
        detail: `Canceled; access continues until ${record.currentPeriodEnd}.` };
    }
    return { ...base, status: 'canceled', allowed: false, attention: true,
      detail: 'Billing is canceled. App launches are blocked until the master administrator reactivates billing.' };
  }
  if (record.status === 'past_due') {
    return { ...base, status: 'past_due', allowed: true, attention: true,
      detail: 'Billing is past due. Access continues; the master administrator needs to bring it current.' };
  }
  // active
  if (past(record.currentPeriodEnd)) {
    if (record.cancelAtPeriodEnd) {
      return { ...base, status: 'canceled', allowed: false, attention: true,
        detail: `Access ended at the period end (${record.currentPeriodEnd}). App launches are blocked until the master administrator reactivates billing.` };
    }
    return { ...base, status: 'past_due', allowed: true, attention: true,
      detail: `The billing period ended ${record.currentPeriodEnd} and has not been renewed. Access continues; the master administrator needs to extend the period.` };
  }
  return { ...base, status: 'active', allowed: true, attention: false,
    detail: record.currentPeriodEnd
      ? `Active until ${record.currentPeriodEnd}${record.cancelAtPeriodEnd ? ' (cancels at period end)' : ''}.`
      : 'Active. No period end is set.' };
}

/**
 * Real usage against plan limits for the Billing tab. Counts come
 * from live tenant/workspace/provisioning records; a null limit is
 * unlimited and never reports over-limit.
 */
export function usageSummary({ tenant, entitlements, workspaces,
  provisionRecords, entitledKinds, allKinds }) {
  const seatsUsed = Object.keys(tenant?.memberRoles || {}).length;
  const workspacesUsed = (workspaces || [])
    .filter((w) => (w.tenantId || 'default') === tenant?.id).length;
  const records = (provisionRecords || [])
    .filter((r) => r.tenantId === tenant?.id);
  const meter = (used, limit) => ({
    used, limit: limit ?? null,
    overLimit: limit !== null && limit !== undefined && used > limit,
  });
  return {
    seats: meter(seatsUsed, entitlements?.limits?.seats),
    workspaces: meter(workspacesUsed, entitlements?.limits?.workspaces),
    appsEntitled: (entitledKinds || []).length,
    appsTotal: (allKinds || []).length,
    provisioned: records.filter((r) => r.status === 'provisioned').length,
    provisioningAttention: records.filter(
      (r) => ['failed', 'not_configured'].includes(r.status)).length,
  };
}
