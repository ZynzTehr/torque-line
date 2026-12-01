import pkg from "../../package.json";

/** Single source for product naming and version. Rename the product here. */
export const BRAND = {
  name: "Torqueline",
  version: pkg.version,
  tagline: "Preventive maintenance and diagnostics for small fleets",
  description:
    "Dual-trigger PM schedules, photo meter readings, and AI-assisted diagnostics for owner-operators and fleets of 5 to 25 trucks.",
} as const;
