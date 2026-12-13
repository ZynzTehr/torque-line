import { asc, eq } from "drizzle-orm";
import { Zip, ZipDeflate, ZipPassThrough } from "fflate";
import * as schema from "@/db/schema";
import { csv, dateInZone, money, photoName, uniqueNames } from "@/domain/exportFormat";
import type { AppDb } from "./fleetStore";
import type { ObjectStore } from "./objectStore";

/** Bump when fleet.json changes shape in a way a reader would notice. */
export const EXPORT_FORMAT_VERSION = 2;

const iso = (d: Date | null) => (d ? d.toISOString() : null);
const byUnitNumber = new Intl.Collator("en", { numeric: true, sensitivity: "base" }).compare;

/**
 * Every row the fleet owns, read up front so a database error fails the request before any bytes are sent.
 * One read-only snapshot: a fuel stop saved mid-export is in every table or in none.
 */
async function loadFleet(db: AppDb, fleetId: string) {
  const s = schema;
  const [[fleet], units, readings, schedules, records, stops, lines, sessions, causes, turns, permits, policies, attachments] = await db.transaction((tx) => Promise.all([
    tx.select().from(s.fleets).where(eq(s.fleets.id, fleetId)),
    tx.select().from(s.equipment).where(eq(s.equipment.fleetId, fleetId)),
    tx.select().from(s.readings).where(eq(s.readings.fleetId, fleetId)).orderBy(asc(s.readings.observedAt), asc(s.readings.createdAt)),
    tx.select().from(s.maintenanceSchedules).where(eq(s.maintenanceSchedules.fleetId, fleetId)).orderBy(asc(s.maintenanceSchedules.createdAt)),
    tx.select().from(s.serviceRecords).where(eq(s.serviceRecords.fleetId, fleetId)).orderBy(asc(s.serviceRecords.date), asc(s.serviceRecords.createdAt)),
    tx.select().from(s.fuelStops).where(eq(s.fuelStops.fleetId, fleetId)).orderBy(asc(s.fuelStops.date), asc(s.fuelStops.createdAt)),
    tx.select().from(s.fuelLines).where(eq(s.fuelLines.fleetId, fleetId)).orderBy(asc(s.fuelLines.product)),
    tx.select().from(s.diagnosticSessions).where(eq(s.diagnosticSessions.fleetId, fleetId)).orderBy(asc(s.diagnosticSessions.createdAt)),
    tx.select().from(s.diagnosticCauses).where(eq(s.diagnosticCauses.fleetId, fleetId)).orderBy(asc(s.diagnosticCauses.rank)),
    tx.select().from(s.diagnosticTurns).where(eq(s.diagnosticTurns.fleetId, fleetId)).orderBy(asc(s.diagnosticTurns.seq)),
    tx.select().from(s.permits).where(eq(s.permits.fleetId, fleetId)).orderBy(asc(s.permits.createdAt)),
    tx.select().from(s.insurancePolicies).where(eq(s.insurancePolicies.fleetId, fleetId)).orderBy(asc(s.insurancePolicies.createdAt)),
    tx.select().from(s.attachments).where(eq(s.attachments.fleetId, fleetId)).orderBy(asc(s.attachments.createdAt), asc(s.attachments.id)),
  ]), { isolationLevel: "repeatable read", accessMode: "read only" });
  if (!fleet) throw new Error("Export requested for a fleet that does not exist");
  units.sort((x, y) => Number(!!x.archivedAt) - Number(!!y.archivedAt) || byUnitNumber(x.unitNumber, y.unitNumber));
  return { fleet, units, readings, schedules, records, stops, lines, sessions, causes, turns, permits, policies, attachments };
}

type Loaded = Awaited<ReturnType<typeof loadFleet>>;
type Photo = { path: string; attachment: Loaded["attachments"][number] };

function groupBy<T>(items: readonly T[], keyOf: (item: T) => string): Map<string, T[]> {
  const map = new Map<string, T[]>();
  for (const item of items) {
    const key = keyOf(item);
    const list = map.get(key);
    if (list) list.push(item);
    else map.set(key, [item]);
  }
  return map;
}

/** A readable, unique receipts/ path for every attachment row, named after the record it belongs to. */
function namePhotos(d: Loaded): Photo[] {
  const unitNo = new Map(d.units.map((u) => [u.id, u.unitNumber]));
  const records = new Map(d.records.map((r) => [r.id, r]));
  const stops = new Map(d.stops.map((s) => [s.id, s]));
  const linesByStop = groupBy(d.lines, (l) => l.stopId);
  const sessions = new Map(d.sessions.map((s) => [s.id, s]));
  const permits = new Map(d.permits.map((p) => [p.id, p]));
  const policies = new Map(d.policies.map((p) => [p.id, p]));
  const names = d.attachments.map((a) => {
    const base = { contentType: a.contentType };
    switch (a.kind) {
      case "service_receipt": {
        const r = records.get(a.parentId);
        return photoName({ ...base, date: r?.date ?? "", units: r ? [unitNo.get(r.equipmentId) ?? ""] : [], label: r?.serviceType ?? "service" });
      }
      case "fuel_receipt": {
        const s = stops.get(a.parentId);
        const units = [...new Set((linesByStop.get(a.parentId) ?? []).map((l) => unitNo.get(l.equipmentId) ?? ""))];
        return photoName({ ...base, date: s?.date ?? "", units, label: `fuel ${s?.station ?? ""}` });
      }
      case "diagnostic_photo": {
        const s = sessions.get(a.parentId);
        return photoName({ ...base, date: s ? dateInZone(s.createdAt, d.fleet.timezone) : "", units: s ? [unitNo.get(s.equipmentId) ?? ""] : [],
          label: `diagnosis ${(s?.symptom ?? "").slice(0, 40)}` });
      }
      case "permit_document": {
        const p = permits.get(a.parentId);
        return photoName({ ...base, date: p?.issueDate ?? p?.expirationDate ?? "", units: p ? [unitNo.get(p.equipmentId) ?? ""] : [],
          label: `permit ${p?.permitType ?? ""}` });
      }
      case "insurance_document": {
        const p = policies.get(a.parentId);
        return photoName({ ...base, date: p?.effectiveDate ?? p?.expirationDate ?? "",
          units: p?.equipmentId ? [unitNo.get(p.equipmentId) ?? ""] : ["fleet"],
          label: `insurance ${p?.coverageType ?? ""}` });
      }
      case "unit_photo": {
        const num = unitNo.get(a.parentId);
        return photoName({ ...base, date: "", units: num ? [num] : [], label: "unit photo" });
      }
      default: {
        const _exhaustive: never = a.kind;
        throw new Error(`Unhandled attachment kind: ${String(_exhaustive)}`);
      }
    }
  });
  return uniqueNames(names).map((name, i) => ({ path: `receipts/${name}`, attachment: d.attachments[i] }));
}

/** Photos that are not in the zip, by reason; each is a receipts/ path. */
type LeftOut = { missing: string[]; unreadable: string[]; skipped: string[] };

/** The CSVs and fleet.json, referencing only the photos that actually made it into the zip. */
function dataFiles(d: Loaded, all: Photo[], included: Photo[], out: LeftOut, exportedAt: Date): [string, string][] {
  const unitNo = new Map(d.units.map((u) => [u.id, u.unitNumber]));
  const scheduleName = new Map(d.schedules.map((s) => [s.id, s.name]));
  const photosOf = new Map<string, string[]>();
  for (const p of included) {
    const list = photosOf.get(p.attachment.parentId);
    if (list) list.push(p.path);
    else photosOf.set(p.attachment.parentId, [p.path]);
  }
  const inZip = new Set(included);
  const photos = (id: string) => photosOf.get(id) ?? [];
  const linesByStop = groupBy(d.lines, (l) => l.stopId);
  const causesBySession = groupBy(d.causes, (c) => c.sessionId);
  const turnsBySession = groupBy(d.turns, (t) => t.sessionId);
  const linesOf = (stopId: string) => linesByStop.get(stopId) ?? [];
  const causesOf = (sessionId: string) => causesBySession.get(sessionId) ?? [];
  const turnsOf = (sessionId: string) => turnsBySession.get(sessionId) ?? [];

  const units = csv(
    ["unit_id", "unit_number", "type", "year", "make", "model", "engine", "vin", "odometer", "hours", "reading_updated_at", "notes", "status", "removed_at", "created_at"],
    d.units.map((u) => [u.id, u.unitNumber, u.type, u.year, u.make, u.model, u.engineSize, u.vin, u.currentMileage, u.currentHours,
      iso(u.readingUpdatedAt), u.notes, u.archivedAt ? "removed" : "active", iso(u.archivedAt), iso(u.createdAt)]),
  );
  const service = csv(
    ["record_id", "date", "unit_id", "unit_number", "service_type", "schedule_item_id", "schedule_item", "odometer", "hours", "cost", "shop", "notes", "receipt_files", "created_at"],
    d.records.map((r) => [r.id, r.date, r.equipmentId, unitNo.get(r.equipmentId), r.serviceType, r.scheduleId, r.scheduleId ? scheduleName.get(r.scheduleId) : null,
      r.mileage, r.hours, money(r.cost), r.shop, r.notes, photos(r.id).join("; "), iso(r.createdAt)]),
  );
  const fuel = csv(
    ["stop_id", "date", "station", "stop_total", "stop_notes", "line_id", "unit_id", "unit_number", "product", "gallons", "price_per_gallon", "subtotal", "odometer", "hours", "receipt_files"],
    d.stops.flatMap((s) => {
      const stop = [s.id, s.date, s.station, money(s.total), s.notes];
      const files = photos(s.id).join("; ");
      const lines = linesOf(s.id);
      if (!lines.length) return [[...stop, null, null, null, null, null, null, null, null, null, files]];
      return lines.map((l) => [...stop, l.id, l.equipmentId, unitNo.get(l.equipmentId), l.product, money(l.gallons, 3), money(l.pricePerGallon, 3),
        money(l.subtotal), l.odometer, l.hours, files]);
    }),
  );
  const readings = csv(
    ["reading_id", "observed_at", "unit_id", "unit_number", "meter", "value", "source", "confirmed_lower", "note", "created_at"],
    d.readings.map((r) => [r.id, iso(r.observedAt), r.equipmentId, unitNo.get(r.equipmentId), r.kind, r.value, r.source, r.confirmedLower, r.note, iso(r.createdAt)]),
  );
  const schedule = csv(
    ["item_id", "unit_id", "unit_number", "name", "category", "description", "every_miles", "every_days", "last_service_date", "last_service_odometer",
      "last_service_hours", "enabled", "source", "source_detail"],
    d.schedules.map((s) => [s.id, s.equipmentId, unitNo.get(s.equipmentId), s.name, s.category, s.description, s.mileageInterval, s.timeIntervalDays,
      s.lastServiceDate, s.lastServiceMileage, s.lastServiceHours, s.enabled, s.source, s.sourceDetail]),
  );
  const diagnostics = csv(
    ["session_id", "created_at", "unit_id", "unit_number", "symptom", "status", "resolution_note", "service_record_id", "photo_files"],
    d.sessions.map((s) => [s.id, iso(s.createdAt), s.equipmentId, unitNo.get(s.equipmentId), s.symptom, s.status, s.resolutionNote, s.serviceRecordId, photos(s.id).join("; ")]),
  );
  const causes = csv(
    ["cause_id", "session_id", "rank", "name", "likelihood", "why", "how_to_check", "cost_tier", "safety_critical", "needs_shop", "tried", "ruled_out"],
    d.causes.map((c) => [c.id, c.sessionId, c.rank, c.name, c.likelihood, c.why, c.howToCheck, c.costTier, c.safetyCritical, c.needsShop, c.tried, c.ruledOut]),
  );
  const permitsCsv = csv(
    ["permit_id", "unit_id", "unit_number", "permit_type", "permit_number", "jurisdiction", "issue_date", "expiration_date", "permanent", "fee", "notes", "renewed_from_id", "document_files", "created_at"],
    d.permits.map((p) => [p.id, p.equipmentId, unitNo.get(p.equipmentId), p.permitType, p.permitNumber, p.jurisdiction, p.issueDate, p.expirationDate,
      p.permanent, money(p.fee), p.notes, p.renewedFromId, photos(p.id).join("; "), iso(p.createdAt)]),
  );
  const insuranceCsv = csv(
    ["policy_id", "unit_id", "unit_number", "scope", "coverage_type", "carrier", "policy_number", "broker", "coverage_limit", "deductible", "annual_premium", "effective_date", "expiration_date", "notes", "renewed_from_id", "document_files", "created_at"],
    d.policies.map((p) => [p.id, p.equipmentId, p.equipmentId ? unitNo.get(p.equipmentId) : null, p.equipmentId ? "unit" : "fleet", p.coverageType,
      p.carrier, p.policyNumber, p.broker, money(p.coverageLimit), money(p.deductible), money(p.annualPremium), p.effectiveDate, p.expirationDate,
      p.notes, p.renewedFromId, photos(p.id).join("; "), iso(p.createdAt)]),
  );

  const json = {
    formatVersion: EXPORT_FORMAT_VERSION,
    exportedAt: exportedAt.toISOString(),
    conventions: "Timestamps are ISO 8601 UTC; dates are YYYY-MM-DD. Money and gallons are decimal strings. Photo paths are relative to this file. " +
      "missingFiles are photos whose file is gone from storage; unreadableFiles are photos storage would not return this time, so exporting again may include them; " +
      "skippedFiles are photos left out because the export reached its time or size limit. They are all still in your account.",
    fleet: { id: d.fleet.id, name: d.fleet.name, timezone: d.fleet.timezone, createdAt: iso(d.fleet.createdAt) },
    units: d.units.map((u) => ({
      id: u.id, unitNumber: u.unitNumber, type: u.type, year: u.year, make: u.make, model: u.model, engine: u.engineSize, vin: u.vin,
      odometer: u.currentMileage, hours: u.currentHours, readingUpdatedAt: iso(u.readingUpdatedAt), notes: u.notes,
      photoFiles: photos(u.id), removedAt: iso(u.archivedAt), createdAt: iso(u.createdAt), updatedAt: iso(u.updatedAt),
    })),
    readings: d.readings.map((r) => ({
      id: r.id, unitId: r.equipmentId, meter: r.kind, value: r.value, observedAt: iso(r.observedAt), source: r.source,
      confirmedLower: r.confirmedLower, note: r.note, createdAt: iso(r.createdAt),
    })),
    scheduleItems: d.schedules.map((s) => ({
      id: s.id, unitId: s.equipmentId, name: s.name, category: s.category, description: s.description, everyMiles: s.mileageInterval,
      everyDays: s.timeIntervalDays, lastServiceDate: s.lastServiceDate, lastServiceOdometer: s.lastServiceMileage, lastServiceHours: s.lastServiceHours,
      enabled: s.enabled, source: s.source, sourceDetail: s.sourceDetail, createdAt: iso(s.createdAt), updatedAt: iso(s.updatedAt),
    })),
    serviceRecords: d.records.map((r) => ({
      id: r.id, unitId: r.equipmentId, date: r.date, serviceType: r.serviceType, scheduleItemId: r.scheduleId, odometer: r.mileage, hours: r.hours,
      cost: money(r.cost), shop: r.shop, notes: r.notes, receiptFiles: photos(r.id), createdAt: iso(r.createdAt), updatedAt: iso(r.updatedAt),
    })),
    fuelStops: d.stops.map((s) => ({
      id: s.id, date: s.date, station: s.station, total: money(s.total), notes: s.notes, receiptFiles: photos(s.id),
      lines: linesOf(s.id).map((l) => ({
        id: l.id, unitId: l.equipmentId, product: l.product, gallons: money(l.gallons, 3), pricePerGallon: money(l.pricePerGallon, 3),
        subtotal: money(l.subtotal), odometer: l.odometer, hours: l.hours,
      })),
      createdAt: iso(s.createdAt), updatedAt: iso(s.updatedAt),
    })),
    permits: d.permits.map((p) => ({
      id: p.id, unitId: p.equipmentId, permitType: p.permitType, permitNumber: p.permitNumber, jurisdiction: p.jurisdiction,
      issueDate: p.issueDate, expirationDate: p.expirationDate, permanent: p.permanent, fee: money(p.fee), notes: p.notes,
      renewedFromId: p.renewedFromId, documentFiles: photos(p.id), createdAt: iso(p.createdAt), updatedAt: iso(p.updatedAt),
    })),
    insurancePolicies: d.policies.map((p) => ({
      id: p.id, unitId: p.equipmentId, coverageType: p.coverageType, carrier: p.carrier, policyNumber: p.policyNumber, broker: p.broker,
      coverageLimit: money(p.coverageLimit), deductible: money(p.deductible), annualPremium: money(p.annualPremium),
      effectiveDate: p.effectiveDate, expirationDate: p.expirationDate, notes: p.notes, renewedFromId: p.renewedFromId,
      documentFiles: photos(p.id), createdAt: iso(p.createdAt), updatedAt: iso(p.updatedAt),
    })),
    diagnostics: d.sessions.map((s) => ({
      id: s.id, unitId: s.equipmentId, symptom: s.symptom, status: s.status, resolutionNote: s.resolutionNote, serviceRecordId: s.serviceRecordId,
      photoFiles: photos(s.id), createdAt: iso(s.createdAt), updatedAt: iso(s.updatedAt),
      causes: causesOf(s.id).map((c) => ({
        id: c.id, rank: c.rank, name: c.name, likelihood: c.likelihood, why: c.why, howToCheck: c.howToCheck, costTier: c.costTier,
        safetyCritical: c.safetyCritical, needsShop: c.needsShop, tried: c.tried, ruledOut: c.ruledOut, createdAt: iso(c.createdAt), updatedAt: iso(c.updatedAt),
      })),
      conversation: turnsOf(s.id).map((t) => ({ seq: t.seq, role: t.role, content: t.content, createdAt: iso(t.createdAt) })),
    })),
    photos: all.map((p) => ({
      file: p.path, inZip: inZip.has(p), kind: p.attachment.kind, recordId: p.attachment.parentId, contentType: p.attachment.contentType,
      byteSize: p.attachment.byteSize, uploadedAt: iso(p.attachment.createdAt),
    })),
    missingFiles: out.missing,
    unreadableFiles: out.unreadable,
    skippedFiles: out.skipped,
  };

  return [
    ["units.csv", units], ["service-records.csv", service], ["fuel.csv", fuel], ["readings.csv", readings], ["schedule.csv", schedule],
    ["permits.csv", permitsCsv], ["insurance.csv", insuranceCsv],
    ["diagnostics.csv", diagnostics], ["diagnostic-causes.csv", causes], ["fleet.json", JSON.stringify(json, null, 2)],
  ];
}

/** What one export did, for the operator's log. Counts and error codes only: no keys, names or file paths. */
export interface ExportSummary {
  photos: number; missing: number; unreadable: number; skipped: number; errors: string[]; bytes: number; ms: number; cancelled: boolean;
}

export interface ExportOptions {
  /** The export's timestamp, in fleet.json and on every zip entry. */
  now?: Date;
  onDone?: (summary: ExportSummary) => void;
  /** Per try. A photo storage doesn't return in time is tried once more, then listed as unreadable. */
  photoTimeoutMs?: number;
  /** Time after which the remaining photos are skipped, so the zip and fleet.json finish before the function's limit. */
  photoBudgetMs?: number;
  /** Photo bytes after which the rest are skipped: fflate writes no Zip64, so the archive must stay under 4 GB. */
  maxPhotoBytes?: number;
}

/** Photos fetched ahead of the client's reads, so storage latency overlaps the download. Bounds memory to a few photos. */
const PREFETCH = 4;
type Fetched = { bytes: Uint8Array | null; error?: string };

const errorCode = (error: unknown) => {
  const e = error as { name?: string; code?: string } | null;
  return `${e?.name ?? typeof error}${e?.code ? ` (${e.code})` : ""}`;
};

/**
 * One photo's bytes, null when the object is gone, or an error code after a second failed try. Never rejects.
 * A try that runs past the timeout or is cancelled is aborted immediately so stalled GETs never leak work.
 */
async function fetchPhoto(store: ObjectStore, photo: Photo, timeoutMs: number, cancelSignal: AbortSignal): Promise<Fetched> {
  for (let attempt = 1; ; attempt++) {
    if (cancelSignal.aborted) return { bytes: null, error: "AbortError" };
    const attemptAbort = new AbortController();
    const signal = AbortSignal.any([cancelSignal, attemptAbort.signal]);
    let timer: ReturnType<typeof setTimeout> | undefined;
    let onCancel: (() => void) | undefined;
    const interrupted = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        const error = Object.assign(new Error("Storage did not answer in time"), { name: "TimeoutError" });
        attemptAbort.abort(error);
        reject(error);
      }, timeoutMs);
      onCancel = () => {
        reject(Object.assign(new Error("Export cancelled"), { name: "AbortError" }));
      };
      if (cancelSignal.aborted) onCancel();
      else cancelSignal.addEventListener("abort", onCancel, { once: true });
    });
    // Avoid unhandled rejections on whichever promise loses the race.
    interrupted.catch(() => undefined);
    try {
      const getPromise = store.get(photo.attachment.storageKey, { signal });
      getPromise.catch(() => undefined);
      const object = await Promise.race([getPromise, interrupted]);
      return { bytes: object?.bytes ?? null };
    } catch (error) {
      if (cancelSignal.aborted) return { bytes: null, error: "AbortError" };
      if (attempt >= 2) return { bytes: null, error: errorCode(error) };
    } finally {
      clearTimeout(timer);
      if (onCancel) cancelSignal.removeEventListener("abort", onCancel);
    }
  }
}

/**
 * The fleet's whole history as a zip stream: receipts/ first (a few photos fetched ahead, pulled only as fast
 * as the client reads), then the CSVs and fleet.json. A photo whose object is gone from the bucket is listed in
 * fleet.json `missingFiles`, one storage would not return in `unreadableFiles`, and one left out at the time or
 * size limit in `skippedFiles`; none of them is referenced by a CSV, and none stops the rest of the export.
 */
export async function exportFleet(db: AppDb, store: ObjectStore, fleetId: string, {
  now = new Date(), onDone, photoTimeoutMs = 20_000, photoBudgetMs = 240_000, maxPhotoBytes = 3_500_000_000,
}: ExportOptions = {}): Promise<ReadableStream<Uint8Array>> {
  const started = Date.now();
  const loaded = await loadFleet(db, fleetId);
  const photos = namePhotos(loaded);
  const included: Photo[] = [];
  const out: LeftOut = { missing: [], unreadable: [], skipped: [] };
  const errors: string[] = [];
  const streamAbort = new AbortController();
  const ahead: { photo: Photo; abort: AbortController; fetched: Promise<Fetched> }[] = [];
  let next = 0;
  let photoBytes = 0;
  let bytes = 0;
  let finished = false;
  let zip: Zip;
  const fill = () => {
    while (!streamAbort.signal.aborted && ahead.length < PREFETCH && next < photos.length) {
      const photo = photos[next++];
      const abort = new AbortController();
      const cancelSignal = AbortSignal.any([streamAbort.signal, abort.signal]);
      ahead.push({ photo, abort, fetched: fetchPhoto(store, photo, photoTimeoutMs, cancelSignal) });
    }
  };
  const skipRest = () => {
    for (const item of ahead.splice(0)) {
      item.abort.abort();
      out.skipped.push(item.photo.path);
    }
    out.skipped.push(...photos.slice(next).map((p) => p.path));
    next = photos.length;
  };
  const done = (cancelled: boolean) => {
    if (finished) return;
    finished = true;
    onDone?.({
      photos: included.length, missing: out.missing.length, unreadable: out.unreadable.length, skipped: out.skipped.length,
      errors, bytes, ms: Date.now() - started, cancelled,
    });
  };

  return new ReadableStream<Uint8Array>({
    start(controller) {
      zip = new Zip((error, chunk, final) => {
        if (error) return controller.error(error);
        bytes += chunk.byteLength;
        controller.enqueue(chunk);
        if (final) { controller.close(); done(false); }
      });
    },
    async pull() {
      // Each pull must enqueue something, or the stream stalls: skip past photos that aren't added in one call.
      for (;;) {
        if (streamAbort.signal.aborted) return;
        if (Date.now() - started >= photoBudgetMs) skipRest();
        fill();
        const head = ahead.shift();
        if (!head) break;
        const { photo } = head;
        const { bytes: body, error } = await head.fetched;
        if (streamAbort.signal.aborted) return;
        fill();
        if (error) { out.unreadable.push(photo.path); errors.push(error); continue; }
        if (!body) { out.missing.push(photo.path); continue; }
        if (photoBytes + body.byteLength > maxPhotoBytes) { out.skipped.push(photo.path); continue; }
        photoBytes += body.byteLength;
        const entry = new ZipPassThrough(photo.path); // photos are already compressed
        entry.mtime = now;
        zip.add(entry);
        entry.push(body, true);
        included.push(photo);
        return;
      }
      if (streamAbort.signal.aborted) return;
      const encoder = new TextEncoder();
      for (const [name, body] of dataFiles(loaded, photos, included, out, now)) {
        const entry = new ZipDeflate(name, { level: 6 });
        entry.mtime = now;
        zip.add(entry);
        entry.push(encoder.encode(body), true);
      }
      zip.end();
    },
    cancel() {
      streamAbort.abort();
      for (const item of ahead.splice(0)) item.abort.abort();
      done(true);
    },
  });
}
