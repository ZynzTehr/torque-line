// Ported from ZynzTehr/fleet-pulse@88e9f01 src/js/utils/utils.js (formatting helpers).

const DAY_MS = 1000 * 60 * 60 * 24;
const DATE_ONLY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** 123456 -> "123,456"; null -> em dash. */
export function formatMileage(n: number | string | null | undefined): string {
  if (n == null) return "—";
  return Number(n).toLocaleString("en-US");
}

/** US currency, e.g. $1,234.56 or -$10.00. */
export function formatCurrency(n: number | string | null | undefined): string {
  if (n == null || Number.isNaN(Number(n))) return "$0.00";
  const num = Number(n);
  const formatted = Math.abs(num).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const sign = num < 0 && formatted !== "0.00" ? "-" : "";
  return `${sign}$${formatted}`;
}

/** "Sep 29, 2026"; empty -> em dash. Formats in UTC so date-only strings never shift across timezones. */
export function formatDate(isoStr: string | null | undefined): string {
  if (!isoStr) return "—";
  const dateOnly = DATE_ONLY_RE.exec(isoStr);
  const date = dateOnly
    ? new Date(Date.UTC(Number(dateOnly[1]), Number(dateOnly[2]) - 1, Number(dateOnly[3])))
    : new Date(isoStr);
  if (Number.isNaN(date.getTime())) return "—";
  return date.toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  });
}

/** Whole days since an ISO date; Infinity when unknown. */
export function daysSince(isoStr: string | null | undefined, now: Date = new Date()): number {
  if (!isoStr) return Infinity;
  return Math.floor((now.getTime() - new Date(isoStr).getTime()) / DAY_MS);
}

export function getStalenessClass(lastUpdated: string | null | undefined, now?: Date): string {
  const days = daysSince(lastUpdated, now);
  if (days <= 7) return "staleness-fresh";
  if (days <= 14) return "staleness-stale";
  return "staleness-old";
}

export function getStalenessLabel(lastUpdated: string | null | undefined, now?: Date): string {
  const days = daysSince(lastUpdated, now);
  if (!Number.isFinite(days)) return "Never updated";
  if (days <= 0) return "Updated today";
  if (days === 1) return "Updated yesterday";
  if (days <= 7) return `Updated ${days}d ago`;
  return `${days}d since update`;
}
