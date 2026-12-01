import { describe, expect, it } from "vitest";
import { planLegacyImport, stripPhotosAndSettingsForUpload } from "@/domain/legacyImport";
import { createSampleFleetBackup } from "@/domain/sampleFleet";

describe("planLegacyImport", () => {
  it("plans the 15-unit FleetPulse sample fleet with zero skipped rows and explicit legacy category mappings", () => {
    const now = new Date("2026-10-26T12:00:00Z");
    const sample = createSampleFleetBackup(now);
    const plan = planLegacyImport(sample, now);
    expect(plan.ok).toBe(true);
    if (!plan.ok) return;

    expect(plan.counts).toEqual({
      equipment: 15,
      schedules: 15,
      serviceRecords: 10,
      fuelStops: 16,
      permits: 18,
      insurancePolicies: 8,
      photos: 0,
    });
    expect(plan.skipped).toEqual([]);
    expect(plan.categoryMappings).toEqual(
      expect.arrayContaining([
        { from: "Drivetrain", to: "PM-C", count: 2 },
        { from: "Safety", to: "PM-B", count: 2 },
        { from: "Inspection", to: "Annual", count: 2 },
        { from: "Major PM", to: "PM-C", count: 1 },
      ]),
    );
  });

  it("drops settings (including Gemini keys), maps unrecognised insurance to custom, supports legacy flat fuel, and extracts photos", () => {
    const tinyPng = "data:image/png;base64,iVBORw0KGgo=";
    const raw = {
      version: 1,
      settings: [{ key: "app", geminiApiKey: "AIzaSecret123" }],
      equipment: [
        { id: 1, unitNumber: "101", type: "tractor", currentOdometer: 120000, photo: tinyPng },
        { id: 2, unitNumber: "101", type: "tractor" }, // duplicate
      ],
      maintenance: [
        { id: 1, equipmentId: 1, name: "Oil", category: "Drivetrain", mileageInterval: 15000 },
        { id: 2, equipmentId: 99, name: "Orphan", category: "PM-A", mileageInterval: 10000 },
      ],
      records: [
        { id: 1, equipmentId: 1, date: "2026-09-01", serviceType: "Oil", cost: 300, receiptImage: tinyPng },
      ],
      fuel: [
        { id: 1, equipmentId: 1, date: "2026-09-02", fuelType: "diesel", gallons: 100, pricePerGallon: 4, totalCost: 400, location: "Pilot", receiptImage: tinyPng },
      ],
      permits: [
        { id: 1, equipmentId: 1, permitType: "irp", permitNumber: "IRP-1", expirationDate: "2027-06-01", documentImage: tinyPng },
        { id: 2, equipmentId: 1, permitType: "carb_tru", permitNumber: "BAD", expirationDate: "2027-06-01" }, // reefer-only on tractor
      ],
      insurance: [
        { id: 1, equipmentId: null, policyType: "weird_custom_rider", carrier: "Acme", policyNumber: "P-1", expirationDate: "2027-06-01", documentImage: tinyPng },
      ],
    };

    const plan = planLegacyImport(raw);
    expect(plan.ok).toBe(true);
    if (!plan.ok) return;

    expect(plan.droppedSettings).toBe(true);
    expect(plan.counts).toEqual({
      equipment: 1,
      schedules: 1,
      serviceRecords: 1,
      fuelStops: 1,
      permits: 1,
      insurancePolicies: 1,
      photos: 5,
    });
    expect(plan.insurancePolicies[0].coverageType).toBe("custom");
    expect(plan.serviceRecords[0].scheduleRefIndex).toBe(0);
    expect(plan.skipped).toHaveLength(3);

    const stripped = stripPhotosAndSettingsForUpload(raw) as Record<string, unknown>;
    expect(stripped.settings).toBeUndefined();
    expect(JSON.stringify(stripped)).not.toContain("AIzaSecret123");
    expect(JSON.stringify(stripped)).not.toContain("iVBORw0KGgo=");
  });

  it("rejects non-v1 or malformed backup files", () => {
    expect(planLegacyImport(null).ok).toBe(false);
    expect(planLegacyImport({ version: 2 }).ok).toBe(false);
    expect(planLegacyImport({ version: 1, equipment: "nope" }).ok).toBe(false);
  });
});
