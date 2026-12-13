import { Suspense } from "react";
import type { Metadata } from "next";
import { connection } from "next/server";
import { GearStyleSwitcher } from "@/components/shell/GearStyleSwitcher";
import { TourReplayButton } from "@/components/shell/GuidedTour";
import { SignOutButton } from "@/components/shell/SignOutButton";
import { ThemeSwitcher } from "@/components/shell/ThemeSwitcher";
import { AccountClosure } from "@/components/settings/AccountClosure";
import { ChangePassword } from "@/components/settings/ChangePassword";
import { ClearFleetData } from "@/components/settings/ClearFleetData";
import { ImportBackupControl } from "@/components/settings/ImportBackupControl";
import { SampleFleetButton } from "@/components/settings/SampleFleetButton";
import Link from "next/link";
import { getDb } from "@/db";
import { getSessionUser } from "@/lib/auth/server";
import { BRAND } from "@/lib/brand";
import { platformRoleOf } from "@/server/adminStore";
import { requireFleet } from "@/server/fleet";
import { isFleetEmpty } from "@/server/importStore";

export const metadata: Metadata = { title: "Settings" };

export default function Page() {
  return (
    <>
      <header className="page-header"><h2>Settings</h2></header>
      <div className="page-body">
        <section className="card max-w-md" aria-labelledby="account-heading">
          <h3 id="account-heading" className="mb-2">Account</h3>
          <Suspense fallback={<p className="text-secondary mb-4 text-sm">Loading…</p>}>
            <SignedInAs />
          </Suspense>
          <div className="mb-3"><ChangePassword /></div>
          <SignOutButton className="btn btn-secondary" />
        </section>
        <section className="card mt-4 max-w-md" aria-labelledby="data-heading">
          <h3 id="data-heading" className="mb-2">Your data</h3>
          <p className="text-secondary mb-3 text-sm">One zip file: spreadsheets of your units, service, fuel, readings, schedules, permits, insurance, and diagnoses, plus every photo.</p>
          {/* No `download` attribute: the route's Content-Disposition saves the zip, and a redirect to sign in or the paused page still navigates. */}
          <div className="flex flex-wrap gap-2">
            <a className="btn btn-secondary" href="/api/export">Download my data</a>
          </div>
          <div className="mt-4 border-t border-line pt-4">
            <h4 className="mb-1 text-sm font-semibold">Import &amp; sample fleet</h4>
            <Suspense fallback={<p className="text-secondary text-xs">Checking fleet status…</p>}>
              <ImportAndSampleControls />
            </Suspense>
          </div>
        </section>
        <section className="card mt-4 max-w-md" aria-labelledby="appearance-heading">
          <h3 id="appearance-heading" className="mb-2">Appearance &amp; Theme</h3>
          <p className="text-secondary mb-2 text-sm">Choose dark, light, or match your device automatically.</p>
          <div className="mb-4 w-fit"><ThemeSwitcher /></div>
          <h4 className="mb-1 text-sm font-semibold">Gear style</h4>
          <p className="text-secondary mb-3 text-xs">The finish of the mechanical gears behind every page.</p>
          <GearStyleSwitcher />
        </section>
        <section className="card mt-4 max-w-md" aria-labelledby="guides-heading">
          <h3 id="guides-heading" className="mb-2">Guides &amp; Walkthroughs</h3>
          <p className="text-secondary mb-3 text-sm">Replay the 6-step overview of Torqueline or revisit the landing animation.</p>
          <div className="flex flex-wrap gap-2">
            <TourReplayButton />
            <Link className="btn btn-secondary" href="/">Play landing intro</Link>
          </div>
        </section>
        <Suspense fallback={null}>
          <AdminLink />
        </Suspense>
        <section className="card mt-4 max-w-md" aria-labelledby="clear-data-heading">
          <h3 id="clear-data-heading" className="mb-2">Clear all fleet data</h3>
          <p className="text-secondary mb-3 text-sm">Remove every unit, record, fuel stop, permit, policy, and photo while keeping your account.</p>
          <ClearFleetData />
        </section>
        <section className="card mt-4 max-w-md" aria-labelledby="closure-heading">
          <h3 id="closure-heading" className="mb-2">Close or delete account</h3>
          <p className="text-secondary mb-3 text-sm">Closing keeps your data until you come back. Deleting erases it after 30 days.</p>
          <Suspense fallback={null}>
            <Closure />
          </Suspense>
        </section>
        <p className="text-secondary mt-6 text-xs">
          {BRAND.name} v{BRAND.version}
        </p>
      </div>
    </>
  );
}

/** requireFleet also sends a closed or paused account to its own page, as every app page does. */
async function SignedInAs() {
  const { user } = await requireFleet();
  return <p className="text-secondary mb-4 text-sm">Signed in as <strong className="text-fg">{user.email}</strong></p>;
}

async function Closure() {
  const { user } = await requireFleet();
  return <AccountClosure email={user.email} />;
}

async function ImportAndSampleControls() {
  const { fleetId, sampleLoadedAt } = await requireFleet();
  const empty = await isFleetEmpty(getDb(), fleetId);
  return (
    <div className="flex flex-col gap-2">
      <p className="text-secondary text-xs">
        {empty
          ? "Bring in a FleetPulse JSON backup (encrypted or plain), or load the 15-unit sample fleet to explore."
          : sampleLoadedAt
            ? "The sample fleet is currently loaded. Use Clear sample data in the top banner before importing your own backup."
            : "Import and sample fleet work on an empty fleet. Use Clear all fleet data below first if you want to start fresh."}
      </p>
      <div className="flex flex-wrap gap-2">
        <ImportBackupControl fleetEmpty={empty} />
        <SampleFleetButton disabled={!empty} />
      </div>
    </div>
  );
}

/** Shown only to platform admins. */
async function AdminLink() {
  await connection();
  const user = await getSessionUser();
  const role = user ? await platformRoleOf(getDb(), user.id) : null;
  if (!role) return null;
  return (
    <section className="card mt-4 max-w-md" aria-labelledby="admin-heading">
      <h3 id="admin-heading" className="mb-2">Platform admin</h3>
      <p className="text-secondary mb-4 text-sm">See every account and turn access on or off{role === "super" ? ", and manage admins" : ""}.</p>
      <Link className="btn btn-primary" href="/admin">Open admin</Link>
    </section>
  );
}
