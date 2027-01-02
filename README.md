# Nova Horizon

<p align="center"><img src="public/logo.png" alt="Nova Horizon logo" width="220"></p>

*Endless solutions. Endless support.*

Nova Horizon is the suite entrance for the Nova apps — one account/login,
app launcher tiles with live (real, probed) status, client workspace, and
the right-hand **Needs attention / Suite health** panels aligned with the
tile rows. Settings is pinned at the sidebar bottom; the version appears
only in **Settings > About**, never on the dashboard.

## Own repo, own instance

Nova Horizon is its **own repository and its own instance/container**,
separate from the NovaCloud infrastructure console. It runs **on**
NovaCloud infrastructure (VMs/containers/networking/storage/databases/
NovaGate identity) with its own domain and login. Clients use Horizon as
the suite entrance only; they never reach the NovaCloud operator console
from here. Oracle AI is Horus-system only and is not a Horizon surface.

This repository was extracted from the `/horizon` surface that previously
lived inside NovaCloud, keeping the approved design exactly: logo concept
A, Apple HIG visual design, aligned panels, wordmark on one line.

## Run it

Bare container/host, one paste — nothing assumed present, not even curl.
The installer bootstraps curl/openssl/tar (apt/dnf/yum/apk), downloads
the checksum-verified prebuilt bundle from GitHub Releases when one is
published for the installer version — otherwise it downloads the GitHub
source archive, verifies its `package.json` version matches the
installer exactly, and uses the committed prebuilt frontend in
`release-dist/` (no frontend build on the target either way; source
mode always installs production dependencies fresh with `npm ci` in a staging directory — never reusing a previous version's `node_modules` — verifies the staged server imports its dependencies and that an existing PostgreSQL answers a timed `SELECT 1` before touching the running install, snapshots the previous code to `.rollback-prev/`, and rolls back to it if the new version does not answer its health check; data is never deleted), installs Node.js 22 if no Node 20+ is present, sets up its
own loopback PostgreSQL cluster tuned small (64MB shared_buffers, 20
connections; honest labeled JSON fallback if PostgreSQL cannot be
installed), generates its own secrets and a self-signed HTTPS
certificate, picks a free port from 3000 up, and runs as a service
(systemd with MemoryMax=1G, or a detached pidfile service). Sized for a
2 GB RAM / 25 GB storage container. Re-running upgrades in place and
keeps data, secrets and port; `--remove` / `--remove-data` uninstall.

```sh
curl -fsSL https://raw.githubusercontent.com/Ceyeberkepp/novahorizon/main/bootstrap.sh | sh
```

Then open the printed `https://<host>:<port>` URL (accept the self-signed
certificate warning, or put your own domain/certificate in front) and
create the first administrator in the web GUI. Setup closes permanently
after that. No install token, no seeded admin prompt — do setup
immediately, the first opener becomes admin.

Container alternative:

```sh
docker build -t nova-horizon .
docker run -d --name nova-horizon -p 3000:3000 \
  -e DATABASE_URL=postgres://user:pass@host:5432/nova_horizon \
  nova-horizon
```

## Zoho-like depth (v0.11, app contract v0.11.1)

v0.11.7 renames the Nova Support tile (formerly HorusSupport) with its approved logo; app kind `horussupport` unchanged. v0.11.6 groups the launcher into categories (Security, IT Operations,
Business, Commerce, **Finance** with LedgerLens, Collaboration) on
desktop and mobile, adds Settings **Groups & permissions** (named
groups grant server-side permissions such as apps.configure,
users.manage, tenants.manage, plans.manage, billing.manage,
provisioning.manage, audit.view, groups.manage; role changes stay
master-only and a groups manager can only grant permissions they
hold), and makes the master administrator invisible to non-master
people in rosters, workspace member lists, calendar creators, and
audit actors. NovaEcoms (Commerce, enterprise) keeps honest
not-configured provisioning/SSO states until its URL, provision path,
and SSO secret are configured; tenant suspension blocks its launch
and reports app-side lifecycle honestly when provisioning never
completed. No prices are invented.
v0.11.5 registers **LedgerLens** (finance: personal/business ledger,
transactions, reports, CSV import/export) in the launcher and plan
entitlements — premium and enterprise included, free excluded. Its tile
stays honest not-configured until an admin sets the LedgerLens URL in
Settings (or `HORIZON_APP_LEDGERLENS_URL`); LedgerLens reports its real
version at `/api/health`.
v0.11.4 adds the billing lifecycle: the master administrator manages a
per-tenant manual subscription record in **Billing** (trialing with a
trial end date, active with a period, past due, canceled, cancel at
period end, master-only operator note) with real seat/workspace/app
usage against plan limits. An expired trial or a canceled subscription
blocks app launches and provisioning retries server-side and flags
Needs attention; past due keeps access. There is still no payment
provider and no invoices, and prices stay operator-set labels. A
tenant with no billing record is not configured and unrestricted,
exactly as before — upgrading locks nobody out.
v0.11.3 completes the app registry: **NovaEcoms** and **NovaCloud**
join the launcher/entitlements, and the Horus tile carries its public
name **Cyverax Horus Shield**. Cyverax Horus Shield, NexusRMM,
NovaEcoms and NovaCloud infrastructure are enterprise-plan
entitlements (free/premium tenants see them locked; master overrides
still win). Tiles stay honest not-configured until an admin sets each
app URL/secret in Settings — registering an app invents no online
state and no SSO contract the app does not implement yet.
v0.11.2 adds audit CSV export (`GET /api/horizon/audit.csv`, **Export
audit CSV** in Activity): every audit entry the caller may already
see — master all/one tenant, tenant admin only their tenant when the
plan includes the audit log, everyone else only their own —
allowlisted fields, formula-safe; exporting changes nothing.
v0.11.1 delivers the SSO handoff token to apps in the URL fragment and propagates tenant suspend/reactivate to provisioned apps. NovaMDM v0.58 and Nexus CRM v0.61 implement the full app-side contract (see `docs/SSO-HANDOFF.md`); other suite apps do not yet.


Tabs: **Home** (welcome dashboard), **Apps**, **Workspaces / Tenants**,
**Plans & Entitlements**, **Users / Roles**, **Provisioning**,
**Billing**, **Activity** (with tenant-scoped audit log), Calendar,
Integrations, Health, Settings — sidebar on desktop, drawer + bottom
nav on mobile, right Needs attention / Suite health panels preserved.

- **Multi-tenant master model:** the master administrator delegates
  tenant organizations and assigns Free / Premium / Enterprise plans.
  Plan entitlements gate which apps/features a tenant can launch
  (locked tiles say so; launch is refused server-side). Prices are
  operator-configured labels — unset means "Price not set", never
  invented. Per-tenant app overrides and tenant suspension are
  master-only. Tenant isolation is enforced server-side (people,
  workspaces, calendar, activity, audit).
- **Embedded launcher:** entitled apps open inside the Horizon window
  (iframe) when marked embeddable and the app allows framing;
  otherwise an in-app shell with an explicit Open full window action.
- **SSO handoff:** short-lived single-use HS256 token per app
  (shared secret env-only) with tenant/role claims and a verify
  endpoint — see `docs/SSO-HANDOFF.md`.
- **Auto-provisioning (cloud only):** first launch of an entitled app
  creates the tenant workspace and calls the app's provision
  endpoint; states are honest (`provisioned`, `not_configured`,
  `failed`, `not_available_self_hosted`). Self-hosted instances
  cannot auto-provision.
- **Billing:** master-managed manual subscription lifecycle
  (trial/active/past-due/canceled) gating launches, real usage vs plan
  limits; no payment provider and no invoices until one is connected,
  no invented prices.
- **Upgrade:** existing instances join a legacy default tenant with
  no plan assigned (unrestricted) until the master admin assigns one;
  nobody loses apps on upgrade. No schema migration.

## Configuration

See `.env.example`. Highlights:

- `DATABASE_URL` — PostgreSQL is the production default. Without it,
  Horizon falls back to a local JSON file and says so in Suite health.
- `NOVAGATE_ISSUER` / `NOVAGATE_CLIENT_ID` / `NOVAGATE_CLIENT_SECRET` —
  NovaGate single sign-on (OIDC authorization code + PKCE; Horizon is the
  relying party, NovaGate inside NovaCloud is the identity provider).
  Register redirect URI `https://<horizon-domain>/api/auth/external/callback`
  in NovaGate. Unconfigured SSO is shown honestly as not configured.
- `NOVACLOUD_URL` — links this instance to its NovaCloud: the NovaGate
  status panel plus a live NovaCloud health probe in Suite health /
  Needs attention (the infrastructure console itself stays separate and
  is never a launcher tile).
- `HORIZON_APP_<APP>_URL` — one per suite tile (Horus, NexusRMM,
  Nova Support, Nexus CRM, NovaMDM, Nexus Workspace, NovaMail, Nova Sites,
  LightNas). Tiles probe `<URL>/api/health` for real status — latency,
  HTTP status, and the app's own reported version/status when it sends
  them (a health body reporting not-ok shows degraded even on HTTP 200).
  Probes are cached 15 seconds (`GET /api/horizon/home?refresh=1`
  bypasses). Unconfigured tiles say "not configured" — no fake online
  states. Optional per app: `HORIZON_APP_<APP>_LAUNCH_PATH` (e.g.
  `/auth/novagate`) + `HORIZON_APP_<APP>_SSO=1` for SSO launch.
- Mail sending (v0.9.1, still in v0.10.0): configure SMTP in **Settings > Mail** — host,
  port, encryption (STARTTLS/SSL/none), username, write-only password
  (encrypted at rest with the instance secret, never returned by the
  API or logged), from name/address — then **Send test email**.
  Status is honest: `not_configured` / `configured_unverified` /
  `verified` (only after a test send the SMTP server accepts) /
  `failed` with the server error. `HORIZON_SMTP_*` env remains a
  bootstrap fallback; Settings wins once saved. For Cyverax BonoHost
  mail the mailbox is contact@cyverax.com — confirm host/port in
  BonoHost webmail settings; Horizon does not guess them.
  Branded HTML templates (forgot-password, verify-email, invite,
  suite alert, test) are editable in Settings with `{{variables}}`,
  sample preview, template test send, reset to default, and their own
  footer/app-signature block (separate from any webmail signature).
  Forgot-password, verification, invite-on-add-person, and alert mail
  all send through these templates. Unconfigured, Horizon says so
  plainly, accounts keep working, and admins issue reset links.
  `HORIZON_PUBLIC_URL` sets the link/logo base.
  **Auto-discovery**: enter an email address in Settings > Mail and
  Horizon checks Mozilla ISPDB autoconfig, domain autoconfig/
  autodiscover, DNS SRV (`_submission`/`_imaps`/`_imap`/`_pop3s`/
  `_pop3`), MX provider patterns, and well-known provider presets,
  labelling each candidate discovered / provider-preset / guessed.
  Apply fills the SMTP fields; the password is still entered by the
  admin, and only a test send verifies. Manual fields remain.
- People CSV export (v0.10.4): an administrator can download a
  people inventory CSV from **Settings > People** (name, email,
  role, disabled/verified/two-factor/terms state, created date).
  Allowlisted fields only — never password hashes or secrets —
  formula-safe, admin-only, and the export is recorded in activity.
- People roles (v0.10.3): an administrator can promote a member to
  administrator or demote an administrator to member in
  **Settings > People** (Make admin / Make member). Role was
  previously fixed at account creation. You cannot change your own
  role, at least one enabled administrator is always kept, and a
  role change signs that person out everywhere so their next
  session carries the new role.
- Calendar editing (v0.10.2): event creator or an administrator can
  edit title/start/end/notes in place (PATCH), same workspace rules.
- Polish (v0.10.0): collapsible sidebar (persisted per person),
  auto-fit layout from phone to wide desktop, working top workspace
  switcher / calendar / notifications / profile menus, multiple
  workspaces (create/rename/delete, members), per-workspace and
  per-person app enable/disable enforced in the launcher and on
  launch, an Integrations view with live Test connection and honest
  next steps, a per-workspace Calendar, profile + preferences
  (theme/density/landing tab/timezone/reduce motion) in Settings,
  and two-factor enrollment by QR code (manual secret as backup).
  Existing v0.9.x data upgrades in place; the old single workspace
  becomes the first workspace with everyone in it.
- Health monitoring (v0.8): every real probe — dashboard loads and a
  background monitor (`HORIZON_MONITOR_INTERVAL_SECONDS`, default 300,
  minimum 30, `0` disables the background monitor) — is recorded
  (30 days, capped). Tiles and the Health report show uptime computed
  from recorded checks only; no recorded checks means no percentage,
  never an invented one. A status change (online/degraded/offline)
  writes an activity entry and can alert: `HORIZON_ALERT_WEBHOOK_URL`
  receives a JSON POST (`app.status_changed` / `app.recovered`),
  HMAC-SHA256 signed in `x-horizon-signature` when
  `HORIZON_ALERT_WEBHOOK_SECRET` is set (both environment-only, never
  shown in Settings), and `HORIZON_ALERT_EMAIL=1` emails administrators
  when mail sending is configured. The first recorded check is a
  baseline and never alerts. `GET /api/horizon/health-history`
  (signed in) returns per-app summaries and recorded checks.
- Deep status (v0.4): optional per-app status endpoint
  (`HORIZON_APP_<APP>_STATUS_PATH`, or Settings > Suite setup) reporting
  `{attention, metrics}` — tiles show the app-reported attention count,
  Needs attention and the Health report surface it, and a status
  endpoint that stops answering degrades the tile honestly. The bearer
  token (`HORIZON_APP_<APP>_STATUS_TOKEN`) is environment-only: never
  stored in Settings, never returned to the browser. With
  `NOVACLOUD_STATUS_TOKEN` set (same value as `NOVACLOUD_HORIZON_TOKEN`
  on NovaCloud), the NovaCloud panel shows real host/VM/container/
  network counts from NovaCloud's token-authenticated summary.

## Full setup in Settings (admin)

An administrator finishes setup in the GUI — no env editing needed after
first boot:

- **Settings > Suite setup** — workspace name plus each Nova app's address,
  health path, SSO launch path, NovaGate-SSO flag and status path. Saved values persist
  (PostgreSQL `horizon_settings`, or the JSON fallback) and win over
  environment bootstrap values; tiles then probe the saved addresses for
  real status. SSO launch deep-links to the app's own NovaGate login
  start — Horizon never mints tokens for suite apps, and an app without
  an SSO launch path launches directly and says so. Suite health shows
  SSO-launch coverage; Needs attention flags the gap when NovaGate is
  configured.
- **Settings > People** — add people (admin/member, temporary password,
  must change at first sign-in), issue one-time 24-hour password reset
  links (only the hash is stored; the link is shown once), and
  disable/enable accounts (disabling signs the person out everywhere).
  Members cannot read or change admin setup. The last enabled administrator
  cannot be disabled.

Local accounts support scrypt passwords, TOTP two-factor authentication,
login rate limiting, password change, and recorded terms acceptance.
Sessions are registered server-side (v0.6): Settings > Account security
lists signed-in devices (sign-in method, IP, since) and can sign out one
device or all other devices; logout, password change/reset and account
disable revoke sessions server-side, so a copied cookie stops working.
Sessions expire after 7 days and are capped at 20 per account (oldest
revoked first). Cookies issued before v0.6 stay valid until they expire
and are shown as a legacy sign-in.
Email verification/reset delivery sends through the configured SMTP
server (NovaMail submission works) and says so plainly until configured.

## Develop

```sh
npm install
npm run build
npm test
npm start
```

Desktop layout is separate from the mobile layout; Android/iPhone reuse
this mobile web app with native functionality (notifications and the
like) added on top in their shells.

## License

Proprietary — see `LICENSE`. Terms and license conditions are presented
in the app and acceptance is recorded.
