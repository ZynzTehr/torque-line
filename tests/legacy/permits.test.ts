import { describe, expect, it } from "vitest";
import {
  canEquipmentHoldPermit,
  filterPermits,
  getEligiblePermitTypes,
  getEquipmentMissingPermits,
  getPermitStatus,
  normalizePermitDocument,
  PERMIT_DEFINITIONS,
  summarizeFleetPermits,
  validatePermit,
} from "@/domain/permits";

const tractor = { id: "u-tractor", type: "tractor" as const, unitNumber: "101" };
const trailer = { id: "u-trailer", type: "trailer" as const, unitNumber: "T-201" };
const reefer = { id: "u-reefer", type: "reefer" as const, unitNumber: "R-301" };
const fleet = [tractor, trailer, reefer];

describe("permit equipment eligibility", () => {
  it("defines all 12 permit types", () => {
    expect(Object.keys(PERMIT_DEFINITIONS)).toHaveLength(12);
  });

  it("allows IFTA, IRP, and HVUT 2290 strictly on tractors", () => {
    for (const key of ["irp", "ifta", "hvut_2290", "ny_hut", "kyu", "nm_wdt", "or_weight_mile", "carb_ctc"]) {
      expect(canEquipmentHoldPermit(key, tractor)).toBe(true);
      expect(canEquipmentHoldPermit(key, trailer)).toBe(false);
      expect(canEquipmentHoldPermit(key, reefer)).toBe(false);
    }
  });

  it("allows trailer registration on trailers and reefers, not tractors", () => {
    expect(canEquipmentHoldPermit("trailer_registration", trailer)).toBe(true);
    expect(canEquipmentHoldPermit("trailer_registration", reefer)).toBe(true);
    expect(canEquipmentHoldPermit("trailer_registration", tractor)).toBe(false);
  });

  it("allows CARB TRU exclusively on reefers", () => {
    expect(canEquipmentHoldPermit("carb_tru", reefer)).toBe(true);
    expect(canEquipmentHoldPermit("carb_tru", trailer)).toBe(false);
    expect(canEquipmentHoldPermit("carb_tru", tractor)).toBe(false);
  });

  it("returns valid eligible permit types for each equipment type", () => {
    const tractorTypes = getEligiblePermitTypes("tractor").map((d) => d.key);
    expect(tractorTypes).toContain("irp");
    expect(tractorTypes).toContain("ifta");
    expect(tractorTypes).toContain("hvut_2290");
    expect(tractorTypes).not.toContain("trailer_registration");
    expect(tractorTypes).not.toContain("carb_tru");

    const trailerTypes = getEligiblePermitTypes("trailer").map((d) => d.key);
    expect(trailerTypes).toContain("trailer_registration");
    expect(trailerTypes).not.toContain("ifta");
    expect(trailerTypes).not.toContain("irp");

    const reeferTypes = getEligiblePermitTypes("reefer").map((d) => d.key);
    expect(reeferTypes).toContain("trailer_registration");
    expect(reeferTypes).toContain("carb_tru");
    expect(reeferTypes).not.toContain("ifta");
  });
});

describe("permit validation boundary", () => {
  const validIfta = {
    equipmentId: "u-tractor",
    permitType: "ifta",
    permitNumber: "IFTA-2026-98124",
    jurisdiction: "IN",
    issueDate: "2026-01-01",
    expirationDate: "2026-12-31",
    fee: 25.0,
  };

  it("accepts valid tractor permit payload", () => {
    const validated = validatePermit(validIfta, fleet);
    expect(validated).toMatchObject({
      equipmentId: "u-tractor",
      permitType: "ifta",
      permitNumber: "IFTA-2026-98124",
      jurisdiction: "IN",
      expirationDate: "2026-12-31",
      permanent: false,
      fee: 25,
    });
  });

  it("rejects assigning IFTA, IRP, or CARB TRU to incompatible unit types", () => {
    expect(() => validatePermit({ ...validIfta, equipmentId: "u-trailer" }, fleet)).toThrow(
      /Trailers have no propulsion engine and are legally exempt from IFTA/i,
    );
    expect(() => validatePermit({ ...validIfta, permitType: "irp", equipmentId: "u-trailer" }, fleet)).toThrow(
      /IRP apportioned registration applies to tractors only/i,
    );
    expect(() => validatePermit({ ...validIfta, permitType: "carb_tru", equipmentId: "u-tractor" }, fleet)).toThrow(
      /CARB TRU regulations apply exclusively to refrigerated trailers/i,
    );
  });

  it("accepts permanent trailer plates without expiration date", () => {
    const validated = validatePermit({
      equipmentId: "u-trailer",
      permitType: "trailer_registration",
      permitNumber: "ME-PERM-88412",
      jurisdiction: "ME",
      permanent: true,
    }, fleet);
    expect(validated.permanent).toBe(true);
    expect(validated.expirationDate).toBeNull();
  });

  it("rejects missing or invalid dates and negative fees", () => {
    expect(() => validatePermit({ ...validIfta, expirationDate: "" }, fleet)).toThrow(/Expiration date is required/i);
    expect(() => validatePermit({ ...validIfta, expirationDate: "2026-02-30" }, fleet)).toThrow(/valid YYYY-MM-DD date/i);
    expect(() => validatePermit({ ...validIfta, issueDate: "2026-12-31", expirationDate: "2026-01-01" }, fleet)).toThrow(
      /cannot be earlier than issue date/i,
    );
    expect(() => validatePermit({ ...validIfta, fee: -50 }, fleet)).toThrow(/non-negative number/i);
  });
});

describe("expiration status, renewals, and alerts", () => {
  const ref = "2026-10-01";

  it("calculates expired, due soon, active, permanent, and renewed accurately", () => {
    expect(getPermitStatus({ expirationDate: "2026-09-30" }, ref)).toMatchObject({ status: "expired", daysRemaining: -1 });
    expect(getPermitStatus({ expirationDate: "2026-10-15" }, ref)).toMatchObject({ status: "due_soon", daysRemaining: 14, label: "Due in 14 days" });
    expect(getPermitStatus({ expirationDate: "2026-10-31" }, ref)).toMatchObject({ status: "due_soon", daysRemaining: 30 });
    expect(getPermitStatus({ expirationDate: "2026-11-01" }, ref)).toMatchObject({ status: "active", daysRemaining: 31 });
    expect(getPermitStatus({ permanent: true }, ref)).toMatchObject({ status: "active", isPermanent: true, label: "Permanent" });
    expect(getPermitStatus({ expirationDate: "2026-09-01" }, ref, true)).toMatchObject({ status: "renewed", label: "Renewed" });
  });

  it("identifies missing mandatory permits for units", () => {
    const missingKeys = getEquipmentMissingPermits(tractor, [], ref).map((d) => d.key);
    expect(missingKeys).toEqual(expect.arrayContaining(["irp", "ifta", "hvut_2290"]));

    const permits = [{ id: "p1", equipmentId: "u-tractor", permitType: "irp", expirationDate: "2026-12-31" }];
    const stillMissing = getEquipmentMissingPermits(tractor, permits, ref).map((d) => d.key);
    expect(stillMissing).not.toContain("irp");
    expect(stillMissing).toContain("ifta");
    expect(stillMissing).toContain("hvut_2290");

    const withExpiredIfta = [
      ...permits,
      { id: "p2", equipmentId: "u-tractor", permitType: "ifta", expirationDate: "2026-09-01" },
    ];
    expect(getEquipmentMissingPermits(tractor, withExpiredIfta, ref).map((d) => d.key)).toContain("ifta");
  });

  it("summarizes fleet permit health and excludes superseded renewed permits from Expired", () => {
    const permits = [
      { id: "p1", equipmentId: "u-tractor", permitType: "irp", expirationDate: "2026-12-31" },
      { id: "p2", equipmentId: "u-tractor", permitType: "ifta", expirationDate: "2026-10-20" },
      { id: "p3-old", equipmentId: "u-trailer", permitType: "trailer_registration", expirationDate: "2026-09-15" },
      { id: "p3-new", equipmentId: "u-trailer", permitType: "trailer_registration", expirationDate: "2027-09-15", renewedFromId: "p3-old" },
    ];
    const summary = summarizeFleetPermits(fleet, permits, ref);
    expect(summary.total).toBe(3);
    expect(summary.active).toBe(2);
    expect(summary.dueSoon).toBe(1);
    expect(summary.expired).toBe(0);
    expect(summary.missingCount).toBe(2); // tractor (missing 2290) and reefer (missing trailer_registration); trailer is covered
  });
});

describe("filter and search permits", () => {
  const permits = [
    { id: "p1", equipmentId: "u-tractor", permitType: "irp", permitNumber: "IRP-992", jurisdiction: "IN", expirationDate: "2026-12-31" },
    { id: "p2", equipmentId: "u-trailer", permitType: "trailer_registration", permitNumber: "TR-100", jurisdiction: "ME", permanent: true },
    { id: "p3", equipmentId: "u-tractor", permitType: "ifta", permitNumber: "IFTA-001", jurisdiction: "IN", expirationDate: "2026-09-01" },
  ];

  it("filters by status", () => {
    const expired = filterPermits(permits, { status: "expired" }, fleet, "2026-10-01");
    expect(expired).toHaveLength(1);
    expect(expired[0].permitNumber).toBe("IFTA-001");

    const active = filterPermits(permits, { status: "active" }, fleet, "2026-10-01");
    expect(active).toHaveLength(2);
  });

  it("filters by equipment and search text", () => {
    expect(filterPermits(permits, { equipmentId: "u-trailer" }, fleet)).toHaveLength(1);
    expect(filterPermits(permits, { search: "maine" }, fleet)).toHaveLength(0);
    expect(filterPermits(permits, { search: "ME" }, fleet)).toHaveLength(1);
    expect(filterPermits(permits, { search: "101" }, fleet)).toHaveLength(2);
  });
});

describe("AI permit extraction sanitization", () => {
  it("rejects non-permit document scans", () => {
    expect(normalizePermitDocument(null).is_permit_document).toBe(false);
    expect(normalizePermitDocument({ is_permit_document: false }).is_permit_document).toBe(false);
  });

  it("sanitizes AI output and preserves valid fields", () => {
    const extracted = normalizePermitDocument({
      is_permit_document: true,
      permit_type: "ifta",
      permit_number: "IFTA-2026-4412",
      jurisdiction: "Indiana",
      issue_date: "2026-01-01",
      expiration_date: "2026-12-31",
      cost: 25.0,
      vin: "1FUJGLDR8LL123456",
      unit_number: "101",
      confidence: "high",
    });
    expect(extracted).toMatchObject({
      is_permit_document: true,
      permit_type: "ifta",
      permit_number: "IFTA-2026-4412",
      jurisdiction: "Indiana",
      issue_date: "2026-01-01",
      expiration_date: "2026-12-31",
      cost: 25,
      confidence: "high",
    });
  });
});
