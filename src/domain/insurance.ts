import { parseDateOnly } from "./permits";
import type { EquipmentType } from "./types";

export type CoverageTypeKey =
  | "auto_liability"
  | "cargo"
  | "physical_damage"
  | "general_liability"
  | "trailer_interchange"
  | "reefer_breakdown"
  | "bobtail_ntl"
  | "workers_comp_occ"
  | "umbrella_excess"
  | "custom";

export type InsuranceScope = "fleet" | EquipmentType;

export interface InsuranceDefinition {
  key: CoverageTypeKey;
  label: string;
  category: string;
  mandatory: boolean;
  defaultLimit: number | null;
  allowedScope: readonly InsuranceScope[];
  description: string;
}

export const INSURANCE_DEFINITIONS: Record<CoverageTypeKey, InsuranceDefinition> = {
  auto_liability: {
    key: "auto_liability",
    label: "Primary Auto Liability (BIPD)",
    category: "Liability",
    mandatory: true,
    defaultLimit: 1_000_000,
    allowedScope: ["fleet", "tractor"],
    description: "FMCSA mandatory public liability coverage for bodily injury and property damage ($1M CSL standard, Form BMC-91X / MCS-90).",
  },
  cargo: {
    key: "cargo",
    label: "Motor Truck Cargo",
    category: "Cargo",
    mandatory: true,
    defaultLimit: 100_000,
    allowedScope: ["fleet", "tractor"],
    description: "Protects hauled freight against loss, damage, collision, water damage, or theft ($100k standard broker requirement).",
  },
  physical_damage: {
    key: "physical_damage",
    label: "Physical Damage (Comp & Collision)",
    category: "Equipment",
    mandatory: false,
    defaultLimit: null,
    allowedScope: ["tractor", "trailer", "reefer", "fleet"],
    description: "Collision and comprehensive coverage for company-owned trucks and trailers (rollover, collision, fire, theft, hail, vandalism).",
  },
  general_liability: {
    key: "general_liability",
    label: "Commercial General Liability (CGL)",
    category: "Liability",
    mandatory: false,
    defaultLimit: 1_000_000,
    allowedScope: ["fleet"],
    description: "Third-party liability for non-driving operations: dock incidents, premises hazards, loading disputes, and erroneous delivery.",
  },
  trailer_interchange: {
    key: "trailer_interchange",
    label: "Trailer Interchange Liability",
    category: "Equipment",
    mandatory: false,
    defaultLimit: 30_000,
    allowedScope: ["fleet", "tractor"],
    description: "Physical damage coverage for non-owned trailers operated under written interchange agreements (e.g., UIIA).",
  },
  reefer_breakdown: {
    key: "reefer_breakdown",
    label: "Reefer Breakdown & Spoilage",
    category: "Cargo",
    mandatory: false,
    defaultLimit: 50_000,
    allowedScope: ["fleet", "reefer"],
    description: "Protects against cargo temperature spoilage caused by mechanical or electrical failure of the refrigeration unit.",
  },
  bobtail_ntl: {
    key: "bobtail_ntl",
    label: "Non-Trucking Liability (NTL / Bobtail)",
    category: "Liability",
    mandatory: false,
    defaultLimit: 1_000_000,
    allowedScope: ["fleet", "tractor"],
    description: "Liability protection when operating a power unit off-dispatch or without a trailer for non-revenue personal conveyance.",
  },
  workers_comp_occ: {
    key: "workers_comp_occ",
    label: "Workers' Comp / Occupational Accident",
    category: "Personnel",
    mandatory: false,
    defaultLimit: 1_000_000,
    allowedScope: ["fleet"],
    description: "Medical expenses, disability income, and accidental injury coverage for drivers and operating personnel.",
  },
  umbrella_excess: {
    key: "umbrella_excess",
    label: "Excess / Umbrella Liability",
    category: "Liability",
    mandatory: false,
    defaultLimit: 1_000_000,
    allowedScope: ["fleet"],
    description: "Secondary liability layer providing extended coverage above primary auto liability or general liability limits.",
  },
  custom: {
    key: "custom",
    label: "Other Specialized Coverage / Rider",
    category: "Other",
    mandatory: false,
    defaultLimit: null,
    allowedScope: ["fleet", "tractor", "trailer", "reefer"],
    description: "Custom state endorsement, hazmat coverage, or inland marine rider.",
  },
};

export const COVERAGE_TYPE_KEYS = Object.keys(INSURANCE_DEFINITIONS) as CoverageTypeKey[];

export function isCoverageType(value: string): value is CoverageTypeKey {
  return Object.prototype.hasOwnProperty.call(INSURANCE_DEFINITIONS, value);
}

export interface InsuranceEquipmentRef {
  id: string;
  type: EquipmentType;
  unitNumber: string;
}

export interface PolicyRecordLike {
  id?: string;
  equipmentId?: string | null;
  coverageType?: string;
  policyType?: string;
  policyNumber?: string | null;
  carrier?: string | null;
  broker?: string | null;
  coverageLimit?: number | null;
  deductible?: number | null;
  annualPremium?: number | null;
  premium?: number | null;
  effectiveDate?: string | null;
  expirationDate?: string | null;
  notes?: string | null;
  renewedFromId?: string | null;
}

export type InsuranceStatusKind = "active" | "due_soon" | "expired" | "renewed";

export interface InsuranceStatus {
  status: InsuranceStatusKind;
  label: string;
  daysRemaining: number;
}

const typeOf = (p: Pick<PolicyRecordLike, "coverageType" | "policyType">) => p.coverageType ?? p.policyType ?? "";
const premiumOf = (p: Pick<PolicyRecordLike, "annualPremium" | "premium">) => p.annualPremium ?? p.premium ?? null;

export function canEquipmentHoldInsurance(coverageType: string, equipment: { type?: EquipmentType } | null | undefined): boolean {
  if (!isCoverageType(coverageType)) return false;
  const def = INSURANCE_DEFINITIONS[coverageType];
  if (!equipment) return def.allowedScope.includes("fleet");
  return Boolean(equipment.type && def.allowedScope.includes(equipment.type));
}

export function getEligibleInsuranceTypes(equipmentType: EquipmentType | null | undefined = null): InsuranceDefinition[] {
  const scope: InsuranceScope = equipmentType ?? "fleet";
  return Object.values(INSURANCE_DEFINITIONS).filter((def) => def.allowedScope.includes(scope));
}

function toUtcMidnight(date: Date | string | null | undefined): Date | null {
  if (!date) return null;
  if (typeof date === "string") {
    const parsed = parseDateOnly(date);
    if (parsed) return parsed;
    const d = new Date(date);
    return Number.isNaN(d.getTime()) ? null : new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
  }
  return new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()));
}

export function supersededPolicyIds(policies: readonly Pick<PolicyRecordLike, "renewedFromId">[]): Set<string> {
  const out = new Set<string>();
  for (const p of policies) {
    if (p.renewedFromId) out.add(p.renewedFromId);
  }
  return out;
}

export function getInsuranceStatus(
  policy: Pick<PolicyRecordLike, "expirationDate"> | null | undefined,
  referenceDate: Date | string = new Date(),
  superseded = false,
): InsuranceStatus {
  if (!policy || typeof policy !== "object") {
    return { status: "expired", label: "Invalid", daysRemaining: -Infinity };
  }
  if (superseded) {
    return { status: "renewed", label: "Renewed", daysRemaining: Infinity };
  }
  if (!policy.expirationDate) {
    return { status: "expired", label: "No Expiration Date", daysRemaining: -Infinity };
  }

  const exp = parseDateOnly(policy.expirationDate);
  if (!exp) {
    return { status: "expired", label: "Invalid Date", daysRemaining: -Infinity };
  }

  const refUTC = toUtcMidnight(referenceDate) ?? new Date();
  const diffDays = Math.round((exp.getTime() - refUTC.getTime()) / 86_400_000);

  if (diffDays < 0) {
    return { status: "expired", label: "Expired", daysRemaining: diffDays };
  }
  if (diffDays <= 30) {
    const label = diffDays === 0 ? "Expires today" : diffDays === 1 ? "Expires in 1 day" : `Expires in ${diffDays} days`;
    return { status: "due_soon", label, daysRemaining: diffDays };
  }
  return { status: "active", label: "Active", daysRemaining: diffDays };
}

export function checkFleetInsuranceCompliance(
  insuranceList: readonly PolicyRecordLike[] = [],
  equipmentList: readonly InsuranceEquipmentRef[] | null = null,
  referenceDate: Date | string = new Date(),
): InsuranceDefinition[] {
  if (Array.isArray(equipmentList) && equipmentList.length === 0) return [];
  const superseded = supersededPolicyIds(insuranceList);
  const current = insuranceList.filter((p) => !(p.id && superseded.has(p.id)));
  const mandatoryKeys: CoverageTypeKey[] = ["auto_liability", "cargo"];
  const missing: InsuranceDefinition[] = [];

  for (const key of mandatoryKeys) {
    const hasInForce = current.some((p) => {
      if (typeOf(p) !== key) return false;
      const st = getInsuranceStatus(p, referenceDate).status;
      return st === "active" || st === "due_soon";
    });
    if (!hasInForce) missing.push(INSURANCE_DEFINITIONS[key]);
  }
  return missing;
}

export interface PolicyValidationInput {
  equipmentId?: string | null;
  coverageType?: string;
  policyType?: string;
  policyNumber: string;
  carrier: string;
  broker?: string | null;
  coverageLimit?: number | string | null;
  deductible?: number | string | null;
  annualPremium?: number | string | null;
  premium?: number | string | null;
  effectiveDate?: string | null;
  expirationDate: string;
  notes?: string | null;
  renewedFromId?: string | null;
}

export interface ValidatedPolicy {
  equipmentId: string | null;
  coverageType: CoverageTypeKey;
  policyNumber: string;
  carrier: string;
  broker: string | null;
  coverageLimit: number | null;
  deductible: number | null;
  annualPremium: number | null;
  effectiveDate: string | null;
  expirationDate: string;
  notes: string | null;
  renewedFromId: string | null;
}

export function validateInsurance(
  data: PolicyValidationInput,
  equipmentList: readonly InsuranceEquipmentRef[] = [],
): ValidatedPolicy {
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    throw new Error("Insurance policy payload must be an object.");
  }

  let equipmentId: string | null = null;
  let selectedEquipment: InsuranceEquipmentRef | null = null;
  if (data.equipmentId !== undefined && data.equipmentId !== null && data.equipmentId !== "" && data.equipmentId !== "all" && data.equipmentId !== "fleet") {
    const rawId = String(data.equipmentId).trim();
    const eq = equipmentList.find((e) => e.id === rawId);
    if (!eq) throw new Error("Selected unit was not found.");
    equipmentId = eq.id;
    selectedEquipment = eq;
  }

  const rawType = String(data.coverageType ?? data.policyType ?? "").trim();
  if (!isCoverageType(rawType)) {
    throw new Error(`Invalid insurance coverage type: "${rawType}".`);
  }

  if (!canEquipmentHoldInsurance(rawType, selectedEquipment)) {
    if (rawType === "bobtail_ntl" && selectedEquipment && selectedEquipment.type !== "tractor") {
      throw new Error("Non-Trucking Liability (Bobtail) applies to power units (tractors) or fleet-wide.");
    }
    if (rawType === "reefer_breakdown" && selectedEquipment && selectedEquipment.type !== "reefer") {
      throw new Error("Reefer Breakdown coverage applies to refrigerated trailers (reefers) or fleet-wide.");
    }
    if (rawType === "general_liability" && selectedEquipment) {
      throw new Error("Commercial General Liability covers non-driving operations and should be assigned fleet-wide.");
    }
    throw new Error(`The selected coverage type "${rawType}" is not eligible for this equipment assignment.`);
  }

  const policyNumber = String(data.policyNumber ?? "").trim();
  if (!policyNumber) throw new Error("Policy number is required.");
  if (policyNumber.length > 100) throw new Error("Policy number cannot exceed 100 characters.");

  const carrier = String(data.carrier ?? "").trim();
  if (!carrier) throw new Error("Insurance carrier / underwriter is required.");
  if (carrier.length > 100) throw new Error("Carrier name cannot exceed 100 characters.");

  const broker = data.broker ? String(data.broker).trim().slice(0, 100) : null;

  const effectiveDate = data.effectiveDate ? String(data.effectiveDate).trim() : null;
  if (effectiveDate && !parseDateOnly(effectiveDate)) {
    throw new Error("Effective date must be a valid YYYY-MM-DD date.");
  }

  const expirationDate = data.expirationDate ? String(data.expirationDate).trim() : null;
  if (!expirationDate) throw new Error("Policy expiration date is required.");
  if (!parseDateOnly(expirationDate)) throw new Error("Expiration date must be a valid YYYY-MM-DD date.");
  if (effectiveDate && expirationDate < effectiveDate) {
    throw new Error("Expiration date cannot be earlier than effective date.");
  }

  const parseMoney = (val: unknown, max: number, label: string): number | null => {
    if (val === undefined || val === null || val === "") return null;
    const n = Number(val);
    if (!Number.isFinite(n) || n < 0 || n > max) {
      throw new Error(`${label} must be a non-negative number under $${max.toLocaleString()}.`);
    }
    return Math.round(n * 100) / 100;
  };

  const coverageLimit = parseMoney(data.coverageLimit, 50_000_000, "Coverage limit");
  const deductible = parseMoney(data.deductible, 100_000, "Deductible");
  const rawPremium = data.annualPremium !== undefined ? data.annualPremium : data.premium;
  const annualPremium = parseMoney(rawPremium, 500_000, "Annual premium");
  const notes = data.notes ? String(data.notes).trim().slice(0, 1000) : null;
  const renewedFromId = data.renewedFromId ? String(data.renewedFromId).trim() : null;

  return {
    equipmentId,
    coverageType: rawType,
    policyNumber,
    carrier,
    broker: broker || null,
    coverageLimit,
    deductible,
    annualPremium,
    effectiveDate,
    expirationDate,
    notes: notes || null,
    renewedFromId: renewedFromId || null,
  };
}

export interface InsuranceFilters {
  status?: "all" | InsuranceStatusKind;
  equipmentId?: string;
  coverageType?: string;
  search?: string;
  includeRenewed?: boolean;
}

export function filterInsurance<T extends PolicyRecordLike>(
  insurance: readonly T[] = [],
  filters: InsuranceFilters = {},
  equipmentList: readonly InsuranceEquipmentRef[] = [],
  referenceDate: Date | string = new Date(),
): T[] {
  const { status, equipmentId, coverageType, search, includeRenewed = false } = filters;
  const q = search ? search.toLowerCase().trim() : "";
  const superseded = supersededPolicyIds(insurance);
  const byId = new Map(equipmentList.map((e) => [e.id, e]));

  return insurance.filter((p) => {
    const isSuperseded = Boolean(p.id && superseded.has(p.id));
    if (isSuperseded && !includeRenewed && status !== "renewed") return false;

    if (equipmentId) {
      if (equipmentId === "fleet" || equipmentId === "master") {
        if (p.equipmentId != null) return false;
      } else if (p.equipmentId !== equipmentId) {
        return false;
      }
    }

    if (coverageType && typeOf(p) !== coverageType) return false;

    if (status && status !== "all") {
      const pStatus = getInsuranceStatus(p, referenceDate, isSuperseded).status;
      if (status !== pStatus) return false;
    }

    if (q) {
      const eq = p.equipmentId ? byId.get(p.equipmentId) : null;
      const key = typeOf(p);
      const def = isCoverageType(key) ? INSURANCE_DEFINITIONS[key] : null;
      const haystacks = [p.policyNumber, p.carrier, p.broker, p.notes, eq?.unitNumber, def?.label, def?.category];
      if (!haystacks.some((h) => h?.toLowerCase().includes(q))) return false;
    }
    return true;
  });
}

export interface FleetInsuranceSummary {
  total: number;
  active: number;
  dueSoon: number;
  expired: number;
  totalPremium: number;
  totalCoverage: number;
  missingCount: number;
  missingCompliance: InsuranceDefinition[];
}

/**
 * Summarizes active/current insurance policies. Superseded policies (those renewed by a newer
 * policy via renewedFromId) are excluded so old premiums never count twice and renewed policies
 * stop showing as Expired.
 */
export function summarizeFleetInsurance(
  insuranceList: readonly PolicyRecordLike[] = [],
  equipmentList: readonly InsuranceEquipmentRef[] | null = null,
  referenceDate: Date | string = new Date(),
): FleetInsuranceSummary {
  const superseded = supersededPolicyIds(insuranceList);
  let active = 0;
  let dueSoon = 0;
  let expired = 0;
  let totalPremium = 0;
  let totalCoverage = 0;

  for (const policy of insuranceList) {
    if (policy.id && superseded.has(policy.id)) continue;
    const { status } = getInsuranceStatus(policy, referenceDate, false);
    if (status === "expired") expired++;
    else if (status === "due_soon") dueSoon++;
    else if (status === "active") active++;

    const prem = premiumOf(policy);
    if (typeof prem === "number" && Number.isFinite(prem) && prem > 0) totalPremium += prem;
    if (typeof policy.coverageLimit === "number" && Number.isFinite(policy.coverageLimit) && policy.coverageLimit > 0) {
      totalCoverage += policy.coverageLimit;
    }
  }

  const missingCompliance = checkFleetInsuranceCompliance(insuranceList, equipmentList, referenceDate);
  return {
    total: active + dueSoon + expired,
    active,
    dueSoon,
    expired,
    totalPremium: Math.round(totalPremium * 100) / 100,
    totalCoverage: Math.round(totalCoverage * 100) / 100,
    missingCount: missingCompliance.length,
    missingCompliance,
  };
}

export type NormalizedInsuranceDocument =
  | { is_insurance_document: false; confidence: "low" }
  | {
    is_insurance_document: true;
    policy_type: CoverageTypeKey;
    policy_number: string | null;
    carrier: string | null;
    broker: string | null;
    effective_date: string | null;
    expiration_date: string | null;
    coverage_limit: number | null;
    deductible: number | null;
    premium: number | null;
    vin: string | null;
    unit_number: string | null;
    notes: string | null;
    confidence: "high" | "medium" | "low";
  };

/**
 * Sanitizes an AI-extracted insurance certificate. Unlike legacy FleetPulse, an unrecognised
 * coverage type falls back to "custom" rather than "auto_liability" so it cannot satisfy
 * mandatory FMCSA compliance by accident.
 */
export function normalizeInsuranceDocument(parsed: unknown): NormalizedInsuranceDocument {
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { is_insurance_document: false, confidence: "low" };
  }
  const rec = parsed as Record<string, unknown>;
  if (rec.is_insurance_document !== true) {
    return { is_insurance_document: false, confidence: "low" };
  }

  const cleanString = (val: unknown, max = 100) =>
    typeof val === "string" && val.trim() ? val.trim().slice(0, max) : null;
  const cleanDate = (val: unknown) =>
    typeof val === "string" && parseDateOnly(val) ? val.trim() : null;
  const cleanNumber = (val: unknown, max = 50_000_000) => {
    const n = Number(val);
    return Number.isFinite(n) && n >= 0 && n <= max ? Math.round(n * 100) / 100 : null;
  };

  const rawType = String(rec.policy_type ?? "").toLowerCase().trim();
  let policyType: CoverageTypeKey = "custom";
  if (isCoverageType(rawType)) {
    policyType = rawType;
  } else if (rawType.includes("auto") || rawType.includes("bipd") || rawType.includes("mcs-90") || rawType.includes("bmc-91")) {
    policyType = "auto_liability";
  } else if (rawType.includes("cargo")) {
    policyType = "cargo";
  } else if (rawType.includes("physical") || rawType.includes("collision") || rawType.includes("comp")) {
    policyType = "physical_damage";
  } else if (rawType.includes("general") || rawType.includes("cgl")) {
    policyType = "general_liability";
  } else if (rawType.includes("reefer") || rawType.includes("spoilage")) {
    policyType = "reefer_breakdown";
  } else if (rawType.includes("interchange")) {
    policyType = "trailer_interchange";
  } else if (rawType.includes("bobtail") || rawType.includes("non-trucking") || rawType.includes("ntl")) {
    policyType = "bobtail_ntl";
  } else if (rawType.includes("worker") || rawType.includes("occupational")) {
    policyType = "workers_comp_occ";
  } else if (rawType.includes("umbrella") || rawType.includes("excess")) {
    policyType = "umbrella_excess";
  }

  const conf = rec.confidence === "high" || rec.confidence === "medium" ? rec.confidence : "low";
  return {
    is_insurance_document: true,
    policy_type: policyType,
    policy_number: cleanString(rec.policy_number, 50),
    carrier: cleanString(rec.carrier, 80),
    broker: cleanString(rec.broker, 80),
    effective_date: cleanDate(rec.effective_date),
    expiration_date: cleanDate(rec.expiration_date),
    coverage_limit: cleanNumber(rec.coverage_limit, 50_000_000),
    deductible: cleanNumber(rec.deductible, 100_000),
    premium: cleanNumber(rec.premium, 500_000),
    vin: cleanString(rec.vin, 30),
    unit_number: cleanString(rec.unit_number, 20),
    notes: cleanString(rec.notes, 500),
    confidence: conf,
  };
}
