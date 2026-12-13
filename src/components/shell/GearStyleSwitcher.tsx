"use client";

import { useEffect, useState } from "react";
import { GEAR_STYLES, GEAR_STYLE_STORAGE_KEY, GEAR_STYLE_VALUES, type GearStyle } from "./bootScripts";

export function GearStyleSwitcher() {
  const [style, setStyle] = useState<GearStyle>("blueprint");
  useEffect(() => {
    try {
      const saved = localStorage.getItem(GEAR_STYLE_STORAGE_KEY);
      // eslint-disable-next-line react-hooks/set-state-in-effect -- sync from storage after hydration
      if (saved && GEAR_STYLE_VALUES.includes(saved)) setStyle(saved as GearStyle);
    } catch { /* storage unavailable: default finish */ }
  }, []);
  const choose = (next: GearStyle) => {
    setStyle(next);
    document.documentElement.setAttribute("data-gear-style", next);
    try { localStorage.setItem(GEAR_STYLE_STORAGE_KEY, next); } catch { /* not remembered */ }
  };
  return (
    <div className="gear-theme-switcher" role="radiogroup" aria-label="Gear style">
      {GEAR_STYLES.map((s) => (
        <button key={s.value} type="button" role="radio" aria-checked={style === s.value}
          className={`gear-theme-btn${style === s.value ? " active" : ""}`} onClick={() => choose(s.value)}>
          {s.label}
        </button>
      ))}
    </div>
  );
}
