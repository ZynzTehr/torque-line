import { Suspense } from "react";
import { AppShell } from "@/components/shell/AppShell";
import { SampleDataBanner } from "@/components/shell/SampleDataBanner";
import { currentFleetAnyStatus } from "@/server/fleet";

export default function AppLayout({ children }: { children: React.ReactNode }) {
  return (
    <AppShell
      banner={
        <Suspense fallback={null}>
          <SampleBannerSlot />
        </Suspense>
      }
    >
      {children}
    </AppShell>
  );
}

async function SampleBannerSlot() {
  const fleet = await currentFleetAnyStatus();
  if (!fleet || fleet.account || fleet.status !== "active" || !fleet.sampleLoadedAt) return null;
  return <SampleDataBanner />;
}
