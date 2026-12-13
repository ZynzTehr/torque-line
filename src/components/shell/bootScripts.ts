export const THEME_STORAGE_KEY = "torqueline_theme";

/** Runs before paint (see layout.tsx) so the saved theme never flashes. */
export const THEME_BOOT_SCRIPT = `try{var t=localStorage.getItem("${THEME_STORAGE_KEY}");if(t==="dark"||t==="light")document.documentElement.setAttribute("data-theme",t)}catch(e){}`;

/** The four gear finishes from the original app; the CSS keys off html[data-gear-style]. */
export const GEAR_STYLES = [
  { value: "blueprint", label: "Cyan" },
  { value: "steel", label: "Steel" },
  { value: "amber", label: "Amber" },
  { value: "stealth", label: "Stealth" },
] as const;

export type GearStyle = (typeof GEAR_STYLES)[number]["value"];
export const GEAR_STYLE_STORAGE_KEY = "torqueline_gear_style";
export const GEAR_STYLE_VALUES: readonly string[] = GEAR_STYLES.map((s) => s.value);

/** Runs before paint (see layout.tsx) so the saved gear finish never flashes. */
export const GEAR_BOOT_SCRIPT = `try{var g=localStorage.getItem("${GEAR_STYLE_STORAGE_KEY}");if(${JSON.stringify(GEAR_STYLE_VALUES)}.indexOf(g)>=0)document.documentElement.setAttribute("data-gear-style",g)}catch(e){}`;
