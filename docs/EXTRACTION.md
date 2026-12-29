# Extraction from NovaCloud `/horizon`

Date: 2026-12-29. Source: `gustavoalmanzavargas-dotcom/Novacloud` main
`cc56702`, `src/horizon/` (`HorizonApp.tsx`, `horizon.css`, `logo.ts`).

Gustavo's direction: Nova Horizon is its own repo too, and its own
instance/container — separate from the NovaCloud infrastructure console,
running on NovaCloud, own domain/login, clients' suite entrance only.

## What moved verbatim

- `src/horizon/HorizonApp.tsx`, `horizon.css`, `logo.ts` — approved
  design unchanged: logo concept A exactly, Apple HIG, Liquid Glass
  sidebar/toolbar, aligned Needs attention / Suite health panels,
  wordmark one line, no version on the dashboard (Settings > About).
- Route patches only: `/horizon` return paths became `/` (this instance's
  root), and a first-run "create administrator" mode was added to the
  existing login card using the same styles.

## What is new in this repo

- `server/server.mjs` — standalone Horizon server implementing the API
  the UI already called: local auth (scrypt, TOTP, rate limit), first-run
  setup, suite tiles with real health probes, launch, terms acceptance
  recording, activity log, About, NovaGate status proxy.
- NovaGate SSO as OIDC relying party (authorization code + PKCE, JWKS
  id_token verification). Honest not-configured state until registered.
- `server/store.mjs` — PostgreSQL production default, JSON-file fallback
  that labels itself in Suite health.
- `Dockerfile`, `install.sh`, `bootstrap.sh` — own container / one-paste
  bare-container install, secrets auto-generated, GUI first admin.

## Honest limits

- Not yet deployed or verified in Gustavo's container; that test is his.
- Suite tiles are real only for apps configured by URL; the rest say
  not configured. Two-way integration depth per app is future work.
- Email verification/reset delivery needs NovaMail/SMTP wiring.
- PostgreSQL SQL is exercised in tests against an in-memory
  PostgreSQL-compatible engine (pg-mem), not yet a live PG server.
- The `/horizon` route inside NovaCloud should become a redirect/shim to
  this instance, then be removed from the NovaCloud console in a
  separate NovaCloud PR once this instance is verified.
