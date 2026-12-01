import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { NETWORK_ERROR, PHOTO_READ_ERROR } from "@/components/ui/useAction";

const read = (rel: string) => readFileSync(resolve(process.cwd(), rel), "utf8");

describe("Step 1 form bug fixes", () => {
  it("allows textareas to grow with content and drops dead .textarea-measure CSS", () => {
    const css = read("src/app/torqueline.css");
    expect(css).toContain("field-sizing: content;");
    expect(css).not.toContain("textarea-measure");
    expect(css).not.toContain("height: calc(1.5em + 1rem + 2px);");
  });

  it("makes .modal-body the scroll container instead of .modal", () => {
    const css = read("src/app/torqueline.css");
    const sheet = read("src/components/ui/Sheet.tsx");
    expect(css).toMatch(/\.modal\s*\{[^}]*display:\s*flex;[^}]*flex-direction:\s*column;[^}]*overflow:\s*hidden;/s);
    expect(css).toMatch(/\.modal-body\s*\{[^}]*min-height:\s*0;[^}]*overflow-y:\s*auto;/s);
    expect(sheet).toContain("useDragControls");
    expect(sheet).toContain("dragListener={false}");
  });

  it("does not force phone camera capture on photo inputs", () => {
    expect(read("src/components/fleet/PhotoButton.tsx")).not.toContain("capture=");
    expect(read("src/components/diagnostics/NewDiagnosisForm.tsx")).not.toContain("capture=");
  });

  it("defines clear fallback messages for undecodable photos and dropped requests", () => {
    expect(PHOTO_READ_ERROR).toBe("That photo couldn't be read. Try a JPEG, or enter it manually.");
    expect(NETWORK_ERROR).toContain("Check your connection");
  });
});
