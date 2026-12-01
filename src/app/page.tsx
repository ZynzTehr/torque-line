import { Suspense } from "react";
import { connection } from "next/server";
import { getSessionUser } from "@/lib/auth/server";
import { Landing, LandingCta } from "@/components/landing/Landing";

async function SessionLandingCta() {
  await connection();
  const user = await getSessionUser();
  if (user) {
    return <LandingCta primaryHref="/dashboard" primaryLabel="Open my fleet" />;
  }
  return (
    <LandingCta
      primaryHref="/auth/sign-up"
      primaryLabel="Get started"
      secondaryHref="/auth/sign-in"
      secondaryLabel="Sign in"
    />
  );
}

export default function Home() {
  return (
    <Landing
      cta={
        <Suspense
          fallback={
            <LandingCta
              primaryHref="/auth/sign-up"
              primaryLabel="Get started"
              secondaryHref="/auth/sign-in"
              secondaryLabel="Sign in"
            />
          }
        >
          <SessionLandingCta />
        </Suspense>
      }
    />
  );
}
