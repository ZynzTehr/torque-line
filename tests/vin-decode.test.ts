import { describe, expect, it, vi } from "vitest";
import { decodeVin, parseVpicResult } from "@/server/vinDecode";

describe("decodeVin", () => {
  it("rejects VINs that are not 17 alphanumeric characters", async () => {
    const fetcher = vi.fn();
    const short = await decodeVin("1FUJGLDR0CLBP12", fetcher as unknown as typeof fetch);
    expect(short).toEqual({ ok: false, code: "invalid", message: "VIN must be 17 characters." });
    expect(fetcher).not.toHaveBeenCalled();

    const symbols = await decodeVin("1FUJGLDR0CLBP12!@", fetcher as unknown as typeof fetch);
    expect(symbols.ok).toBe(false);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("parses year, make, model, and engine from NHTSA vPIC results", async () => {
    const fetcher = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        Results: [{
          ModelYear: "2022",
          Make: "FREIGHTLINER",
          Model: "Cascadia",
          EngineManufacturer: "Detroit",
          EngineModel: "DD15",
          DisplacementL: "14.80",
        }],
      }),
    });
    const res = await decodeVin("3akjhhdr5nsna1234", fetcher as unknown as typeof fetch);
    expect(res).toEqual({
      ok: true,
      data: {
        year: "2022",
        make: "Freightliner",
        model: "Cascadia",
        engineSize: "Detroit DD15 14.8L",
      },
    });
    expect(fetcher).toHaveBeenCalledWith(
      "https://vpic.nhtsa.dot.gov/api/vehicles/DecodeVinValues/3AKJHHDR5NSNA1234?format=json",
      expect.objectContaining({ method: "GET" }),
    );
  });

  it("returns decode-failed when vPIC returns only Not Applicable values or errors", async () => {
    expect(parseVpicResult({ ModelYear: "", Make: "Not Applicable", Model: "" })).toBeNull();

    const badStatus = vi.fn().mockResolvedValue({ ok: false, status: 503 });
    expect((await decodeVin("3AKJHHDR5NSNA1234", badStatus as unknown as typeof fetch)).ok).toBe(false);

    const netErr = vi.fn().mockRejectedValue(new Error("timeout"));
    const failed = await decodeVin("3AKJHHDR5NSNA1234", netErr as unknown as typeof fetch);
    expect(failed.ok).toBe(false);
    if (!failed.ok) expect(failed.code).toBe("decode-failed");
  });
});
