import { describe, expect, it } from "vitest";
import {
  canEquipmentHoldInsurance,
  checkFleetInsuranceCompliance,
  filterInsurance,
  getEligibleInsuranceTypes,
  getInsuranceStatus,
  INSURANCE_DEFINITIONS,
  normalizeInsuranceDocument,
  summarizeFleetInsurance,
  validateInsurance,
} from "@/domain/insurance";
import { parseDateOnly } from "@/domain/permits";

describe("Commercial Trucking Insurance Domain Service", () => {
  const sampleEquipment = [
    { id: "u-1", unitNumber: "101", type: "tractor" as const },
    { id: "u-2", unitNumber: "104", type: "tractor" as const },
    { id: "u-3", unitNumber: "T-201", type: "trailer" as const },
    { id: "u-4", unitNumber: "R-301", type: "reefer" as const },
  ];

  const refDate = new Date("2026-10-01T12:00:00Z");

  describe("Definitions and Equipment Eligibility", () => {
    it("defines all 10 commercial trucking coverages with mandatory compliance flags", () => {
      expect(Object.keys(INSURANCE_DEFINITIONS)).toHaveLength(10);
      expect(INSURANCE_DEFINITIONS.auto_liability.mandatory).toBe(true);
      expect(INSURANCE_DEFINITIONS.cargo.mandatory).toBe(true);
      expect(INSURANCE_DEFINITIONS.physical_damage.mandatory).toBe(false);
      expect(INSURANCE_DEFINITIONS.general_liability.category).toBe("Liability");
      expect(INSURANCE_DEFINITIONS.reefer_breakdown.category).toBe("Cargo");
    });

    it("allows fleet-wide assignment for master policies", () => {
      expect(canEquipmentHoldInsurance("auto_liability", null)).toBe(true);
      expect(canEquipmentHoldInsurance("cargo", null)).toBe(true);
      expect(canEquipmentHoldInsurance("general_liability", null)).toBe(true);
      expect(canEquipmentHoldInsurance("trailer_interchange", null)).toBe(true);
    });

    it("strictly enforces vehicle equipment compatibility rules", () => {
      const tractor = sampleEquipment[0];
      const trailer = sampleEquipment[2];
      const reefer = sampleEquipment[3];

      expect(canEquipmentHoldInsurance("bobtail_ntl", tractor)).toBe(true);
      expect(canEquipmentHoldInsurance("bobtail_ntl", trailer)).toBe(false);
      expect(canEquipmentHoldInsurance("bobtail_ntl", reefer)).toBe(false);

      expect(canEquipmentHoldInsurance("reefer_breakdown", reefer)).toBe(true);
      expect(canEquipmentHoldInsurance("reefer_breakdown", trailer)).toBe(false);

      expect(canEquipmentHoldInsurance("physical_damage", tractor)).toBe(true);
      expect(canEquipmentHoldInsurance("physical_damage", trailer)).toBe(true);
      expect(canEquipmentHoldInsurance("physical_damage", reefer)).toBe(true);
    });

    it("returns eligible insurance types for each equipment category", () => {
      const tractorTypes = getEligibleInsuranceTypes("tractor").map((d) => d.key);
      expect(tractorTypes).toContain("physical_damage");
      expect(tractorTypes).toContain("bobtail_ntl");
      expect(tractorTypes).not.toContain("reefer_breakdown");

      const reeferTypes = getEligibleInsuranceTypes("reefer").map((d) => d.key);
      expect(reeferTypes).toContain("reefer_breakdown");
      expect(reeferTypes).toContain("physical_damage");
      expect(reeferTypes).not.toContain("bobtail_ntl");

      const fleetTypes = getEligibleInsuranceTypes(null).map((d) => d.key);
      expect(fleetTypes).toContain("auto_liability");
      expect(fleetTypes).toContain("cargo");
      expect(fleetTypes).toContain("general_liability");
    });
  });

  describe("Date Parsing and Expiration Status", () => {
    it("parses valid ISO date strings into UTC Date objects", () => {
      const d = parseDateOnly("2026-10-15");
      expect(d).not.toBeNull();
      expect(d!.getUTCFullYear()).toBe(2026);
      expect(d!.getUTCMonth()).toBe(9);
      expect(d!.getUTCDate()).toBe(15);

      expect(parseDateOnly("invalid")).toBeNull();
      expect(parseDateOnly(null)).toBeNull();
      expect(parseDateOnly("2026-02-31")).toBeNull();
    });

    it("calculates active, expiring soon, expired, and renewed statuses with exact day countdowns", () => {
      expect(getInsuranceStatus({ expirationDate: "2026-11-15" }, refDate)).toMatchObject({ status: "active", daysRemaining: 45 });
      expect(getInsuranceStatus({ expirationDate: "2026-10-15" }, refDate)).toMatchObject({ status: "due_soon", daysRemaining: 14 });
      expect(getInsuranceStatus({ expirationDate: "2026-09-26" }, refDate)).toMatchObject({ status: "expired", daysRemaining: -5 });
      expect(getInsuranceStatus({}, refDate).status).toBe("expired");
      expect(getInsuranceStatus({ expirationDate: "2026-09-01" }, refDate, true)).toMatchObject({ status: "renewed", label: "Renewed" });
    });
  });

  describe("Policy Validation and Boundary Parsing", () => {
    it("validates and sanitizes a complete fleet master policy", () => {
      const parsed = validateInsurance({
        equipmentId: "",
        coverageType: "auto_liability",
        policyNumber: "GWC-889102-AL",
        carrier: "Great West Casualty Company",
        broker: "Reliance Partners",
        effectiveDate: "2026-01-01",
        expirationDate: "2027-01-01",
        coverageLimit: 1000000,
        deductible: 2500,
        annualPremium: 14500.5,
        notes: "Primary liability with MCS-90 endorsement.",
      }, sampleEquipment);
      expect(parsed.equipmentId).toBeNull();
      expect(parsed.coverageType).toBe("auto_liability");
      expect(parsed.policyNumber).toBe("GWC-889102-AL");
      expect(parsed.carrier).toBe("Great West Casualty Company");
      expect(parsed.coverageLimit).toBe(1000000);
      expect(parsed.annualPremium).toBe(14500.5);
    });

    it("validates and assigns a unit-specific physical damage policy", () => {
      const parsed = validateInsurance({
        equipmentId: "u-1",
        coverageType: "physical_damage",
        policyNumber: "PGR-110293",
        carrier: "Progressive Commercial",
        effectiveDate: "2026-06-01",
        expirationDate: "2027-06-01",
        coverageLimit: 85000,
        deductible: 1000,
        annualPremium: 4200,
      }, sampleEquipment);
      expect(parsed.equipmentId).toBe("u-1");
      expect(parsed.coverageType).toBe("physical_damage");
    });

    it("rejects missing or invalid required fields", () => {
      expect(() => validateInsurance({ coverageType: "", policyNumber: "", carrier: "", expirationDate: "" }, sampleEquipment)).toThrow("Invalid insurance coverage type");
      expect(() => validateInsurance({ coverageType: "auto_liability", policyNumber: "", carrier: "", expirationDate: "" }, sampleEquipment)).toThrow("Policy number is required");
      expect(() => validateInsurance({ coverageType: "auto_liability", policyNumber: "P-123", carrier: "", expirationDate: "" }, sampleEquipment)).toThrow("Insurance carrier / underwriter is required");
      expect(() => validateInsurance({ coverageType: "auto_liability", policyNumber: "P-123", carrier: "Sentry", expirationDate: "" }, sampleEquipment)).toThrow("Policy expiration date is required");
    });

    it("rejects incompatible equipment assignments", () => {
      expect(() => validateInsurance({
        equipmentId: "u-3",
        coverageType: "bobtail_ntl",
        policyNumber: "NTL-112",
        carrier: "Canal",
        expirationDate: "2027-01-01",
      }, sampleEquipment)).toThrow("Non-Trucking Liability (Bobtail) applies to power units (tractors) or fleet-wide.");

      expect(() => validateInsurance({
        equipmentId: "u-3",
        coverageType: "reefer_breakdown",
        policyNumber: "RF-991",
        carrier: "Great West",
        expirationDate: "2027-01-01",
      }, sampleEquipment)).toThrow("Reefer Breakdown coverage applies to refrigerated trailers (reefers) or fleet-wide.");
    });

    it("rejects expiration dates earlier than effective dates", () => {
      expect(() => validateInsurance({
        coverageType: "auto_liability",
        policyNumber: "P-123",
        carrier: "Progressive",
        effectiveDate: "2026-12-01",
        expirationDate: "2026-01-01",
      }, sampleEquipment)).toThrow("Expiration date cannot be earlier than effective date.");
    });
  });

  describe("Fleet Compliance Check and Summaries", () => {
    it("detects missing mandatory Auto Liability or Cargo policies", () => {
      const emptyMissing = checkFleetInsuranceCompliance([], sampleEquipment, refDate);
      expect(emptyMissing.map((m) => m.key)).toEqual(["auto_liability", "cargo"]);

      const cargoOnly = [{ id: "p1", coverageType: "cargo", expirationDate: "2027-01-01" }];
      expect(checkFleetInsuranceCompliance(cargoOnly, sampleEquipment, refDate).map((m) => m.key)).toEqual(["auto_liability"]);

      const fullyCompliant = [
        { id: "p1", coverageType: "auto_liability", expirationDate: "2027-01-01" },
        { id: "p2", coverageType: "cargo", expirationDate: "2027-01-01" },
      ];
      expect(checkFleetInsuranceCompliance(fullyCompliant, sampleEquipment, refDate)).toHaveLength(0);
      expect(checkFleetInsuranceCompliance([], [], refDate)).toHaveLength(0);
    });

    it("summarizes fleet policies and does not double-count a renewed policy's old premium", () => {
      const policies = [
        { id: "p1-old", coverageType: "auto_liability", expirationDate: "2026-09-01", annualPremium: 13000, coverageLimit: 1000000 },
        { id: "p1-new", coverageType: "auto_liability", expirationDate: "2027-01-01", annualPremium: 14000, coverageLimit: 1000000, renewedFromId: "p1-old" },
        { id: "p2", coverageType: "cargo", expirationDate: "2026-10-15", annualPremium: 3500, coverageLimit: 100000 },
        { id: "p3", coverageType: "physical_damage", expirationDate: "2026-09-01", annualPremium: 2000, coverageLimit: 50000 },
      ];

      const summary = summarizeFleetInsurance(policies, sampleEquipment, refDate);
      expect(summary.total).toBe(3);
      expect(summary.active).toBe(1);
      expect(summary.dueSoon).toBe(1);
      expect(summary.expired).toBe(1);
      expect(summary.totalPremium).toBe(19500); // p1-old ($13,000) excluded because p1-new renewed it
      expect(summary.totalCoverage).toBe(1150000);
      expect(summary.missingCount).toBe(0);
    });
  });

  describe("Filtering and Text Search", () => {
    const policies = [
      { id: "p1", equipmentId: null, coverageType: "auto_liability", policyNumber: "GWC-101", carrier: "Great West Casualty", expirationDate: "2027-01-01" },
      { id: "p2", equipmentId: null, coverageType: "cargo", policyNumber: "TRV-202", carrier: "Travelers", expirationDate: "2026-10-15" },
      { id: "p3", equipmentId: "u-1", coverageType: "physical_damage", policyNumber: "PGR-303", carrier: "Progressive", expirationDate: "2026-09-01" },
      { id: "p4", equipmentId: "u-4", coverageType: "reefer_breakdown", policyNumber: "GWC-404", carrier: "Great West Casualty", expirationDate: "2027-05-01" },
    ];

    it("filters by status, scope, and text search", () => {
      expect(filterInsurance(policies, { status: "active" }, sampleEquipment, refDate)).toHaveLength(2);
      expect(filterInsurance(policies, { status: "due_soon" }, sampleEquipment, refDate)[0].policyNumber).toBe("TRV-202");
      expect(filterInsurance(policies, { status: "expired" }, sampleEquipment, refDate)[0].policyNumber).toBe("PGR-303");
      expect(filterInsurance(policies, { equipmentId: "fleet" }, sampleEquipment, refDate)).toHaveLength(2);
      expect(filterInsurance(policies, { equipmentId: "u-1" }, sampleEquipment, refDate)[0].policyNumber).toBe("PGR-303");
      expect(filterInsurance(policies, { search: "great west" }, sampleEquipment, refDate)).toHaveLength(2);
      expect(filterInsurance(policies, { search: "101" }, sampleEquipment, refDate)).toHaveLength(2);
    });
  });

  describe("AI Document Extraction Normalization", () => {
    it("normalizes valid ACORD 25 extraction data and aliases", () => {
      const normalized = normalizeInsuranceDocument({
        is_insurance_document: true,
        policy_type: "auto_liability",
        policy_number: "COI-998124",
        carrier: "Great West Casualty Company",
        broker: "Reliance Partners",
        effective_date: "2026-01-01",
        expiration_date: "2027-01-01",
        coverage_limit: 1000000,
        deductible: 1000,
        premium: 12400,
        vin: "1FT8W3BT9NEC12094",
        unit_number: "101",
        notes: "Commercial auto liability certificate.",
        confidence: "high",
      });
      expect(normalized).toMatchObject({
        is_insurance_document: true,
        policy_type: "auto_liability",
        policy_number: "COI-998124",
        carrier: "Great West Casualty Company",
        coverage_limit: 1000000,
        unit_number: "101",
        confidence: "high",
      });

      const cgl = normalizeInsuranceDocument({ is_insurance_document: true, policy_type: "cgl" });
      expect(cgl.is_insurance_document && cgl.policy_type).toBe("general_liability");
      const cargo = normalizeInsuranceDocument({ is_insurance_document: true, policy_type: "commercial cargo" });
      expect(cargo.is_insurance_document && cargo.policy_type).toBe("cargo");
      const phys = normalizeInsuranceDocument({ is_insurance_document: true, policy_type: "collision / comp" });
      expect(phys.is_insurance_document && phys.policy_type).toBe("physical_damage");
      const reefer = normalizeInsuranceDocument({ is_insurance_document: true, policy_type: "reefer spoilage" });
      expect(reefer.is_insurance_document && reefer.policy_type).toBe("reefer_breakdown");
    });

    it("falls back to custom (never auto_liability) for unrecognised coverage types", () => {
      const unknown = normalizeInsuranceDocument({ is_insurance_document: true, policy_type: "cyber_mystery_rider" });
      expect(unknown.is_insurance_document && unknown.policy_type).toBe("custom");
      const blank = normalizeInsuranceDocument({ is_insurance_document: true, policy_type: "" });
      expect(blank.is_insurance_document && blank.policy_type).toBe("custom");
    });

    it("rejects non-insurance documents", () => {
      expect(normalizeInsuranceDocument(null).is_insurance_document).toBe(false);
      expect(normalizeInsuranceDocument({ is_insurance_document: false }).is_insurance_document).toBe(false);
    });
  });
});
