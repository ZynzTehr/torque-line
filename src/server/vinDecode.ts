const VPIC_BASE = "https://vpic.nhtsa.dot.gov/api/vehicles/DecodeVinValues";

export interface DecodedVin {
  year: string | null;
  make: string | null;
  model: string | null;
  engineSize: string | null;
}

export type VinDecodeResult =
  | { ok: true; data: DecodedVin }
  | { ok: false; code: "invalid" | "decode-failed"; message: string };

function cleanValue(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed || /^not applicable$/i.test(trimmed) || /^n\/?a$/i.test(trimmed)) return null;
  return trimmed;
}

function titleCaseMake(make: string): string {
  if (make.length <= 3 || make !== make.toUpperCase()) return make;
  return make
    .toLowerCase()
    .replace(/\b[a-z]/g, (c) => c.toUpperCase());
}

/** Parse one NHTSA vPIC DecodeVinValues result object into Torqueline's vehicle fields. */
export function parseVpicResult(row: Record<string, unknown> | undefined | null): DecodedVin | null {
  if (!row || typeof row !== "object") return null;
  const rawYear = cleanValue(row.ModelYear);
  const year = rawYear && /^\d{4}$/.test(rawYear) ? rawYear : null;
  const rawMake = cleanValue(row.Make);
  const make = rawMake ? titleCaseMake(rawMake).slice(0, 60) : null;
  const model = cleanValue(row.Model)?.slice(0, 60) ?? null;

  const engMfr = cleanValue(row.EngineManufacturer);
  const engModel = cleanValue(row.EngineModel);
  const dispRaw = cleanValue(row.DisplacementL);
  const dispNum = dispRaw ? Number(dispRaw) : NaN;
  const disp = Number.isFinite(dispNum) && dispNum > 0 ? `${Number(dispNum.toFixed(1))}L` : null;

  const engineParts: string[] = [];
  if (engMfr) engineParts.push(engMfr);
  if (engModel && (!engMfr || !engModel.toLowerCase().includes(engMfr.toLowerCase()))) {
    engineParts.push(engModel);
  } else if (engModel && engMfr) {
    engineParts[0] = engModel;
  }
  if (disp && !engineParts.some((p) => p.toLowerCase().includes(disp.toLowerCase()))) {
    engineParts.push(disp);
  }
  const engineSize = engineParts.length ? engineParts.join(" ").slice(0, 60) : null;

  if (!year && !make && !model && !engineSize) return null;
  return { year, make, model, engineSize };
}

/** Validate a 17-character VIN and decode it via the free NHTSA vPIC API. */
export async function decodeVin(
  rawVin: string,
  fetchFn: typeof fetch = fetch,
): Promise<VinDecodeResult> {
  const clean = rawVin.trim().toUpperCase().replace(/[\s-]/g, "");
  if (clean.length !== 17 || !/^[A-Z0-9]{17}$/.test(clean)) {
    return { ok: false, code: "invalid", message: "VIN must be 17 characters." };
  }
  try {
    const res = await fetchFn(`${VPIC_BASE}/${encodeURIComponent(clean)}?format=json`, {
      method: "GET",
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) {
      return { ok: false, code: "decode-failed", message: "Decode failed. Enter vehicle details manually." };
    }
    const payload = (await res.json()) as { Results?: Record<string, unknown>[] };
    const decoded = parseVpicResult(payload?.Results?.[0]);
    if (!decoded) {
      return { ok: false, code: "decode-failed", message: "Decode failed. No vehicle details were found for that VIN." };
    }
    return { ok: true, data: decoded };
  } catch {
    return { ok: false, code: "decode-failed", message: "Decode failed. Check your connection or enter details manually." };
  }
}
