"use client";

import { Monitor, Moon, Sun } from "lucide-react";
import { useEffect, useState } from "react";

export type ThemePreference = "system" | "light" | "dark";

const STORAGE_KEY = "study-planner-theme";

function applyResolvedTheme(pref: ThemePreference) {
  const prefersDark = window.matchMedia("(prefers-color-scheme: dark)").matches;
  const resolved = pref === "system" ? (prefersDark ? "dark" : "light") : pref;
  document.documentElement.dataset.theme = resolved;
  document.documentElement.style.colorScheme = resolved;
}

export function ThemeToggle() {
  const [preference, setPreference] = useState<ThemePreference>("system");

  useEffect(() => {
    try {
      const saved = window.localStorage.getItem(STORAGE_KEY);
      if (saved === "light" || saved === "dark" || saved === "system") {
        setPreference(saved);
        applyResolvedTheme(saved);
      } else {
        applyResolvedTheme("system");
      }
    } catch {
      applyResolvedTheme("system");
    }
  }, []);

  useEffect(() => {
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const handleChange = () => {
      if (preference === "system") {
        applyResolvedTheme("system");
      }
    };
    mq.addEventListener("change", handleChange);
    return () => mq.removeEventListener("change", handleChange);
  }, [preference]);

  function selectTheme(next: ThemePreference) {
    setPreference(next);
    try {
      window.localStorage.setItem(STORAGE_KEY, next);
    } catch {
      // Ignore storage errors (private browsing, etc.)
    }
    applyResolvedTheme(next);
  }

  return (
    <div className="segmented theme-toggle" role="group" aria-label="Color theme">
      <button
        type="button"
        className={preference === "system" ? "active" : ""}
        onClick={() => selectTheme("system")}
        title="Follow device theme"
        aria-pressed={preference === "system"}
      >
        <Monitor size={14} />
        <span>System</span>
      </button>
      <button
        type="button"
        className={preference === "light" ? "active" : ""}
        onClick={() => selectTheme("light")}
        title="Light theme"
        aria-pressed={preference === "light"}
      >
        <Sun size={14} />
        <span>Light</span>
      </button>
      <button
        type="button"
        className={preference === "dark" ? "active" : ""}
        onClick={() => selectTheme("dark")}
        title="Dark theme"
        aria-pressed={preference === "dark"}
      >
        <Moon size={14} />
        <span>Dark</span>
      </button>
    </div>
  );
}
