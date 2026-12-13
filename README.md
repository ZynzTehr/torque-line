# Torqueline

Hosted fleet maintenance web application for owner-operators and small trucking fleets. It tracks equipment, dual-trigger preventive maintenance schedules, meter readings, service records, fuel stops, permits, insurance policies, photo receipts, and AI-assisted diagnostics.

## System overview

Torqueline runs on Next.js 16 (App Router with Turbopack, `cacheComponents`, and `partialPrefetching`), React 19, and TypeScript 5 on Node.js 26.x. Data lives in Neon Postgres managed with Drizzle ORM. Neon Auth handles email and password sessions, Neon Object Storage holds private receipt and document photos, and Anthropic Claude handles photo extraction, interval lookups, and diagnostic sessions on the server.

## Subdirectories and system boundaries

| Path | Responsibility |
| --- | --- |
| `src/domain/` | Pure fleet rules: PM status calculation, fuel math, permits, insurance compliance, reading precedence, legacy backup decryption and import planning, ZIP export formatting. No database or network calls. |
| `src/db/` | Drizzle PostgreSQL schema (`schema.ts`) and lazy connection factory (`index.ts`). |
| `src/server/` | Fleet-scoped persistence stores, authorization guards, object storage adapter, AI quota accounting, ZIP export builder, and account purge logic. |
| `src/ai/` | Server-side Anthropic SDK wrapper, structured Zod schemas, photo readers, interval lookup, and multi-turn diagnosis prompts. |
| `src/app/` | Next.js App Router pages, server actions, and route handlers (`/api/auth`, `/api/attachments/[id]`, `/api/export`, `/api/cron/purge-accounts`). |
| `src/components/` | UI shell, sheets, toasts, landing animation, and feature views. |
| `src/lib/` | Auth helpers, brand metadata, and browser-side image resizing. |
| `drizzle/` | Checked-in SQL migrations applied to Neon Postgres and to in-memory PGlite during tests. |
| `tests/` | Vitest unit and PGlite store tests, opt-in `tests/live/` suites, and Playwright specs under `tests/e2e/`. |
| `scripts/` | `smoke-neon.mjs` for checking a linked Neon branch and `make-skills-invocable.sh` for local agent tooling. |
| `.github/workflows/` | GitHub Actions CI (`ci.yml`). |

## Interface

### Local setup

1. Use Node.js 26.x (pinned in `package.json` under `engines.node`) and install dependencies with `npm ci`.
2. Copy `.env.example` to `.env.local` and fill in the Neon and Anthropic variables (or run `neon env pull` once the Neon project is linked). Set `CRON_SECRET` locally if you want to exercise `/api/cron/purge-accounts`.
3. Provision Neon Auth and the private `attachments` bucket on a branch with `neon deploy` (declared in `neon.ts`).
4. Apply migrations with `npm run db:migrate`, then start the dev server with `npm run dev`.

### Scripts

| Command | Behavior |
| --- | --- |
| `npm run dev` | Starts Next.js development server on `http://localhost:3000`. |
| `npm run build` | Builds the production bundle. Runs without `.env.local`. |
| `npm run start` | Serves the compiled `.next/` production bundle. |
| `npm run lint` | Runs ESLint with `eslint-config-next` core web vitals and TypeScript rules. |
| `npm run typecheck` | Runs `next typegen` to generate `.next/types` and `next-env.d.ts`, then runs `tsc --noEmit`. |
| `npm test` | Runs Vitest across unit tests and PGlite database tests. `tests/live/` skips unless `LIVE=1`. |
| `npm run e2e` | Runs Playwright tests in `tests/e2e/`. `*.live.spec.ts` and `live.spec.ts` skip unless `LIVE=1`. |
| `npm run db:generate` | Generates a Drizzle SQL migration from `src/db/schema.ts`. |
| `npm run db:migrate` | Applies `drizzle/` migrations using `DATABASE_URL_UNPOOLED` (or `DATABASE_URL`). |
| `npm run db:studio` | Opens Drizzle Studio against the configured database. |

### Optional live checks

These commands talk to real external services and never run in unauthenticated CI:

```bash
# Verify Postgres, Neon Auth, and the attachments bucket on the linked branch
node --env-file=.env.local scripts/smoke-neon.mjs

# Run live Vitest concurrency, admin-lock, and Claude suites
set -a && . ./.env.local && set +a && LIVE=1 npx vitest run tests/live

# Run live Playwright specs against an isolated e2e-* Neon branch (never production)
neon env pull --branch e2e-YYYYMMDD --file .env.e2e
set -a && . ./.env.local && . ./.env.e2e && set +a
NEON_BRANCH=e2e-YYYYMMDD LIVE=1 npx playwright test --project=desktop --project=phone
```

## Invariants

- Every server action and route handler validates the signed-in session and fleet membership on the server. `src/proxy.ts` handles navigation redirects only.
- Database, Neon Auth, Neon Object Storage, and Anthropic clients initialize lazily on first call so `next build` and unit tests run without deployment credentials.
- `next-env.d.ts` and `.next/` are gitignored, while App Router pages use generated `PageProps` and `RouteContext` types. `npm run typecheck` runs `next typegen` before `tsc --noEmit` so clean checkouts pass.
- Database tests in `tests/db/` boot a fresh in-memory PGlite instance and execute the exact SQL migrations in `drizzle/`.
- Destructive live E2E specs (`account.live.spec.ts` and `password.live.spec.ts`) abort unless `NEON_BRANCH` begins with `e2e-`.

## Side effects

- **GitHub Actions CI (`.github/workflows/ci.yml`).** Runs on pushes to `main` and on all pull requests with `permissions: { contents: read }`. Non-`main` runs cancel superseded runs in progress; `main` runs never cancel. Two parallel jobs execute on `ubuntu-latest`:
  - `check` (`Lint, Typecheck & Test`): runs `npm ci`, `npm run lint`, `npm run typecheck`, and `npm test`.
  - `build-e2e` (`Build & Landing E2E`): runs `npm ci`, caches `.next/cache`, runs `npm run build`, caches Playwright's Chromium binary, starts `npx next start -p 3123` with non-secret placeholder `NEON_AUTH_BASE_URL` and `NEON_AUTH_COOKIE_SECRET` values, and runs `tests/e2e/landing.spec.ts` across `desktop` and `phone` viewports. Failed runs upload `test-results/` for 7 days.
- **Deployment (Vercel).** The repository links to the Vercel project `torque-line` via Vercel Git integration. Production environment variables come from `.env.example` (items marked `[vercel]`) plus `CRON_SECRET`.
- **Scheduled purge (`vercel.json`).** Vercel Cron triggers `GET /api/cron/purge-accounts` daily at `09:00 UTC` with `Authorization: Bearer $CRON_SECRET` to permanently delete accounts past their 30-day closure window and remove their attachment objects.

## Verification

Run the same checks CI runs before opening a pull request:

```bash
npm run lint
npm run typecheck
npm test
npm run build
```

To verify the unauthenticated landing E2E tests locally with Chromium:

```bash
PW_CHANNEL=chromium npx playwright test tests/e2e/landing.spec.ts --project=desktop --project=phone
```
