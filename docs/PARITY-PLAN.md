# Torqueline: what FleetPulse offers that Torqueline doesn't, and the steps to close it

## Context

Torqueline is the hosted rebuild of FleetPulse. The goal is that a Torqueline user can do everything a FleetPulse user could. The last gap list (docs/GAPS.md, 27 Oct) is stale, so this plan is based on a fresh audit run on 1 Dec 2026: every user-facing option in FleetPulse (`ZynzTehr/fleet-pulse@88e9f01`, unchanged since October) was inventoried from source, checked against Torqueline's code on `main`, and each verdict was re-checked by a second independent reviewer.

| Result | Count |
|---|---|
| FleetPulse options checked | 681 |
| Fully present in Torqueline | 198 |
| Partly there (something a user would notice is missing) | 180 |
| Missing | 275 |
| Doesn't apply to a hosted app | 28 |

Most of the 455 open rows collapse into a short list of features. 119 of the missing rows are just two modules.

## What is missing, by size

**Whole features that don't exist**

1. **Permits & credentials** (48 options). Page, 12 permit types, expiry statuses, "Missing Required" compliance view, add / edit / renew / delete, document photo with AI read, permits section on the unit page, permit spend on the dashboard. Torqueline has only the leftover CSS.
2. **Insurance** (71 options). Page, 10 coverage types, fleet-wide and unit-specific policies, expiry statuses, compliance check, annual premium total, certificate photo with AI read, insurance section on the unit page, insurance spend on the dashboard. Only leftover CSS exists.
3. **Import** (about 45 options). No way to load a backup of any kind.
4. **Demo / sample fleet** (about 30 options). No sample data, no "Try the demo".
5. **Guided tour** (about 14 options). No tour, no replay.
6. **Fleet-wide Maintenance page and Meter readings page.** Both were nav entries in FleetPulse. Torqueline shows only items needing attention on the dashboard, and readings are updated per unit.
7. **Success messages (toasts).** Nothing confirms a save or delete anywhere in the app.

**Things that exist but are thinner**

8. **Units:** no unit photo, no VIN decode, no starting odometer/hours when adding, no engine field for reefers, delete only archives, card and register show less (no photo, type label, freshness dot).
9. **Settings:** no "Clear all data", no password-protected export, theme picker only in the sidebar, no "Play landing intro", no version label.
10. **AI interval lookup:** applying suggestions adds to the default schedule and leaves duplicates (FleetPulse replaced the schedule after a confirmation); item descriptions, source and AI notes aren't shown; no select-all.
11. **About 200 small items** across fuel, service records, readings and the dashboard: unit pickers without make/model or a "Choose a truck" placeholder, price per gallon rounded to 2 decimals instead of 3, cost per mile to 2 decimals instead of 4, reading not pre-filled when logging a service, no "Update existing record" on the duplicate warning, no drag-and-drop for photos, no photo preview, uncoloured confidence levels, missing counts and labels.

**Bugs the audit turned up (not parity, but users hit them today)**

- Every multi-line text box is stuck at one line: no growth, no scrollbar, no resize handle. The old auto-grow CSS was ported without its script (`src/app/torqueline.css` ~2408). Confirmed in code.
- Photo buttons force the phone camera (`capture="environment"` in `PhotoButton.tsx` and `NewDiagnosisForm.tsx`), so a saved photo or a receipt someone texted can't be picked. Confirmed in code.
- A photo that can't be decoded (HEIC on desktop Chrome) or a dropped connection fails silently: the button goes back to idle with no message.
- On phones, a sheet taller than the screen probably can't be scrolled by touch: `.modal` is both the scroll container and the element being dragged to dismiss (`src/components/ui/Sheet.tsx`). Needs a check on a real phone.

## Decisions made (1 Dec 2026)

- **Demo:** "Load sample fleet" and "Clear sample data" inside the user's own account. No public no-sign-up demo.
- **Import:** one-time move-in. A FleetPulse backup (plain or password-protected) goes into an empty fleet, with a preview. No merge, no replace.
- **Deleting a unit:** offer both "Remove but keep history" (today's behaviour) and "Delete permanently with all records".
- **Phone navigation:** 4 tabs + "More". The desktop sidebar lists every section.

**Not carried over, on purpose** (28 rows): entering your own Gemini API key and everything hanging off it (test key, include key in export, delete key), browser-only storage and its warnings, first-visit redirect flags, the public `?demo=1` / `?seed=1` URLs, changing a unit's type after creation (Torqueline fixes the type), and Smart Merge / Replace All on import.

## Steps

Each step is one branch and one PR, merged in order. Sizes are working effort, not calendar dates.

There is **one database migration** in the whole plan (step 3). You apply it to production once, before step 4 deploys. Everything before it ships without a migration.

| # | Step | Size | Needs |
|---|---|---|---|
| 0 | Save the audit into the repo | 1 hour | — |
| 1 | Fix the form bugs, add toasts | 1 day | — |
| 2 | Navigation: all sections in the sidebar, 4 tabs + More on phones | half day | — |
| 3 | Migration 0006 and its plumbing | 1 day | — |
| 4 | Permits | 3 days | 3 |
| 5 | Insurance | 3 days | 3 |
| 6 | AI reads of permit and insurance documents | 1 day | 4, 5 |
| 7 | Maintenance page, Meter readings page, dashboard buttons | 1.5 days | 2 |
| 8 | Unit gaps: photo, VIN decode, starting reading, reefer engine | 2 days | 3 |
| 9 | Permanent unit delete, Clear all data | 1 day | 4, 5, 8 |
| 10 | Import (one-time move-in) and sample fleet | 2.5 days | 9 |
| 11 | Guided tour and Settings extras | 1 day | 10 |
| 12 | AI interval lookup parity | half day | — |
| 13 | Polish batches, one per screen | 3 days | — |
| 14 | Re-check parity, close out | half day | all |

About 21 days of work in total.

### 0. Save the audit into the repo
- Write the 681-row result to `docs/PARITY-AUDIT.md` (grouped by screen, open rows only) and copy this file to `docs/PARITY-PLAN.md`.
- Rewrite the parity rows of `docs/GAPS.md` from the audit; leave its production-readiness rows (rate limiting, monitoring, legal pages, backups) as they are.

### 1. Fix the form bugs, add toasts
No migration. These are broken for users today.
- **Text boxes:** make them grow with their content (`field-sizing: content` with a min and max height, or port `autoTextarea.js`) and delete the dead `.textarea-measure` CSS in `src/app/torqueline.css`.
- **Photo picker:** drop `capture="environment"` from `src/components/fleet/PhotoButton.tsx` and `src/components/diagnostics/NewDiagnosisForm.tsx` so phones offer camera or library. Add drag-and-drop on desktop, a thumbnail preview and a "Remove photo" control.
- **Silent failures:** `PhotoButton.tsx` has `try/finally` with no `catch`. Add one shared `useAction` hook that catches rejected requests and undecodable images and shows "That photo couldn't be read. Try a JPEG, or enter it manually."
- **Sheet scrolling on phones:** in `src/components/ui/Sheet.tsx`, make `.modal-body` the scroll container and start the dismiss drag from the header only. Check on a real phone.
- **Toasts:** a small provider in `src/components/shell/AppShell.tsx` using the ported `.toast` CSS; fire one after every save and delete ("Oil change logged for Unit 12", "Unit 12 updated to 234,567 mi").

### 2. Navigation
- Split `src/components/shell/sections.ts` into the full section list (sidebar) and four primary tabs (Dashboard, Equipment, Fuel, Records) plus "More".
- Sidebar groups as in FleetPulse: Overview, Fleet, Tools, Help & Guide. Entries for pages that don't exist yet are added by the step that builds them.
- Section swiping in `AppShell.tsx` stays among the four tabs.

### 3. Migration 0006 and its plumbing
One additive migration, `drizzle/0006_*.sql`, from `src/db/schema.ts`:
- `permits`: unit (required), type, number, jurisdiction, issue date, expiration date, permanent, fee, notes, `renewed_from_id`.
- `insurance_policies`: unit (optional; empty means a fleet-wide master policy), coverage type, carrier, policy number, broker, coverage limit, deductible, annual premium, effective date, expiration date, notes, `renewed_from_id`.
- `attachment_kind` gains `permit_document`, `insurance_document`, `unit_photo`.
- `fleets.sample_loaded_at`, `memberships.tour_seen_at`.

Permit and coverage types are lists in code (`src/domain/permits.ts`, `src/domain/insurance.ts`), not database enums, so adding a type later needs no migration.

Shipped in the same PR so nothing is half-wired:
- `src/server/attachmentsStore.ts` (`PARENT` map) and `attachReceiptAction` in `src/app/(app)/actions.ts` accept the new kinds.
- `src/server/exportStore.ts`: permits and policies in the zip, `EXPORT_FORMAT_VERSION` to 2, exhaustive photo naming.
- `src/server/accountPurge.ts`: both tables in the `createdBy` loop. No anonymized copy of permits or policies (policy numbers and carriers identify the owner).
- Constraint and tenant-isolation tests in `tests/db/`.

### 4. Permits
- `src/domain/permits.ts`: the 12 types with allowed unit types and mandatory flags, status rules (Permanent, Active, Due in N days within 30, Expired), the missing-mandatory check. Port `tests/permits.test.js` first.
- `src/server/permitsStore.ts` + actions: add, edit, renew (a new row linked to the old one), delete.
- `/permits` page: 5 summary stats, status tabs with counts, search, unit and type filters, cards, the "Missing Required" view with one-click "Add IFTA Decals & License".
- `PermitSheet` with the type list narrowed to the chosen unit, and a document photo.
- Unit page: "Permits & Operating Credentials" section with the missing-mandatory alert.
- Dashboard: "Permit spend", included in Total spend.

### 5. Insurance
Same shape as step 4 and can be built alongside it.
- `src/domain/insurance.ts`: the 10 coverage types with scope rules, status rules, compliance (Primary Auto Liability and Motor Truck Cargo must be in force). Port `tests/insurance.test.js` first.
- `/insurance` page: 6 summary stats including Total Annual Premium and Compliance Status, status tabs plus Compliance Check, search, scope and coverage filters, cards, renew / edit / delete, certificate viewer.
- `PolicySheet` with scope-aware coverage types.
- Unit page: unit-specific policies and the fleet master policies covering the unit.
- Dashboard: "Insurance spend", included in Total spend.

Two FleetPulse behaviours are fixed here, not copied: an unrecognised coverage type no longer falls back to Auto Liability (it would satisfy compliance by accident), and a renewed policy's old premium no longer counts twice in the annual total.

### 6. AI reads of permit and insurance documents
- Two readers in `src/ai/tasks.ts` shaped like `readServiceReceipt`, two actions in `src/app/(app)/ai-actions.ts` charged to the fleet's daily quota.
- Fills the form, shows confidence, matches the unit by exact VIN or unit number on the server.
- Fixture photos and a live test in `tests/live/ai.live.test.ts`.

### 7. Maintenance page, Meter readings page, dashboard buttons
- `/maintenance`: every schedule item for every unit from `buildWorkboard`, including on-track and paused ones, sorted overdue → due soon → needs history → on track → paused, with category and status badges and a Log button per row.
- `/readings`: unit picker (trailers left out), photo read or manual entry, reefer hint ("Thermo King: Menu > Hourmeters/Gauges; Carrier: Unit/Engine Hours").
- Dashboard header: "Update readings" and "Log service".

### 8. Unit gaps
- **Unit photo:** attach on add and edit; show on equipment cards, the dashboard register and the unit page, with a type icon as fallback.
- **VIN decode:** a Decode button calling a server action that proxies NHTSA vPIC (free, no key) and fills year, make, model and engine.
- **Starting odometer / engine hours** when adding a tractor or reefer; **engine field for reefers**.
- Unit page and cards: type label, freshness dot, service-record count, reading at last service, cost per mile to 4 decimals, a proper "Unit not found" page.

### 9. Permanent unit delete, Clear all data
- Remove dialog offers "Remove but keep history" (today) and "Delete permanently with all records". The permanent path also deletes attachment files and recomputes or deletes fuel stops, which the database cascade doesn't cover.
- Settings Danger Zone: "Clear all data" empties the fleet and keeps the account. Asks for the password; keeps the day's AI usage count.

### 10. Import and sample fleet
One engine serves both.
- `src/domain/legacyImport.ts`: a pure planner that turns a FleetPulse backup into rows, skipped rows with reasons, and counts. Runs in the browser for the preview and again on the server at commit.
- Password-protected backups are decrypted in the browser (port `crypto.js`); the password never leaves it. The saved Gemini key and settings are dropped.
- `src/server/importStore.ts`: one transaction, empty fleets only. Photos upload afterwards, one at a time.
- UI on the empty dashboard and in Settings: pick file → unlock if needed → preview counts per section → Import.
- **Sample fleet:** "Load sample fleet" feeds FleetPulse's 15-unit seed (with its permits and policies) through the same engine, shows the "Sample data" banner, and "Clear sample data" runs step 9's clear.

### 11. Guided tour and Settings extras
- 6-step tour rewritten for Torqueline, opens once on the first dashboard visit, replayable from the sidebar ("Quick Tour") and Settings.
- Settings: theme picker, "Play landing intro", version label. Sidebar brand links back to the landing page; landing button reads "Get started" or "Open my fleet" depending on sign-in.

### 12. AI interval lookup parity
- Offer "Replace current schedule" (with a confirmation naming the item count) or "Add alongside". Replace updates name-matched items in place so past service records keep their link.
- Show each item's description and source, the AI's notes, select-all, and a message when nothing comes back.

### 13. Polish batches
One PR per screen, worked straight from `docs/PARITY-AUDIT.md`:
- **Fuel:** unit pickers show make/model with a "Choose a truck" placeholder, price per gallon to 3 decimals, subtotal computed from a scan, form locked during a scan, receipt notes carried in, unit links, filter reset, field labels on phones.
- **Service records:** reading pre-filled when logging, "Update existing record" on the duplicate warning with the existing record's details, in-app photo viewer.
- **Readings and AI results:** coloured confidence levels, AI notes shown, clearer no-reading messages.
- **Dashboard and equipment:** category badges, counts, schedule set-up confirmation.

### 14. Re-check parity
- Re-run the audit over the rows that were missing or partial.
- Decide password-protected export last: Torqueline can't re-import its own export, so its only use is protecting a file at rest. Build it or record it as dropped.

## Defaults I picked that you may want to change

These shape migration 0006, so say so before step 3 if you disagree:
- **Documents are photos only**, as in FleetPulse. Insurance certificates usually arrive as PDFs; accepting PDFs is extra work in step 3 and 6.
- **Renewals keep a link to the record they replace**, so a renewed permit stops showing as Expired.
- **"Tour seen" is stored on the account**, not in the browser, so it doesn't reopen on every device.
- **Old schedule categories on import** (FleetPulse's seed uses Drivetrain, Safety, Inspection, Major PM) are mapped onto PM-A / PM-B / PM-C / Annual and shown in the preview.

## Verification

Per step:
- `npm run typecheck`, `npm run lint`, `npm test` (vitest; store tests run on pglite through `tests/helpers/testDb.ts`).
- New domain rules (permit status, mandatory credentials, insurance compliance, coverage scope) get unit tests ported from FleetPulse's `tests/permits.test.js` and `tests/insurance.test.js` into `tests/legacy/` style, written before the code.
- New stores get `tests/db/*.test.ts` covering tenant isolation (a second fleet can't read or change the rows).
- UI is checked in a browser at desktop and phone width (Playwright, `npm run e2e`), with a live spec per new section against the e2e Neon branch. Never against production.
- AI document reads are checked with fixture photos in `tests/fixtures/` through `tests/live/ai.live.test.ts` (`LIVE=1`).

At the end: re-run the audit over the rows that were missing or partial and confirm each is now present or listed under "not carried over".

## Where the detail lives

The full 681-row result (what each option is, where it was in FleetPulse, what Torqueline has, what's missing) is in the audit output from this session. Step 0 saves it into the repo so it survives.
