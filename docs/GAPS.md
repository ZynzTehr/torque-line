# Gaps found in the port and for production

An audit on 2026-12-01 compared every user-facing option in FleetPulse (`ZynzTehr/fleet-pulse@88e9f01`) against Torqueline (`main@222c8ef`). Steps 0–14 of [PARITY-PLAN.md](PARITY-PLAN.md) closed the parity modules, form bugs, navigation, unit gaps, delete/clear flows, backup import & sample fleet, guided tour, AI interval replacement, and screen polish.

See [PARITY-AUDIT.md](PARITY-AUDIT.md) for the Step 14 re-check summary (including items explicitly decided as not carried over — such as password-protected export, anonymous `?demo=1` / `?seed=1`, and non-empty smart-merge — plus the handful of minor optional differences left open).

This file tracks the remaining **production-readiness** items from the 2026-10-27 review (plus unshipped SaaS work). Delete or move a row to Shipped when it lands.

Impact is for a fleet owner using the app day to day. Effort is a rough estimate.

## Shipped in production-readiness hardening

- **Platform admin and roles**: `platform_admins` (`super` / `support`), `requireAdmin()`, `/admin` UI, and transactional role/closure checks on admin mutations.
- **Fleet activation / deactivation**: `fleets.status` (`active` / `inactive`) enforced across `requireFleet()`, `requireAdmin()`, server actions, AI calls, and attachments.
- **Security headers and CSP**: global `headers()` in `next.config.ts` (`Content-Security-Policy`, `X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy` with `no-referrer` on `/auth/reset-password`, `Permissions-Policy`).
- **Rate limiting and abuse protection**: Postgres sliding-window limiter on auth POST endpoints, VIN decode, AI burst, and `/api/export`; optional Cloudflare Turnstile on sign-up; atomic platform-wide daily AI cap (`ai_global_usage`).
- **Verified-email AI gate**: optional `REQUIRE_VERIFIED_EMAIL_FOR_AI=true` guard on AI actions (production sign-up enforcement still tracked below).
- **Error boundaries and observability**: `src/instrumentation.ts` `onRequestError`, structured JSON error logging, `/api/health`, and branded `error.tsx`, `global-error.tsx`, `not-found.tsx`, `(app)/error.tsx`, `(app)/not-found.tsx`, and `diagnostics/[id]/not-found.tsx`.
- **Show-password toggle**: `AuthForm.tsx` now uses `PasswordInput` across sign-in and sign-up.

## High impact (4)

| Capability | Now | Effort | What to do |
|---|---|---|---|
| Email verification on sign-up | Built, off in production (AI gate shipped) | under 1 hour | The 6-digit code flow (`/auth/verify-email`, resend, auto sign-in) and `REQUIRE_VERIFIED_EMAIL_FOR_AI` gate are shipped. To turn sign-up verification on in production: give the owner's account a real, verified email first, then set `require_email_verification` on the production Neon Auth branch and enable `REQUIRE_VERIFIED_EMAIL_FOR_AI=true`. Leave `send_verification_email_on_sign_up` / `on_sign_in` off, since the app sends the code. |
| Database backups and restore plan (Neon) | Partial | half a day | Before taking paying customers, move to a paid Neon plan with at least 7 days of history. Write a one-page runbook in `docs/`: restore to a branch at timestamp T, verify, then promote or copy rows. Rehearse it once on a branch. Add a nightly `pg_dump` to object storage. |
| Privacy policy and terms of service | Missing | half a day | Add `/privacy` and `/terms` pages, adapted from a SaaS template and reviewed by a lawyer before charging. Include a subprocessor list (Neon, Vercel, Anthropic, and later Stripe), data retention, deletion and export rights, and an AI disclaimer. |
| Sign-in/sign-up page visual identity and hierarchy | Partial | half a day | Make `/auth` a split layout. The left or top panel reuses `LogoMark`, the wordmark, the grid background, and `GearsStage` at low opacity, with 2–3 product bullets ("PM due by miles or days", "Read odometers from a photo", "AI diagnostics"). |

## Medium impact (9)

| Capability | Now | Effort | What to do |
|---|---|---|---|
| External error sink / log drain | Optional (core logging shipped) | under 1 hour | `onRequestError` and structured JSON logs are live; connect a Vercel log drain or `@sentry/nextjs` with alerting when onboarding paying fleets. |
| Per-fleet AI quota visibility | Partial (enforcement shipped) | under 2 hours | Fleet-timezone daily window, `unavailable` refunds, pre-upload quota checks, and the global daily cap are shipped. Still to do: show `"N of 100 AI requests used today"` in Settings and in the quota error message. |
| Change email, edit name | Missing | half a day | Change password shipped. Add Settings sections for Profile (name, fleet name, timezone) and Email (`changeEmail` with verification of the new address). Add a "Sign out of all devices" action. |
| Vercel preview deployments | Missing | under 1 hour | Pick one option on purpose: turn off Preview deployments / keep Deployment Protection on, or install the Neon–Vercel integration so each preview gets its own Neon branch. |
| Landing page SEO and share metadata | Partial | under 1 hour | Set `metadataBase` to the production domain, a keyworded homepage title, `openGraph` and `twitter` with a 1200×630 `opengraph-image.tsx`, `robots.ts` that disallows the app routes, and `sitemap.ts`. |
| Google sign-in button | Missing | under 1 hour | Add a "Continue with Google" button above the email form on both auth pages, calling `signIn.social({ provider: "google", callbackURL: "/dashboard" })`, with a pending state and error query handling. |
| Auth loading and error states | Partial | under 1 hour | Add an inline spinner and `aria-busy` to the form, and map remaining auth error codes to plain sentences with recovery actions. |
| Accessibility basics on auth forms | Partial | under 1 hour | Set `aria-invalid` and `aria-describedby` on the affected input, verify `PasswordInput` helper text ("At least 8 characters") on sign-up, mark Name "(optional)", use 16 px input text on mobile, 44–48 px min-height for buttons/inputs, and move focus to the first invalid field. |
| Paused-account page tells the user how to get back in (contact or pay) | Partial | under 1 hour | Add a `mailto:` support address now, and later an "Update payment" link once Stripe exists. |

## Low impact (2)

| Capability | Now | Effort | What to do |
|---|---|---|---|
| Diagnostics (new in Torqueline): remaining polish | Partial | half a day | Refine/resolve error handling, modal error placement, archived-unit handling, and allowlisted `?error=` codes shipped. Remaining: add a "Log this repair" button that opens `LogServiceSheet` for the session's unit with the resolution as notes, and optionally add a Diagnose action on the unit page. |
| Minor optional parity polish (see [PARITY-AUDIT.md](PARITY-AUDIT.md)) | Low priority | half a day | Optional enhancements left open after Step 14: explicit HEIC magic-byte detection, confirmation modal on "Set up schedule", JS-wrapped export toast/dialog, 760px wide fuel modal variant, and PDF support for insurance certificates. |
