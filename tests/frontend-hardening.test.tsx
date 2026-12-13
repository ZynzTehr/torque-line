import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/app/(app)/actions", () => ({}));
vi.mock("@/app/(app)/ai-actions", () => ({}));

import AppError from "@/app/(app)/error";
import AppNotFound from "@/app/(app)/not-found";
import DiagnosisNotFound from "@/app/(app)/diagnostics/[id]/not-found";
import RootError from "@/app/error";
import GlobalError from "@/app/global-error";
import NotFound from "@/app/not-found";
import { InsuranceBoard } from "@/components/insurance/InsuranceBoard";
import { MaintenanceBoard } from "@/components/maintenance/MaintenanceBoard";
import { formatCurrency, formatDate, getStalenessLabel } from "@/domain/format";
import type { AttentionItem, BoardEquipment, BoardSchedule } from "@/domain/workboard";
import { BRAND } from "@/lib/brand";

const ROOT = resolve(process.cwd());

describe("domain/format hardening", () => {
  it("formats date-only ISO strings in UTC so US timezones never shift dates back a day", () => {
    const spy = vi.spyOn(Date.prototype, "toLocaleDateString");
    try {
      expect(formatDate("2026-09-29")).toBe("Sep 29, 2026");
      expect(formatDate("2026-01-01")).toBe("Jan 1, 2026");
      expect(formatDate("2026-09-29T00:00:00.000Z")).toBe("Sep 29, 2026");
      expect(formatDate(null)).toBe("—");
      expect(formatDate("")).toBe("—");
      expect(formatDate("not-a-date")).toBe("—");

      expect(spy).toHaveBeenCalled();
      for (const call of spy.mock.calls) {
        const opts = call[1] as Intl.DateTimeFormatOptions | undefined;
        expect(opts?.timeZone).toBe("UTC");
      }
    } finally {
      spy.mockRestore();
    }
  });

  it("formats negative currency amounts as -$10.00 instead of $-10.00", () => {
    expect(formatCurrency(-10)).toBe("-$10.00");
    expect(formatCurrency(-1234.5)).toBe("-$1,234.50");
    expect(formatCurrency(-0)).toBe("$0.00");
    expect(formatCurrency(-0.001)).toBe("$0.00");
    expect(formatCurrency(1234.56)).toBe("$1,234.56");
    expect(formatCurrency(null)).toBe("$0.00");
  });

  it("treats future or clock-skew timestamps as Updated today", () => {
    const now = new Date("2026-10-01T12:00:00.000Z");
    expect(getStalenessLabel("2026-10-02T12:00:00.000Z", now)).toBe("Updated today");
    expect(getStalenessLabel("2026-10-01T12:05:00.000Z", now)).toBe("Updated today");
    expect(getStalenessLabel("2026-10-01T08:00:00.000Z", now)).toBe("Updated today");
    expect(getStalenessLabel("2026-09-30T12:00:00.000Z", now)).toBe("Updated yesterday");
    expect(getStalenessLabel(null, now)).toBe("Never updated");
  });
});

describe("brand and CSS tokens", () => {
  it("exposes BRAND.version as a literal without importing package.json", () => {
    expect(BRAND.name).toBe("Torqueline");
    expect(BRAND.version).toMatch(/^\d+\.\d+\.\d+/);
    const source = readFileSync(resolve(ROOT, "src/lib/brand.ts"), "utf8");
    expect(source).not.toContain("package.json");
  });

  it("defines --color-surface-muted in globals.css @theme inline", () => {
    const css = readFileSync(resolve(ROOT, "src/app/globals.css"), "utf8");
    expect(css).toContain("--color-surface-muted: var(--bg-surface-hover);");
  });
});

describe("MaintenanceBoard tabs", () => {
  const unit: BoardEquipment = {
    id: "unit-1",
    unitNumber: "101",
    type: "tractor",
    year: "2022",
    make: "Freightliner",
    model: "Cascadia",
    currentMileage: 450000,
    currentHours: null,
    readingUpdatedAt: "2026-09-29T12:00:00.000Z",
  };

  const schedule: BoardSchedule = {
    id: "sched-1",
    equipmentId: "unit-1",
    name: "PM-A Oil & Filter",
    category: "PM-A",
    mileageInterval: 25000,
    timeIntervalDays: 90,
    lastServiceDate: "2026-06-01",
    lastServiceMileage: 420000,
    enabled: true,
  };

  const item: AttentionItem = {
    equipment: unit,
    schedule,
    status: "overdue",
    reason: "5,000 mi overdue",
  };

  it("renders styled .permit-status-tabs and never emits undefined .permit-tabs classes", () => {
    const html = renderToStaticMarkup(
      createElement(MaintenanceBoard, {
        units: [unit],
        schedules: [schedule],
        allItems: [item],
        noSchedule: [],
        counts: { overdue: 1, dueSoon: 0, unknown: 0, ok: 0, disabled: 0 },
      }),
    );

    expect(html).toContain('class="permit-status-tabs"');
    expect(html).toContain("btn btn-secondary btn-sm active");
    expect(html).toContain("Overdue (1)");
    expect(html).not.toContain("permit-tabs");
    expect(html).not.toContain("permit-tab-count");
    expect(html).not.toMatch(/class="[^"]*\bpermit-tab\b/);
  });
});

describe("InsuranceBoard removed-unit guard", () => {
  it("hides Edit and Renew for archived-unit policies while keeping them for fleet-wide and active-unit policies", () => {
    const html = renderToStaticMarkup(
      createElement(InsuranceBoard, {
        units: [{ id: "u-active", unitNumber: "101", type: "tractor", label: "2022 Freightliner" }],
        policies: [
          {
            id: "p-fleet",
            equipmentId: null,
            coverageType: "auto_liability",
            carrier: "Great West",
            policyNumber: "GW-1",
            broker: null,
            coverageLimit: 1000000,
            deductible: 1000,
            annualPremium: 12000,
            effectiveDate: "2026-01-01",
            expirationDate: "2027-01-01",
            notes: null,
            renewedFromId: null,
            documentId: null,
          },
          {
            id: "p-active",
            equipmentId: "u-active",
            coverageType: "physical_damage",
            carrier: "Progressive",
            policyNumber: "PR-2",
            broker: null,
            coverageLimit: 120000,
            deductible: 2500,
            annualPremium: 4000,
            effectiveDate: "2026-01-01",
            expirationDate: "2027-01-01",
            notes: null,
            renewedFromId: null,
            documentId: null,
          },
          {
            id: "p-removed",
            equipmentId: "u-archived",
            coverageType: "physical_damage",
            carrier: "Progressive",
            policyNumber: "PR-3",
            broker: null,
            coverageLimit: 90000,
            deductible: 2500,
            annualPremium: 3000,
            effectiveDate: "2026-01-01",
            expirationDate: "2027-01-01",
            notes: null,
            renewedFromId: null,
            documentId: null,
          },
        ],
      }),
    );

    expect(html).toContain("Fleet Master");
    expect(html).toContain("Removed unit");
    expect((html.match(/>Renew</g) ?? []).length).toBe(2);
    expect((html.match(/>Edit</g) ?? []).length).toBe(2);
    expect((html.match(/>Delete</g) ?? []).length).toBe(3);
  });
});

describe("App Router error and not-found boundaries", () => {
  const err = Object.assign(new Error("boom"), { digest: "dig-123" });
  const noop = () => {};

  it("renders AppError recovery UI cleanly", () => {
    const html = renderToStaticMarkup(createElement(AppError, { error: err, reset: noop }));
    expect(html).toContain("Something went wrong");
    expect(html).toContain("Try again");
    expect(html).toContain('href="/dashboard"');
    expect(html).toContain("Back to dashboard");
    expect(html).toContain("dig-123");
  });

  it("renders NotFound, RootError, GlobalError, AppNotFound, and DiagnosisNotFound cleanly", () => {
    const notFoundHtml = renderToStaticMarkup(createElement(NotFound));
    expect(notFoundHtml).toContain("Page not found");
    expect(notFoundHtml).toContain('href="/dashboard"');
    expect(notFoundHtml).toContain('href="/"');

    const rootErrorHtml = renderToStaticMarkup(createElement(RootError, { error: err, reset: noop }));
    expect(rootErrorHtml).toContain("Something went wrong");
    expect(rootErrorHtml).toContain("Try again");
    expect(rootErrorHtml).toContain('href="/"');

    const globalErrorHtml = renderToStaticMarkup(createElement(GlobalError, { error: err, reset: noop }));
    expect(globalErrorHtml).toContain("<html");
    expect(globalErrorHtml).toContain("<body");
    expect(globalErrorHtml).toContain("Try again");
    expect(globalErrorHtml).toContain('href="/"');

    const appNotFoundHtml = renderToStaticMarkup(createElement(AppNotFound));
    expect(appNotFoundHtml).toContain("Page not found");
    expect(appNotFoundHtml).toContain('href="/dashboard"');

    const dxNotFoundHtml = renderToStaticMarkup(createElement(DiagnosisNotFound));
    expect(dxNotFoundHtml).toContain("Diagnosis not found");
    expect(dxNotFoundHtml).toContain('href="/diagnostics"');
  });
});
