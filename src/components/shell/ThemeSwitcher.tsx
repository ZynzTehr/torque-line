"use client";

import { useEffect, useState } from "react";
import { Icon } from "@/components/Icon";

type Theme = "dark" | "light" | "system";
const KEY = "torqueline_theme";
const EVENT = "torqueline-theme-change";

/** Runs before paint (see layout.tsx) so the saved theme never flashes. */
export const THEME_BOOT_SCRIPT = `try{var t=localStorage.getItem("${KEY}");if(t==="dark"||t==="light")document.documentElement.setAttribute("data-theme",t)}catch(e){}`;

function apply(theme: Theme) {
  if (theme === "system") document.documentElement.removeAttribute("data-theme");
  else document.documentElement.setAttribute("data-theme", theme);
}

function readStored(): Theme {
  try {
    const saved = localStorage.getItem(KEY);
    if (saved === "dark" || saved === "light") return saved;
  } catch { /* storage unavailable: follow the system */ }
  return "system";
}

export function ThemeSwitcher() {
  const [theme, setTheme] = useState<Theme>("system");
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- sync from storage after hydration
    setTheme(readStored());
    const onChange = (e: Event) => {
      const next = (e as CustomEvent<Theme>).detail;
      if (next === "dark" || next === "light" || next === "system") setTheme(next);
    };
    window.addEventListener(EVENT, onChange);
    return () => window.removeEventListener(EVENT, onChange);
  }, []);
  const choose = (next: Theme) => {
    setTheme(next);
    apply(next);
    try { localStorage.setItem(KEY, next); } catch { /* not remembered */ }
    window.dispatchEvent(new CustomEvent<Theme>(EVENT, { detail: next }));
  };
  const options: { value: Theme; label: string; icon: "moon" | "sun" | "monitor" }[] = [
    { value: "dark", label: "Dark", icon: "moon" },
    { value: "light", label: "Light", icon: "sun" },
    { value: "system", label: "Auto", icon: "monitor" },
  ];
  return (
    <div className="theme-switcher" role="radiogroup" aria-label="Theme">
      {options.map((o) => (
        <button key={o.value} type="button" role="radio" aria-checked={theme === o.value}
          className={`theme-btn${theme === o.value ? " active" : ""}`} onClick={() => choose(o.value)}>
          <Icon name={o.icon} /> {o.label}
        </button>
      ))}
    </div>
  );
}
