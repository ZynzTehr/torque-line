# Gaps found in the port and for production

An audit on 2026-12-01 compared every user-facing option in FleetPulse (`ZynzTehr/fleet-pulse@88e9f01`) against Torqueline (`main@222c8ef`). Steps 0–14 of [PARITY-PLAN.md](PARITY-PLAN.md) closed the parity modules, form bugs, navigation, unit gaps, delete/clear flows, backup import & sample fleet, guided tour, AI interval replacement, and screen polish.

See [PARITY-AUDIT.md](PARITY-AUDIT.md) for the Step 14 re-check summary (including items explicitly decided as not carried over — such as password-protected export, anonymous `?demo=1` / `?seed=1`, and non-empty smart-merge — plus the handful of minor optional differences left open).

This file now tracks the remaining **production-readiness** items from the 2026-10-27 review (plus any unshipped SaaS work). Delete a row when it ships.

Impact is for a fleet owner using the app day to day. Effort is a rough estimate.

## High impact (8)

| Capability | Now | Effort | What to do |
|---|---|---|---|
| Platform admin: see every user and fleet | Built, PR #10 waiting on migration | a day or more | Set the owner's neon_auth.user.role to 'admin' out of band, once. Add `role` to SessionUser and a `requireAdmin()` guard that runs on the server for every admin page and action, not only in proxy.ts. Build /admin to list fleets joined to neon_auth.user. |
| Deactivate or suspend a fleet (manual on/off switch) | Built, PR #10 waiting on migration | half a day | Add `fleets.status` ('active' / 'suspended' / 'past_due' / 'canceled'), defaulting to active, with suspended_at and a reason. Check it in requireFleet() and fleetForRequest() so every page, server action, AI call and the attachments route sees the same status. |
| Email verification on sign-up | Built, off in production | under 1 hour | The 6-digit code flow (/auth/verify-email, resend, auto sign-in) runs when Neon Auth requires verification; tested on the e2e branch. To turn it on in production: give the owner's account a real, verified email first, then set require_email_verification on the production branch. Leave send_verification_email_on_sign_up/on_sign_in off, since the app sends the code. Optionally create the fleet and grant AI quota only for verified users. |
| Rate limiting and abuse protection on sign-up and AI | Missing | half a day | Check first: the /api/auth proxy in @neondatabase/auth doesn't forward the visitor's IP, so Neon Auth's per-IP limits likely count the server's IP and could lock everyone out at once. Add Cloudflare Turnstile to sign-up. Add a per-user and per-IP sliding-window limiter for AI actions and auth POSTs, using a small Postgres table or Upstash. Add a global daily AI spend ceiling, checked in consumeAiRequest, that disables AI for everyone. Also cover GET /api/export (one at a time per fleet, a few a day). |
| Error monitoring, logging and error pages | Missing | half a day | Add @sentry/nextjs, or Vercel Observability plus a log drain, through instrumentation.ts `onRequestError`. Send the full error with fleetId and userId as tags, never request bodies or photos. Add branded error.tsx, global-error.tsx and root not-found.tsx. |
| Database backups and restore plan (Neon) | Partial | half a day | Before taking paying customers, move to a paid Neon plan with at least 7 days of history. Write a one-page runbook in docs/: restore to a branch at timestamp T, verify, then promote or copy rows. Rehearse it once on a branch. Add a nightly pg_dump to object storage. |
| Privacy policy and terms of service | Missing | half a day | Add /privacy and /terms pages, adapted from a SaaS template and reviewed by a lawyer before charging. Include a subprocessor list (Neon, Vercel, Anthropic, and later Stripe), data retention, deletion and export rights, and an AI disclaimer. |
| Sign-in/sign-up page visual identity and hierarchy | Partial | half a day | Make /auth a split layout. The left or top panel reuses LogoMark, the wordmark, the grid background and GearsStage at low opacity, with 2-3 product bullets ('PM due by miles or days', 'Read odometers from a photo', 'AI diagnostics'). |

## Medium impact (10)

| Capability | Now | Effort | What to do |
|---|---|---|---|
| Per-fleet AI quota | Partial | half a day | Compute the day in the fleet timezone. Refund the unit when the failure code is 'unavailable'. Move the spend() check ahead of photo storage and session creation. Show 'N of 100 AI requests used today' in Settings and in the quota error. |
| Change email, edit name | Missing | half a day | Change password shipped. Add Settings sections for Profile (name, fleet name, timezone) and Email (changeEmail with verification of the new address). Add a 'Sign out of all devices' action. |
| Security headers and Content-Security-Policy | Missing | under 1 hour | Add headers() for every path: `Content-Security-Policy` with frame-ancestors 'none', script-src 'self' plus the theme-script hash, img-src 'self' blob: data:, and connect-src 'self'. Also X-Content-Type-Options: nosniff, Referrer-Policy, Permissions-Policy. |
| Vercel preview deployments | Missing | under 1 hour | Pick one option on purpose: turn off Preview deployments / keep Deployment Protection on, or install the Neon-Vercel integration so each preview gets its own Neon branch. |
| Landing page SEO and share metadata | Partial | under 1 hour | Set metadataBase to the production domain, a keyworded homepage title, openGraph and twitter with a 1200x630 opengraph-image.tsx, robots.ts that disallows the app routes, and sitemap.ts. |
| Show-password toggle | Missing on sign-in/up check | under 1 hour | Verify PasswordInput helper text ('At least 8 characters' linked with aria-describedby) on sign-up. |
| Google sign-in button | Missing | under 1 hour | Add a 'Continue with Google' button above the email form on both pages, calling signIn.social({ provider: 'google', callbackURL: '/dashboard' }), with a pending state and error query handling. |
| Auth loading and error states | Partial | under 1 hour | Add an inline spinner and aria-busy to the form, and map known auth error codes to plain sentences with actions. |
| Accessibility basics on auth forms | Partial | under 1 hour | Set aria-invalid and aria-describedby on the affected input, mark Name '(optional)', use 16 px input text on mobile, 44-48 px min-height for button/inputs, and move focus to the first invalid field. |
| Paused-account page tells the user how to get back in (contact or pay) | Partial | under 1 hour | Add a mailto support address now, and later an 'Update payment' link once Stripe exists. |

## Low impact (2)

| Capability | Now | Effort | What to do |
|---|---|---|---|
| Diagnostics (new in Torqueline): obvious gaps | Partial | half a day | Wrap refine and resolve in try/finally with an error message. Add a 'Log this repair' button that opens LogServiceSheet for the session's unit with the resolution as notes. Optionally add a Diagnose action on the unit page. |
| Minor optional parity polish (see [PARITY-AUDIT.md](PARITY-AUDIT.md)) | Low priority | half a day | Optional enhancements left open after Step 14: explicit HEIC magic-byte detection, confirmation modal on "Set up schedule", JS-wrapped export toast/dialog, 760px wide fuel modal variant, and PDF support for insurance certificates. |
