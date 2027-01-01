# Nova Horizon SSO handoff + provisioning contract (v0.11.1)

How a suite app accepts a Horizon launch as already-signed-in, and how
Horizon auto-provisions a tenant workspace inside the app on first
click (cloud mode only).

## Launch

`POST /api/horizon/apps/<kind>/launch` (Horizon session) checks, in
order: tenant not suspended → plan entitlement (per-tenant override
wins) → workspace app-access switch → app configured. On first launch
in **cloud** deployment mode it auto-provisions (below), then returns:

```json
{
  "url": "https://app.example.com/auth/novagate",
  "mode": "embedded | sso | direct",
  "embed": { "allowed": true, "url": "…" },
  "provisioning": { "status": "provisioned | not_configured | failed | not_available_self_hosted", "detail": "…" },
  "handoff": { "configured": true, "token": "<HS256 JWT>", "expiresAt": "…", "audience": "<kind>", "tenantId": "…" }
}
```

Embedded launch requires the operator to mark the app embeddable in
Settings (the app must also allow framing for the exact Horizon
origin). Otherwise Horizon shows its in-app shell with an explicit
"Open full window" action.

When a handoff token is minted, Horizon appends it to the launch
and embed URLs as a URL fragment: `#horizon_token=<JWT>`. Fragments
are never sent to a server or written to logs. The app console reads
the fragment, exchanges the token at its own `POST /api/horizon/sso`,
strips the fragment, and reloads already signed in to the claimed
tenant. Apps must never accept the token from the query string.

## Handoff token

HS256 JWT signed with the per-app shared secret, environment-only on
Horizon: `HORIZON_APP_<KIND>_SSO_SECRET`. No secret → no token is
minted and the launch response says so. Claims:

| Claim | Meaning |
|---|---|
| `iss` | `nova-horizon` |
| `aud` | app kind, e.g. `nexuscrm` |
| `sub`, `email`, `name` | the Horizon user |
| `tenantId`, `tenantSlug` | the tenant organization (isolation boundary) |
| `workspaceId` | active Horizon workspace |
| `role` | `master_admin` / `tenant_admin` / `member` / `viewer` |
| `iat`, `exp` | issued / expiry (5 minutes) |
| `jti` | single-use id |

The plan must include the `ssoHandoff` feature (Premium/Enterprise by
default; legacy no-plan tenants are unrestricted).

### Verify (app server-to-server)

```
POST /api/horizon/sso/verify
x-horizon-app-secret: <the app's shared secret>
{ "app": "nexuscrm", "token": "<JWT>" }
→ 200 { "ok": true, "claims": { … } }
```

Horizon verifies signature, audience, issuer, and expiry, and rejects
replay (each `jti` verifies once). The app then creates its own
session scoped to `tenantId` — never trust a tenant id from the
browser. Apps may also verify the JWT locally with the shared secret,
but then single-use is the app's responsibility; the verify endpoint
is the contract.

## Provisioning (cloud only)

On first entitled launch in cloud mode Horizon creates the tenant's
Horizon workspace for the app, then calls the app's provision path
(Settings → Suite setup, or `HORIZON_APP_<KIND>_PROVISION_PATH`):

```
POST <app><provisionPath>
Authorization: Bearer <shared secret>   (when configured)
{ "app": "nexuscrm", "workspaceId": "…",
  "tenant": { "id": "…", "name": "Acme", "slug": "acme" },
  "requestedBy": { "id": "…", "email": "…" } }
→ 2xx = provisioned
```

States stay honest: no provision path → `not_configured` (Horizon
workspace exists, app-side setup pending); endpoint error →
`failed` with the real detail and a retry in Provisioning;
self-hosted deployment → `not_available_self_hosted` and no
auto-provisioning ever runs.

Provisioning must be idempotent by Horizon tenant id and must never
claim the app's default/operator workspace. SSO must land only in
the already-claimed tenant — never the default workspace and never
a just-in-time tenant. A `master_admin` launch must not create or
expose an operator account inside the client tenant (invisible
master).

## Lifecycle

When the master suspends or reactivates a tenant, Horizon calls
each provisioned app's provision path (cloud only) with
`{ "app": "<kind>", "action": "suspend" | "reactivate",
"tenant": { "id": "…", "name": "…", "slug": "…" } }` and the same
Bearer secret. The app suspends its claimed tenant/workspace and
revokes sessions there. Per-app results are returned to the master
and audited; a failed call is reported, never hidden, and the
Horizon launch gate blocks launches either way. Deprovision is an
app-side lifecycle action (`"action": "deprovision"`) that disables
access and retains data for operator export/deletion.

## App-side status

- **NovaMDM v0.58** and **Nexus CRM v0.61** implement the full
  contract: idempotent provisioning, claimed-tenant SSO landing,
  exact-origin embed (`HORIZON_EMBED_ORIGIN`), cloud-only gate,
  invisible master, suspend/reactivate/deprovision lifecycle.
  Configure provision path `/api/horizon/provision` and SSO launch
  path `/` for both.
- Other suite apps do not meet the contract yet; their launches
  stay honest (direct/SSO-path or not-configured) until their
  app-side work lands.

## Tenancy + plans

Master administrator (existing `admin` role) delegates tenant
organizations, assigns Free/Premium/Enterprise plans (price labels are
operator-configured; unset means "Price not set", never invented),
suspends tenants, and grants per-tenant app overrides. Tenant admins
manage only their own tenant's people/workspaces. Isolation is
enforced server-side: cross-tenant reads return 404, the audit log and
activity feed are tenant-scoped, and calendar events require workspace
+ tenant membership. Pre-v0.11 instances upgrade into a legacy default
tenant with no plan assigned (unrestricted until a plan is assigned).
