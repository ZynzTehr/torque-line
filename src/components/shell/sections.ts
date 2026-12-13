import type { IconName } from "@/components/icons";

export interface NavSection {
  href: string;
  label: string;
  icon: IconName;
}

export type NavGroupId = "overview" | "fleet" | "tools" | "help";

export interface NavGroup {
  id: NavGroupId;
  label: string;
  items: NavSection[];
}

/**
 * Full desktop and drawer navigation, grouped like FleetPulse.
 * Entries for modules not yet built (Permits, Insurance, Maintenance, Meter readings, Quick Tour)
 * are added by the step that builds each page.
 */
export const NAV_GROUPS: NavGroup[] = [
  {
    id: "overview",
    label: "Overview",
    items: [
      { href: "/dashboard", label: "Dashboard", icon: "dashboard" },
    ],
  },
  {
    id: "fleet",
    label: "Fleet",
    items: [
      { href: "/equipment", label: "Equipment", icon: "truck" },
      { href: "/maintenance", label: "Maintenance", icon: "clock" },
      { href: "/permits", label: "Permits", icon: "permit" },
      { href: "/insurance", label: "Insurance", icon: "shield" },
      { href: "/fuel", label: "Fuel", icon: "fuel" },
      { href: "/records", label: "Records", icon: "fileText" },
    ],
  },
  {
    id: "tools",
    label: "Tools",
    items: [
      { href: "/readings", label: "Meter readings", icon: "camera" },
      { href: "/diagnostics", label: "Diagnostics", icon: "wrench" },
      { href: "/settings", label: "Settings", icon: "settings" },
    ],
  },
  {
    id: "help",
    label: "Help & Guide",
    items: [
      { href: "/", label: "Landing Intro", icon: "play" },
    ],
  },
];

/** Flat list of every sidebar section. */
export const ALL_SECTIONS: NavSection[] = NAV_GROUPS.flatMap((g) => g.items);

/** Primary phone tabs in swipe order. The fifth tab opens "More" (the full sidebar drawer). */
export const PRIMARY_TABS: NavSection[] = [
  { href: "/dashboard", label: "Dashboard", icon: "dashboard" },
  { href: "/equipment", label: "Equipment", icon: "truck" },
  { href: "/fuel", label: "Fuel", icon: "fuel" },
  { href: "/records", label: "Records", icon: "fileText" },
];

/** Exact match for "/" (landing); exact or nested path match for app sections. */
export function isSectionActive(pathname: string, href: string): boolean {
  if (!pathname) return false;
  if (href === "/") return pathname === "/";
  return pathname === href || pathname.startsWith(`${href}/`);
}

/** Index within the four primary phone tabs (used for swipe navigation), or -1 for other routes. */
export function sectionIndex(pathname: string): number {
  return PRIMARY_TABS.findIndex((s) => isSectionActive(pathname, s.href));
}

/** Direction of the most recent section change, read by the page transition. */
export const navDirection = { current: 0 };

export interface SwipeSample { dx: number; dy: number; ms: number }

/**
 * A deliberate horizontal flick: far enough, mostly horizontal, and quick.
 * Returns -1 for a swipe left (next section), 1 for right (previous), 0 otherwise.
 */
export function classifySwipe({ dx, dy, ms }: SwipeSample, minDistance = 70): -1 | 0 | 1 {
  if (Math.abs(dx) < minDistance) return 0;
  if (Math.abs(dy) > Math.abs(dx) * 0.5) return 0;
  if (ms > 700) return 0;
  return dx < 0 ? -1 : 1;
}
