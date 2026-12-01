import { Suspense } from "react";
import type { Metadata } from "next";
import { connection } from "next/server";
import { GearStyleSwitcher } from "@/components/shell/GearStyleSwitcher";
import { SignOutButton } from "@/components/shell/SignOutButton";
import { AccountClosure } from "@/components/settings/AccountClosure";
import { ChangePassword } from "@/components/settings/ChangePassword";
import { ClearFleetData } from "@/components/settings/ClearFleetData";
import Link from "next/link";
import { getDb } from "@/db";
import { getSessionUser } from "@/lib/auth/server";
import { platformRoleOf } from "@/server/adminStore";
import { requireFleet } from "@/server/fleet";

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
          <p className="text-secondary mb-3 text-sm">One zip file: spreadsheets of your units, service, fuel, readings, schedules and diagnoses, plus every receipt photo.</p>
          {/* No `download` attribute: the route's Content-Disposition saves the zip, and a redirect to sign in or the paused page still navigates. */}
          <a className="btn btn-secondary" href="/api/export">Download my data</a>
        </section>
        <section className="card mt-4 max-w-md" aria-labelledby="appearance-heading">
          <h3 id="appearance-heading" className="mb-2">Gear style</h3>
          <p className="text-secondary mb-3 text-sm">The finish of the gears behind every page. Light and dark themes are in the sidebar.</p>
          <GearStyleSwitcher />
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
