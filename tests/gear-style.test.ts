import { describe, expect, it } from "vitest";
import { GEAR_BOOT_SCRIPT, THEME_BOOT_SCRIPT } from "@/components/shell/bootScripts";

/** Runs a boot script the way the browser does, against a fake document and storage. */
function runBoot(script: string, saved: Record<string, string>) {
  const attrs: Record<string, string> = {};
  const document = { documentElement: { setAttribute: (k: string, v: string) => { attrs[k] = v; } } };
  const localStorage = { getItem: (k: string) => saved[k] ?? null };
  new Function("document", "localStorage", script)(document, localStorage);
  return attrs;
}

describe("pre-paint boot scripts", () => {
  it("applies a saved gear finish before paint", () => {
    expect(runBoot(GEAR_BOOT_SCRIPT, { torqueline_gear_style: "amber" })["data-gear-style"]).toBe("amber");
    expect(runBoot(GEAR_BOOT_SCRIPT, { torqueline_gear_style: "stealth" })["data-gear-style"]).toBe("stealth");
  });

  it("ignores missing or unknown gear finishes, leaving the default cyan", () => {
    expect(runBoot(GEAR_BOOT_SCRIPT, {})["data-gear-style"]).toBeUndefined();
    expect(runBoot(GEAR_BOOT_SCRIPT, { torqueline_gear_style: "pink" })["data-gear-style"]).toBeUndefined();
  });

  it("applies a saved light or dark theme before paint and ignores unknown values", () => {
    expect(runBoot(THEME_BOOT_SCRIPT, { torqueline_theme: "light" })["data-theme"]).toBe("light");
    expect(runBoot(THEME_BOOT_SCRIPT, { torqueline_theme: "dark" })["data-theme"]).toBe("dark");
    expect(runBoot(THEME_BOOT_SCRIPT, { torqueline_theme: "system" })["data-theme"]).toBeUndefined();
    expect(runBoot(THEME_BOOT_SCRIPT, {})["data-theme"]).toBeUndefined();
  });
});
