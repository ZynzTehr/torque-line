import type { EquipmentType } from "./types";

export type PermitTypeKey =
  | "irp"
  | "trailer_registration"
  | "ifta"
  | "hvut_2290"
  | "carb_tru"
  | "carb_ctc"
  | "ny_hut"
  | "kyu"
  | "nm_wdt"
  | "or_weight_mile"
  | "trip_fuel_permit"
  | "custom";

export interface PermitDefinition {
  key: PermitTypeKey;
  label: string;
  category: string;
  allowedEquipment: readonly EquipmentType[];
  mandatory: boolean;
  description: string;
}

export const PERMIT_DEFINITIONS: Record<PermitTypeKey, PermitDefinition> = {
  irp: {
    key: "irp",
    label: "IRP Apportioned Cab Card",
    category: "Registration",
    allowedEquipment: ["tractor"],
    mandatory: true,
    description: "Multi-jurisdiction registration card and apportioned plate under the International Registration Plan.",
  },
  trailer_registration: {
    key: "trailer_registration",
    label: "Trailer Registration & Plate",
    category: "Registration",
    allowedEquipment: ["trailer", "reefer"],
    mandatory: true,
    description: "State trailer registration certificate and license plate (annual or permanent).",
  },
  ifta: {
    key: "ifta",
    label: "IFTA Decals & License",
    category: "Fuel Tax",
    allowedEquipment: ["tractor"],
    mandatory: true,
    description: "International Fuel Tax Agreement credentials (2 cab door decals + cab copy of license). Trailers are exempt.",
  },
  hvut_2290: {
    key: "hvut_2290",
    label: "Form 2290 HVUT Schedule 1",
    category: "Federal Tax",
    allowedEquipment: ["tractor"],
    mandatory: true,
    description: "IRS Heavy Highway Vehicle Use Tax payment receipt for vehicles 55,000+ lbs. Stamped Schedule 1.",
  },
  carb_tru: {
    key: "carb_tru",
    label: "CARB TRU Compliance (ARBER)",
    category: "Emissions",
    allowedEquipment: ["reefer"],
    mandatory: false,
    description: "California Air Resources Board Transport Refrigeration Unit registration and compliance verification.",
  },
  carb_ctc: {
    key: "carb_ctc",
    label: "CARB Clean Truck Check (HD I/M)",
    category: "Emissions",
    allowedEquipment: ["tractor"],
    mandatory: false,
    description: "California Heavy-Duty Inspection & Maintenance periodic OBD/emissions compliance certificate.",
  },
  ny_hut: {
    key: "ny_hut",
    label: "New York HUT",
    category: "State Tax",
    allowedEquipment: ["tractor"],
    mandatory: false,
    description: "New York Highway Use Tax decal and certificate of registration for gross weight over 18,000 lbs.",
  },
  kyu: {
    key: "kyu",
    label: "Kentucky KYU",
    category: "State Tax",
    allowedEquipment: ["tractor"],
    mandatory: false,
    description: "Kentucky Weight-Distance tax license for combined gross weight 60,000+ lbs.",
  },
  nm_wdt: {
    key: "nm_wdt",
    label: "New Mexico WDT",
    category: "State Tax",
    allowedEquipment: ["tractor"],
    mandatory: false,
    description: "New Mexico Weight-Distance tax identification permit for gross weight 26,001+ lbs.",
  },
  or_weight_mile: {
    key: "or_weight_mile",
    label: "Oregon Weight-Mile Receipt",
    category: "State Tax",
    allowedEquipment: ["tractor"],
    mandatory: false,
    description: "Oregon Weight-Receipt and Tax Identifier for non-IFTA travel in Oregon.",
  },
  trip_fuel_permit: {
    key: "trip_fuel_permit",
    label: "Temporary Trip & Fuel Permit",
    category: "Temporary",
    allowedEquipment: ["tractor"],
    mandatory: false,
    description: "Short-term 72-hour or 10-day emergency permits in lieu of IRP/IFTA credentials.",
  },
  custom: {
    key: "custom",
    label: "Other Permit / Credential",
    category: "Other",
    allowedEquipment: ["tractor", "trailer", "reefer"],
    mandatory: false,
    description: "Custom state permit, oversize permit, or municipal license.",
  },
};

export const PERMIT_TYPE_KEYS = Object.keys(PERMIT_DEFINITIONS) as PermitTypeKey[];

export function isPermitType(value: string): value is PermitTypeKey {
  return Object.prototype.hasOwnProperty.call(PERMIT_DEFINITIONS, value);
}

export interface PermitEquipmentRef {
  id: string;
  type: EquipmentType;
  unitNumber: string;
}

export interface PermitRecordLike {
  id?: string;
  equipmentId: string;
  permitType: string;
  permitNumber?: string | null;
  jurisdiction?: string | null;
  issueDate?: string | null;
  expirationDate?: string | null;
  permanent?: boolean | null;
  fee?: number | null;
  notes?: string | null;
  renewedFromId?: string | null;
}

export type PermitStatusKind = "active" | "due_soon" | "expired" | "renewed";

export interface PermitStatus {
  status: PermitStatusKind;
  label: string;
  daysRemaining: number;
  isPermanent: boolean;
}

export function canEquipmentHoldPermit(permitType: string, equipment: { type?: EquipmentType } | null | undefined): boolean {
  if (!equipment?.type || !isPermitType(permitType)) return false;
  return PERMIT_DEFINITIONS[permitType].allowedEquipment.includes(equipment.type);
}

export function getEligiblePermitTypes(equipmentType: EquipmentType | null | undefined): PermitDefinition[] {
  if (!equipmentType) return [];
  return Object.values(PERMIT_DEFINITIONS).filter((def) => def.allowedEquipment.includes(equipmentType));
}

export function parseDateOnly(dateString: string | null | undefined): Date | null {
  if (!dateString || typeof dateString !== "string") return null;
  const match = dateString.trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const d = new Date(Date.UTC(year, month - 1, day));
  if (d.getUTCFullYear() !== year || d.getUTCMonth() !== month - 1 || d.getUTCDate() !== day) return null;
  return d;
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

export function supersededPermitIds(permitsList: readonly Pick<PermitRecordLike, "renewedFromId">[]): Set<string> {
  const out = new Set<string>();
  for (const p of permitsList) {
    if (p.renewedFromId) out.add(p.renewedFromId);
  }
  return out;
}

export function getPermitStatus(
  permit: Pick<PermitRecordLike, "permanent" | "expirationDate"> | null | undefined,
  referenceDate: Date | string = new Date(),
  superseded = false,
): PermitStatus {
  if (!permit || typeof permit !== "object") {
    return { status: "expired", label: "Invalid", daysRemaining: -Infinity, isPermanent: false };
  }
  if (superseded) {
    return { status: "renewed", label: "Renewed", daysRemaining: Infinity, isPermanent: false };
  }
  if (permit.permanent === true) {
    return { status: "active", label: "Permanent", daysRemaining: Infinity, isPermanent: true };
  }
  if (!permit.expirationDate) {
    return { status: "expired", label: "No Expiration Date", daysRemaining: -Infinity, isPermanent: false };
  }

  const exp = parseDateOnly(permit.expirationDate);
  if (!exp) {
    return { status: "expired", label: "Invalid Date", daysRemaining: -Infinity, isPermanent: false };
  }

  const refUTC = toUtcMidnight(referenceDate) ?? new Date();
  const diffDays = Math.round((exp.getTime() - refUTC.getTime()) / 86_400_000);

  if (diffDays < 0) {
    return { status: "expired", label: "Expired", daysRemaining: diffDays, isPermanent: false };
  }
  if (diffDays <= 30) {
    const label = diffDays === 0 ? "Due today" : diffDays === 1 ? "Due in 1 day" : `Due in ${diffDays} days`;
    return { status: "due_soon", label, daysRemaining: diffDays, isPermanent: false };
  }
  return { status: "active", label: "Active", daysRemaining: diffDays, isPermanent: false };
}

export function getEquipmentMissingPermits(
  equipment: PermitEquipmentRef | null | undefined,
  permitsList: readonly PermitRecordLike[] = [],
  referenceDate: Date | string = new Date(),
): PermitDefinition[] {
  if (!equipment?.type) return [];
  const superseded = supersededPermitIds(permitsList);
  const unitPermits = permitsList.filter((p) => p.equipmentId === equipment.id && !(p.id && superseded.has(p.id)));
  const mandatoryDefs = Object.values(PERMIT_DEFINITIONS).filter(
    (def) => def.mandatory && def.allowedEquipment.includes(equipment.type),
  );

  const missing: PermitDefinition[] = [];
  for (const def of mandatoryDefs) {
    const hasValid = unitPermits.some((p) => {
      if (p.permitType !== def.key) return false;
      const st = getPermitStatus(p, referenceDate).status;
      return st === "active" || st === "due_soon";
    });
    if (!hasValid) missing.push(def);
  }
  return missing;
}

export interface PermitValidationInput {
  equipmentId: string;
  permitType: string;
  permitNumber?: string | null;
  accountNumber?: string | null;
  jurisdiction?: string | null;
  issueDate?: string | null;
  expirationDate?: string | null;
  permanent?: boolean | null;
  fee?: number | string | null;
  cost?: number | string | null;
  notes?: string | null;
  renewedFromId?: string | null;
}

export interface ValidatedPermit {
  equipmentId: string;
  permitType: PermitTypeKey;
  permitNumber: string;
  jurisdiction: string | null;
  issueDate: string | null;
  expirationDate: string | null;
  permanent: boolean;
  fee: number | null;
  notes: string | null;
  renewedFromId: string | null;
}

export function validatePermit(
  data: PermitValidationInput,
  equipmentList: readonly PermitEquipmentRef[] = [],
): ValidatedPermit {
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    throw new Error("Permit payload must be an object.");
  }

  const equipmentId = String(data.equipmentId ?? "").trim();
  if (!equipmentId) throw new Error("A valid equipment unit must be selected.");

  const equipment = equipmentList.find((eq) => eq.id === equipmentId);
  if (!equipment) throw new Error("Selected unit was not found.");

  const rawType = String(data.permitType ?? "").trim();
  if (!isPermitType(rawType)) {
    throw new Error(`Invalid permit type: "${rawType}".`);
  }

  if (!canEquipmentHoldPermit(rawType, equipment)) {
    if (rawType === "ifta" && equipment.type !== "tractor") {
      throw new Error("Trailers have no propulsion engine and are legally exempt from IFTA. Link IFTA to a tractor.");
    }
    if (rawType === "irp" && equipment.type !== "tractor") {
      throw new Error("IRP apportioned registration applies to tractors only. Use Trailer Registration for trailers.");
    }
    if (rawType === "carb_tru" && equipment.type !== "reefer") {
      throw new Error("CARB TRU regulations apply exclusively to refrigerated trailers (reefers).");
    }
    throw new Error(`This permit type is not eligible for ${equipment.type} units.`);
  }

  const permitNumber = String(data.permitNumber ?? data.accountNumber ?? "").trim();
  if (!permitNumber) throw new Error("Permit / Decal number is required.");
  if (permitNumber.length > 100) throw new Error("Permit number cannot exceed 100 characters.");

  const isPermanent = Boolean(data.permanent);
  const issueDate = data.issueDate ? String(data.issueDate).trim() : null;
  if (issueDate && !parseDateOnly(issueDate)) {
    throw new Error("Issue date must be a valid YYYY-MM-DD date.");
  }

  let expirationDate = data.expirationDate ? String(data.expirationDate).trim() : null;
  if (!isPermanent) {
    if (!expirationDate) throw new Error("Expiration date is required unless marked as Permanent.");
    if (!parseDateOnly(expirationDate)) throw new Error("Expiration date must be a valid YYYY-MM-DD date.");
    if (issueDate && expirationDate < issueDate) {
      throw new Error("Expiration date cannot be earlier than issue date.");
    }
  } else {
    expirationDate = null;
  }

  const rawFee = data.fee !== undefined ? data.fee : data.cost;
  let fee: number | null = null;
  if (rawFee !== undefined && rawFee !== null && rawFee !== "") {
    const numFee = Number(rawFee);
    if (!Number.isFinite(numFee) || numFee < 0 || numFee > 100_000) {
      throw new Error("Permit fee must be a non-negative number under $100,000.");
    }
    fee = Math.round(numFee * 100) / 100;
  }

  const jurisdiction = data.jurisdiction ? String(data.jurisdiction).trim().slice(0, 50) : null;
  const notes = data.notes ? String(data.notes).trim().slice(0, 1000) : null;
  const renewedFromId = data.renewedFromId ? String(data.renewedFromId).trim() : null;

  return {
    equipmentId,
    permitType: rawType,
    permitNumber,
    jurisdiction: jurisdiction || null,
    issueDate,
    expirationDate,
    permanent: isPermanent,
    fee,
    notes: notes || null,
    renewedFromId: renewedFromId || null,
  };
}

export interface PermitFilters {
  status?: "all" | PermitStatusKind;
  equipmentId?: string;
  permitType?: string;
  search?: string;
  includeRenewed?: boolean;
}

export function filterPermits<T extends PermitRecordLike>(
  permits: readonly T[] = [],
  filters: PermitFilters = {},
  equipmentList: readonly PermitEquipmentRef[] = [],
  referenceDate: Date | string = new Date(),
): T[] {
  const { status, equipmentId, permitType, search, includeRenewed = false } = filters;
  const q = search ? search.toLowerCase().trim() : "";
  const superseded = supersededPermitIds(permits);
  const byId = new Map(equipmentList.map((e) => [e.id, e]));

  return permits.filter((p) => {
    const isSuperseded = Boolean(p.id && superseded.has(p.id));
    if (isSuperseded && !includeRenewed && status !== "renewed") return false;
    if (equipmentId && p.equipmentId !== equipmentId) return false;
    if (permitType && p.permitType !== permitType) return false;

    if (status && status !== "all") {
      const pStatus = getPermitStatus(p, referenceDate, isSuperseded).status;
      if (status !== pStatus) return false;
    }

    if (q) {
      const eq = byId.get(p.equipmentId);
      const def = isPermitType(p.permitType) ? PERMIT_DEFINITIONS[p.permitType] : null;
      const haystacks = [p.permitNumber, p.jurisdiction, p.notes, eq?.unitNumber, def?.label, def?.category];
      if (!haystacks.some((h) => h?.toLowerCase().includes(q))) return false;
    }
    return true;
  });
}

export interface MissingUnitPermits<E extends PermitEquipmentRef = PermitEquipmentRef> {
  equipment: E;
  missingTypes: PermitDefinition[];
}

export interface FleetPermitSummary<E extends PermitEquipmentRef = PermitEquipmentRef> {
  total: number;
  active: number;
  dueSoon: number;
  expired: number;
  missingCount: number;
  missingUnits: MissingUnitPermits<E>[];
}

export function summarizeFleetPermits<E extends PermitEquipmentRef>(
  equipmentList: readonly E[] = [],
  permitsList: readonly PermitRecordLike[] = [],
  referenceDate: Date | string = new Date(),
): FleetPermitSummary<E> {
  const superseded = supersededPermitIds(permitsList);
  let active = 0;
  let dueSoon = 0;
  let expired = 0;

  for (const permit of permitsList) {
    if (permit.id && superseded.has(permit.id)) continue;
    const { status } = getPermitStatus(permit, referenceDate, false);
    if (status === "expired") expired++;
    else if (status === "due_soon") dueSoon++;
    else if (status === "active") active++;
  }

  const missingUnits: MissingUnitPermits<E>[] = [];
  for (const eq of equipmentList) {
    const missing = getEquipmentMissingPermits(eq, permitsList, referenceDate);
    if (missing.length > 0) missingUnits.push({ equipment: eq, missingTypes: missing });
  }

  return {
    total: active + dueSoon + expired,
    active,
    dueSoon,
    expired,
    missingCount: missingUnits.length,
    missingUnits,
  };
}

export type NormalizedPermitDocument =
  | { is_permit_document: false; confidence: "low" }
  | {
    is_permit_document: true;
    permit_type: PermitTypeKey;
    permit_number: string | null;
    jurisdiction: string | null;
    issue_date: string | null;
    expiration_date: string | null;
    permanent: boolean;
    vin: string | null;
    unit_number: string | null;
    cost: number | null;
    notes: string | null;
    confidence: "high" | "medium" | "low";
  };

export function normalizePermitDocument(parsed: unknown): NormalizedPermitDocument {
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { is_permit_document: false, confidence: "low" };
  }
  const rec = parsed as Record<string, unknown>;
  if (rec.is_permit_document !== true) {
    return { is_permit_document: false, confidence: "low" };
  }

  const cleanString = (val: unknown, max = 100) =>
    typeof val === "string" && val.trim() ? val.trim().slice(0, max) : null;
  const cleanDate = (val: unknown) =>
    typeof val === "string" && parseDateOnly(val) ? val.trim() : null;
  const cleanNumber = (val: unknown) => {
    const n = Number(val);
    return Number.isFinite(n) && n >= 0 && n <= 100_000 ? Math.round(n * 100) / 100 : null;
  };

  const rawType = String(rec.permit_type ?? "").toLowerCase().trim();
  const permitType: PermitTypeKey = isPermitType(rawType)
    ? rawType
    : rawType.includes("ifta")
      ? "ifta"
      : rawType.includes("irp")
        ? "irp"
        : rawType.includes("2290") || rawType.includes("hvut")
          ? "hvut_2290"
          : rawType.includes("tru") || rawType.includes("arber")
            ? "carb_tru"
            : rawType.includes("clean truck") || rawType.includes("ctc")
              ? "carb_ctc"
              : rawType.includes("hut")
                ? "ny_hut"
                : rawType.includes("kyu")
                  ? "kyu"
                  : rawType.includes("wdt")
                    ? "nm_wdt"
                    : rawType.includes("oregon") || rawType.includes("weight-mile")
                      ? "or_weight_mile"
                      : rawType.includes("trip")
                        ? "trip_fuel_permit"
                        : rawType.includes("trailer")
                          ? "trailer_registration"
                          : "custom";

  const conf = rec.confidence === "high" || rec.confidence === "medium" ? rec.confidence : "low";
  return {
    is_permit_document: true,
    permit_type: permitType,
    permit_number: cleanString(rec.permit_number, 50),
    jurisdiction: cleanString(rec.jurisdiction, 30),
    issue_date: cleanDate(rec.issue_date),
    expiration_date: cleanDate(rec.expiration_date),
    permanent: Boolean(rec.permanent),
    vin: cleanString(rec.vin, 30),
    unit_number: cleanString(rec.unit_number, 20),
    cost: cleanNumber(rec.cost),
    notes: cleanString(rec.notes, 500),
    confidence: conf,
  };
}
