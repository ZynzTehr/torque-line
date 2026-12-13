import { validDate, validateFuelPurchase, type FuelPurchase, type FuelType } from "./fuel";
import { INSURANCE_DEFINITIONS, isCoverageType, type CoverageTypeKey } from "./insurance";
import { canEquipmentHoldPermit, isPermitType, PERMIT_DEFINITIONS, type PermitTypeKey } from "./permits";
import { MAX_HOURS, MAX_ODOMETER } from "./readings";
import type { EquipmentType } from "./types";
import { normalizeUnitNumber } from "./units";

export type PmCategory = "PM-A" | "PM-B" | "PM-C" | "Annual";

export const MAX_IMPORT_EQUIPMENT = 1000;
export const MAX_IMPORT_TOTAL_ROWS = 10_000;

export interface PlannedEquipment {
  refIndex: number;
  unitNumber: string;
  normalizedUnitNumber: string;
  type: EquipmentType;
  year: string | null;
  make: string | null;
  model: string | null;
  engineSize: string | null;
  vin: string | null;
  currentMileage: number | null;
  currentHours: number | null;
  readingUpdatedAt: string | null;
  notes: string | null;
}

export interface PlannedSchedule {
  refIndex: number;
  equipmentRefIndex: number;
  name: string;
  category: PmCategory;
  description: string | null;
  mileageInterval: number | null;
  timeIntervalDays: number | null;
  lastServiceMileage: number | null;
  lastServiceDate: string | null;
  enabled: boolean;
}

export interface PlannedServiceRecord {
  refIndex: number;
  equipmentRefIndex: number;
  scheduleRefIndex: number | null;
  date: string;
  serviceType: string;
  mileage: number | null;
  hours: number | null;
  cost: number | null;
  shop: string | null;
  notes: string | null;
}

export interface PlannedFuelLine {
  equipmentRefIndex: number;
  product: FuelType;
  gallons: number | null;
  pricePerGallon: number | null;
  subtotal: number;
  odometer: number | null;
  hours: number | null;
}

export interface PlannedFuelStop {
  refIndex: number;
  date: string;
  station: string | null;
  notes: string | null;
  total: number;
  lines: PlannedFuelLine[];
}

export interface PlannedPermit {
  refIndex: number;
  equipmentRefIndex: number;
  permitType: PermitTypeKey;
  permitNumber: string;
  jurisdiction: string | null;
  issueDate: string | null;
  expirationDate: string | null;
  permanent: boolean;
  fee: number | null;
  notes: string | null;
}

export interface PlannedPolicy {
  refIndex: number;
  equipmentRefIndex: number | null;
  coverageType: CoverageTypeKey;
  carrier: string;
  policyNumber: string;
  broker: string | null;
  coverageLimit: number | null;
  deductible: number | null;
  annualPremium: number | null;
  effectiveDate: string | null;
  expirationDate: string;
  notes: string | null;
}

export type PlannedPhotoKind = "unit_photo" | "service_receipt" | "fuel_receipt" | "permit_document" | "insurance_document";

export interface PlannedPhoto {
  kind: PlannedPhotoKind;
  refIndex: number;
  dataUrl: string;
}

export interface LegacyImportPlan {
  ok: true;
  equipment: PlannedEquipment[];
  schedules: PlannedSchedule[];
  serviceRecords: PlannedServiceRecord[];
  fuelStops: PlannedFuelStop[];
  permits: PlannedPermit[];
  insurancePolicies: PlannedPolicy[];
  photos: PlannedPhoto[];
  counts: {
    equipment: number;
    schedules: number;
    serviceRecords: number;
    fuelStops: number;
    permits: number;
    insurancePolicies: number;
    photos: number;
  };
  categoryMappings: { from: string; to: PmCategory; count: number }[];
  skipped: { section: string; label: string; reason: string }[];
  droppedSettings: boolean;
}

export type LegacyImportResult = LegacyImportPlan | { ok: false; message: string };

const CANONICAL_CATEGORIES = new Set<PmCategory>(["PM-A", "PM-B", "PM-C", "Annual"]);
const LEGACY_CATEGORY_MAP: Record<string, PmCategory> = {
  "pm-a": "PM-A",
  "pm-b": "PM-B",
  "pm-c": "PM-C",
  annual: "Annual",
  drivetrain: "PM-C",
  "major pm": "PM-C",
  safety: "PM-B",
  inspection: "Annual",
};

const VALID_IMAGE_DATA_URL = /^data:image\/(jpeg|jpg|png|webp|gif);base64,[A-Za-z0-9+/=]+$/i;

function str(v: unknown, max: number): string | null {
  if (typeof v !== "string" && typeof v !== "number") return null;
  const s = String(v).trim();
  return s ? s.slice(0, max) : null;
}

function nonNegInt(v: unknown, max: number): number | null {
  if (v == null || v === "") return null;
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0 || n > max) return null;
  return Math.round(n);
}

function posInt(v: unknown, max: number): number | null {
  const n = nonNegInt(v, max);
  return n != null && n > 0 ? n : null;
}

function nonNegMoney(v: unknown): number | null {
  if (v == null || v === "") return null;
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0 || n > 9_999_999_999.99) return null;
  return Math.round(n * 100) / 100;
}

function dateOrNull(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const s = v.trim().slice(0, 10);
  return validDate(s) ? s : null;
}

function isoOrNull(v: unknown): string | null {
  if (typeof v !== "string" || !v.trim()) return null;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

function extractPhoto(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const trimmed = v.trim();
  return VALID_IMAGE_DATA_URL.test(trimmed) ? trimmed : null;
}

function mapCategory(raw: unknown): { category: PmCategory; mappedFrom: string | null } {
  const label = typeof raw === "string" ? raw.trim() : "";
  if (CANONICAL_CATEGORIES.has(label as PmCategory)) return { category: label as PmCategory, mappedFrom: null };
  const mapped = LEGACY_CATEGORY_MAP[label.toLowerCase()];
  if (mapped) return { category: mapped, mappedFrom: label || "Uncategorized" };
  return { category: "PM-A", mappedFrom: label || "Uncategorized" };
}

/**
 * Strip embedded base64 photos and settings from a backup payload before sending it to the server
 * transaction (photos are uploaded one-at-a-time afterwards through attachReceiptAction).
 */
export function stripPhotosAndSettingsForUpload(raw: unknown): unknown {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return raw;
  const src = raw as Record<string, unknown>;
  const stripList = (key: string, photoKey: string) => {
    const arr = src[key];
    if (!Array.isArray(arr)) return undefined;
    return arr.map((row) => {
      if (!row || typeof row !== "object") return row;
      const copy = { ...(row as Record<string, unknown>) };
      delete copy[photoKey];
      return copy;
    });
  };
  return {
    version: src.version,
    equipment: stripList("equipment", "photo"),
    maintenance: Array.isArray(src.maintenance) ? src.maintenance : [],
    records: stripList("records", "receiptImage"),
    fuel: stripList("fuel", "receiptImage"),
    permits: stripList("permits", "documentImage"),
    insurance: stripList("insurance", "documentImage"),
  };
}

/**
 * Pure planner that turns a FleetPulse backup JSON payload into validated Torqueline rows,
 * extracted photos, category mappings, and skipped rows with reasons.
 * Runs in the browser for preview and again on the server before commit.
 */
export function planLegacyImport(raw: unknown, now: Date = new Date()): LegacyImportResult {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, message: "Invalid backup file: expected a JSON object." };
  }
  const data = raw as Record<string, unknown>;
  if (data.version !== 1) {
    return { ok: false, message: "Unsupported backup version. Export a FleetPulse v1 backup JSON file." };
  }
  const sections = ["equipment", "maintenance", "records", "fuel", "permits", "insurance", "settings"] as const;
  for (const s of sections) {
    if (data[s] != null && !Array.isArray(data[s])) {
      return { ok: false, message: `Invalid backup file: "${s}" must be a list.` };
    }
  }

  const rawEquipment = (data.equipment as unknown[] | undefined) ?? [];
  const rawMaintenance = (data.maintenance as unknown[] | undefined) ?? [];
  const rawRecords = (data.records as unknown[] | undefined) ?? [];
  const rawFuel = (data.fuel as unknown[] | undefined) ?? [];
  const rawPermits = (data.permits as unknown[] | undefined) ?? [];
  const rawInsurance = (data.insurance as unknown[] | undefined) ?? [];

  if (rawEquipment.length > MAX_IMPORT_EQUIPMENT) {
    return {
      ok: false,
      message: `Backup exceeds the limit of ${MAX_IMPORT_EQUIPMENT.toLocaleString("en-US")} units per import.`,
    };
  }
  const rawTotalRows = rawEquipment.length + rawMaintenance.length + rawRecords.length
    + rawFuel.length + rawPermits.length + rawInsurance.length;
  if (rawTotalRows > MAX_IMPORT_TOTAL_ROWS) {
    return {
      ok: false,
      message: `Backup exceeds the limit of ${MAX_IMPORT_TOTAL_ROWS.toLocaleString("en-US")} total records per import.`,
    };
  }

  const droppedSettings = Array.isArray(data.settings) && data.settings.length > 0;
  const skipped: LegacyImportPlan["skipped"] = [];
  const photos: PlannedPhoto[] = [];
  const categoryMapCounts = new Map<string, { from: string; to: PmCategory; count: number }>();

  // 1. Equipment
  const equipment: PlannedEquipment[] = [];
  const legacyIdToRef = new Map<string, number>();
  const unitNormToRef = new Map<string, number>();

  for (const item of rawEquipment) {
    if (!item || typeof item !== "object") continue;
    const r = item as Record<string, unknown>;
    const unitNumber = str(r.unitNumber, 32);
    if (!unitNumber) {
      skipped.push({ section: "Equipment", label: "(blank unit)", reason: "Missing unit number." });
      continue;
    }
    const normalized = normalizeUnitNumber(unitNumber);
    if (unitNormToRef.has(normalized)) {
      skipped.push({ section: "Equipment", label: `Unit ${unitNumber}`, reason: "Duplicate unit number in backup." });
      continue;
    }
    const rawType = typeof r.type === "string" ? r.type.trim().toLowerCase() : "";
    const type: EquipmentType | null = rawType === "tractor" || rawType === "trailer" || rawType === "reefer" ? rawType : null;
    if (!type) {
      skipped.push({ section: "Equipment", label: `Unit ${unitNumber}`, reason: `Unsupported equipment type "${String(r.type ?? "")}".` });
      continue;
    }

    const currentMileage = type === "tractor"
      ? nonNegInt(r.currentMileage ?? r.currentOdometer ?? r.odometer, MAX_ODOMETER)
      : null;
    const currentHours = type === "reefer"
      ? nonNegInt(r.currentHours ?? r.hours, MAX_HOURS)
      : null;
    const readingUpdatedAt = (currentMileage != null || currentHours != null)
      ? isoOrNull(r.readingUpdatedAt ?? r.mileageUpdatedAt ?? r.updatedAt) ?? now.toISOString()
      : null;

    const refIndex = equipment.length;
    equipment.push({
      refIndex,
      unitNumber,
      normalizedUnitNumber: normalized,
      type,
      year: str(r.year, 4),
      make: str(r.make, 60),
      model: str(r.model, 60),
      engineSize: type === "trailer" ? null : str(r.engineSize, 60),
      vin: str(r.vin, 17)?.toUpperCase() ?? null,
      currentMileage,
      currentHours,
      readingUpdatedAt,
      notes: str(r.notes, 2000),
    });

    unitNormToRef.set(normalized, refIndex);
    if (r.id != null) legacyIdToRef.set(String(r.id), refIndex);

    const photo = extractPhoto(r.photo);
    if (photo) photos.push({ kind: "unit_photo", refIndex, dataUrl: photo });
  }

  const resolveUnitRef = (legacyId: unknown, fallbackUnitNumber?: unknown): number | null => {
    if (legacyId != null && legacyIdToRef.has(String(legacyId))) return legacyIdToRef.get(String(legacyId))!;
    if (typeof fallbackUnitNumber === "string" && fallbackUnitNumber.trim()) {
      const ref = unitNormToRef.get(normalizeUnitNumber(fallbackUnitNumber));
      if (ref != null) return ref;
    }
    return null;
  };

  // 2. Maintenance schedules
  const schedules: PlannedSchedule[] = [];
  const scheduleLookup = new Map<string, number>();

  for (const item of rawMaintenance) {
    if (!item || typeof item !== "object") continue;
    const r = item as Record<string, unknown>;
    const name = str(r.name ?? r.task ?? r.serviceType, 120);
    const eqRef = resolveUnitRef(r.equipmentId, r._unitNumber);
    if (eqRef == null) {
      skipped.push({ section: "Schedules", label: name ?? "(unnamed)", reason: "Referenced unit was not imported." });
      continue;
    }
    if (!name) {
      skipped.push({ section: "Schedules", label: `Unit ${equipment[eqRef].unitNumber}`, reason: "Missing schedule name." });
      continue;
    }
    const eq = equipment[eqRef];
    const mileageInterval = eq.type === "tractor" ? posInt(r.mileageInterval, MAX_ODOMETER) : null;
    const timeIntervalDays = posInt(r.timeIntervalDays ?? r.timeInterval, 36500);
    if (mileageInterval == null && timeIntervalDays == null) {
      skipped.push({ section: "Schedules", label: `${equipment[eqRef].unitNumber} · ${name}`, reason: "Missing a positive mileage or day interval." });
      continue;
    }
    const { category, mappedFrom } = mapCategory(r.category);
    if (mappedFrom) {
      const key = `${mappedFrom}→${category}`;
      const cur = categoryMapCounts.get(key) ?? { from: mappedFrom, to: category, count: 0 };
      cur.count += 1;
      categoryMapCounts.set(key, cur);
    }

    const refIndex = schedules.length;
    schedules.push({
      refIndex,
      equipmentRefIndex: eqRef,
      name,
      category,
      description: str(r.description, 500),
      mileageInterval,
      timeIntervalDays,
      lastServiceMileage: eq.type === "tractor" ? nonNegInt(r.lastServiceMileage, MAX_ODOMETER) : null,
      lastServiceDate: dateOrNull(r.lastServiceDate),
      enabled: r.enabled !== false,
    });
    const lookupKey = `${eqRef}::${name.toLowerCase()}`;
    if (!scheduleLookup.has(lookupKey)) scheduleLookup.set(lookupKey, refIndex);
  }

  // 3. Service records
  const serviceRecords: PlannedServiceRecord[] = [];
  for (const item of rawRecords) {
    if (!item || typeof item !== "object") continue;
    const r = item as Record<string, unknown>;
    const serviceType = str(r.serviceType ?? r.type ?? r.title, 160);
    const eqRef = resolveUnitRef(r.equipmentId, r._unitNumber);
    if (eqRef == null) {
      skipped.push({ section: "Service records", label: serviceType ?? "(unnamed)", reason: "Referenced unit was not imported." });
      continue;
    }
    const date = dateOrNull(r.date);
    if (!date || !serviceType) {
      skipped.push({ section: "Service records", label: serviceType ?? `Unit ${equipment[eqRef].unitNumber}`, reason: "Missing valid date or service type." });
      continue;
    }
    const eq = equipment[eqRef];
    const refIndex = serviceRecords.length;
    const scheduleRefIndex = scheduleLookup.get(`${eqRef}::${serviceType.toLowerCase()}`) ?? null;
    serviceRecords.push({
      refIndex,
      equipmentRefIndex: eqRef,
      scheduleRefIndex,
      date,
      serviceType,
      mileage: eq.type === "tractor" ? nonNegInt(r.mileage ?? r.odometer, MAX_ODOMETER) : null,
      hours: eq.type === "reefer" ? nonNegInt(r.hours, MAX_HOURS) : null,
      cost: nonNegMoney(r.cost),
      shop: str(r.shopName ?? r.shop, 160),
      notes: str(r.notes, 2000),
    });
    const receipt = extractPhoto(r.receiptImage);
    if (receipt) photos.push({ kind: "service_receipt", refIndex, dataUrl: receipt });
  }

  // 4. Fuel stops
  const fuelStops: PlannedFuelStop[] = [];
  const fuelEquipList = equipment.map((e) => ({ id: e.refIndex + 1, unitNumber: e.unitNumber, type: e.type }));
  for (const item of rawFuel) {
    if (!item || typeof item !== "object") continue;
    const r = item as Record<string, unknown>;
    const date = dateOrNull(r.date);
    if (!date) {
      skipped.push({ section: "Fuel", label: str(r.location ?? r.station, 60) ?? "(no date)", reason: "Missing valid fuel stop date." });
      continue;
    }
    const rawItems = Array.isArray(r.items) && r.items.length > 0 ? r.items : [r];
    if (rawItems.length > 3) {
      skipped.push({ section: "Fuel", label: `${date} ${str(r.location ?? r.station, 40) ?? ""}`.trim(), reason: "Fuel stops can have at most 3 product lines." });
      continue;
    }
    const mappedItems: {
      equipmentId: number;
      fuelType: string;
      gallons: number | null;
      pricePerGallon: number | null;
      totalCost: number | null;
      odometer: number | null;
      hours: number | null;
    }[] = [];
    let unresolved = false;
    for (const rawLine of rawItems) {
      if (!rawLine || typeof rawLine !== "object") { unresolved = true; break; }
      const l = rawLine as Record<string, unknown>;
      const eqRef = resolveUnitRef(l.equipmentId, l._unitNumber);
      if (eqRef == null) { unresolved = true; break; }
      const gallons = l.gallons != null && l.gallons !== "" && Number.isFinite(Number(l.gallons)) ? Number(l.gallons) : null;
      const ppg = l.pricePerGallon != null && l.pricePerGallon !== "" && Number.isFinite(Number(l.pricePerGallon)) ? Number(l.pricePerGallon) : null;
      const total = l.totalCost != null && l.totalCost !== "" && Number.isFinite(Number(l.totalCost))
        ? Number(l.totalCost)
        : (gallons != null && ppg != null ? Math.round(gallons * ppg * 100) / 100 : null);
      mappedItems.push({
        equipmentId: eqRef + 1,
        fuelType: typeof l.fuelType === "string" ? l.fuelType.trim().toLowerCase() : "",
        gallons,
        pricePerGallon: ppg,
        totalCost: total,
        odometer: nonNegInt(l.odometer, MAX_ODOMETER),
        hours: nonNegInt(l.hours, MAX_HOURS),
      });
    }
    if (unresolved || mappedItems.length === 0) {
      skipped.push({ section: "Fuel", label: `${date} ${str(r.location ?? r.station, 40) ?? ""}`.trim(), reason: "Referenced unit was not imported." });
      continue;
    }
    try {
      const validated = validateFuelPurchase(
        {
          date,
          location: str(r.location ?? r.station ?? r.vendor, 200) ?? "",
          notes: str(r.notes, 2000) ?? "",
          items: mappedItems,
        },
        fuelEquipList,
      ) as FuelPurchase;
      const refIndex = fuelStops.length;
      fuelStops.push({
        refIndex,
        date: validated.date,
        station: validated.location || null,
        notes: validated.notes || null,
        total: validated.totalCost,
        lines: validated.items.map((li) => ({
          equipmentRefIndex: Number(li.equipmentId) - 1,
          product: li.fuelType,
          gallons: li.gallons,
          pricePerGallon: li.pricePerGallon,
          subtotal: li.totalCost,
          odometer: li.odometer,
          hours: li.hours,
        })),
      });
      const receipt = extractPhoto(r.receiptImage);
      if (receipt) photos.push({ kind: "fuel_receipt", refIndex, dataUrl: receipt });
    } catch (err) {
      skipped.push({
        section: "Fuel",
        label: `${date} ${str(r.location ?? r.station, 40) ?? ""}`.trim(),
        reason: err instanceof Error ? err.message : "Invalid fuel stop.",
      });
    }
  }

  // 5. Permits
  const permits: PlannedPermit[] = [];
  for (const item of rawPermits) {
    if (!item || typeof item !== "object") continue;
    const r = item as Record<string, unknown>;
    const eqRef = resolveUnitRef(r.equipmentId, r._unitNumber);
    const label = str(r.permitNumber ?? r.accountNumber, 60) ?? str(r.permitType, 40) ?? "(permit)";
    if (eqRef == null) {
      skipped.push({ section: "Permits", label, reason: "Referenced unit was not imported." });
      continue;
    }
    const rawPermitType = typeof r.permitType === "string" ? r.permitType.trim().toLowerCase() : "custom";
    const permitType: PermitTypeKey = isPermitType(rawPermitType) ? rawPermitType : "custom";
    if (!canEquipmentHoldPermit(permitType, equipment[eqRef])) {
      skipped.push({ section: "Permits", label, reason: `${PERMIT_DEFINITIONS[permitType].label} is not valid for a ${equipment[eqRef].type}.` });
      continue;
    }
    const permanent = r.permanent === true;
    const expirationDate = permanent ? null : dateOrNull(r.expirationDate);
    if (!permanent && !expirationDate) {
      skipped.push({ section: "Permits", label, reason: "Missing valid expiration date." });
      continue;
    }
    let issueDate = dateOrNull(r.issueDate);
    if (issueDate && expirationDate && issueDate > expirationDate) issueDate = null;
    const permitNumber = str(r.permitNumber ?? r.accountNumber, 80) ?? PERMIT_DEFINITIONS[permitType].label;

    const refIndex = permits.length;
    permits.push({
      refIndex,
      equipmentRefIndex: eqRef,
      permitType,
      permitNumber,
      jurisdiction: str(r.jurisdiction, 60),
      issueDate,
      expirationDate,
      permanent,
      fee: nonNegMoney(r.fee ?? r.cost),
      notes: str(r.notes, 2000),
    });
    const doc = extractPhoto(r.documentImage);
    if (doc) photos.push({ kind: "permit_document", refIndex, dataUrl: doc });
  }

  // 6. Insurance policies
  const insurancePolicies: PlannedPolicy[] = [];
  for (const item of rawInsurance) {
    if (!item || typeof item !== "object") continue;
    const r = item as Record<string, unknown>;
    const label = str(r.policyNumber, 60) ?? str(r.carrier ?? r.company ?? r.insurer, 60) ?? "(policy)";
    let eqRef: number | null = null;
    if (r.equipmentId != null && r.equipmentId !== "" && r.equipmentId !== "all") {
      eqRef = resolveUnitRef(r.equipmentId, r._unitNumber);
      if (eqRef == null) {
        skipped.push({ section: "Insurance", label, reason: "Referenced unit was not imported." });
        continue;
      }
    }
    const rawCov = typeof (r.coverageType ?? r.policyType) === "string"
      ? String(r.coverageType ?? r.policyType).trim().toLowerCase()
      : "custom";
    const coverageType: CoverageTypeKey = isCoverageType(rawCov) ? rawCov : "custom";
    const scope = eqRef == null ? "fleet" : equipment[eqRef].type;
    if (!INSURANCE_DEFINITIONS[coverageType].allowedScope.includes(scope)) {
      skipped.push({ section: "Insurance", label, reason: `${INSURANCE_DEFINITIONS[coverageType].label} does not match ${scope} scope.` });
      continue;
    }
    const expirationDate = dateOrNull(r.expirationDate);
    if (!expirationDate) {
      skipped.push({ section: "Insurance", label, reason: "Missing valid expiration date." });
      continue;
    }
    let effectiveDate = dateOrNull(r.effectiveDate);
    if (effectiveDate && effectiveDate > expirationDate) effectiveDate = null;
    const carrier = str(r.carrier ?? r.company ?? r.insurer, 120);
    const policyNumber = str(r.policyNumber, 80);
    if (!carrier || !policyNumber) {
      skipped.push({ section: "Insurance", label, reason: "Missing carrier or policy number." });
      continue;
    }

    const refIndex = insurancePolicies.length;
    insurancePolicies.push({
      refIndex,
      equipmentRefIndex: eqRef,
      coverageType,
      carrier,
      policyNumber,
      broker: str(r.broker, 120),
      coverageLimit: nonNegMoney(r.coverageLimit),
      deductible: nonNegMoney(r.deductible),
      annualPremium: nonNegMoney(r.annualPremium ?? r.premium),
      effectiveDate,
      expirationDate,
      notes: str(r.notes, 2000),
    });
    const doc = extractPhoto(r.documentImage);
    if (doc) photos.push({ kind: "insurance_document", refIndex, dataUrl: doc });
  }

  return {
    ok: true,
    equipment,
    schedules,
    serviceRecords,
    fuelStops,
    permits,
    insurancePolicies,
    photos,
    counts: {
      equipment: equipment.length,
      schedules: schedules.length,
      serviceRecords: serviceRecords.length,
      fuelStops: fuelStops.length,
      permits: permits.length,
      insurancePolicies: insurancePolicies.length,
      photos: photos.length,
    },
    categoryMappings: Array.from(categoryMapCounts.values()),
    skipped,
    droppedSettings,
  };
}
