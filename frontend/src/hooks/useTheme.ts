import { useCallback, useEffect, useState } from "react";

export type Theme = "light" | "dark";

const STORAGE_KEY = "theme";

function getInitialPreference(): Theme {
  const saved = localStorage.getItem(STORAGE_KEY);
  if (saved === "dark" || saved === "light") return saved;
  // Reception and Admin are daylight workspaces by default; dark is opt-in.
  return "light";
}

interface UseTheme {
  /** The theme actually applied (forced to dark when `forceDark` is set). */
  theme: Theme;
  locked: boolean;
  toggleTheme: () => void;
}

/**
 * Persists the user's light/dark preference, but lets a view (the Doctor
 * workstation) force dark mode without overwriting that preference.
 */
export function useTheme(forceDark: boolean): UseTheme {
  const [preference, setPreference] = useState<Theme>(getInitialPreference);
  const theme: Theme = forceDark ? "dark" : preference;

  useEffect(() => {
    document.documentElement.classList.toggle("dark", theme === "dark");
  }, [theme]);

  useEffect(() => {
    localStorage.setItem(STORAGE_KEY, preference);
  }, [preference]);

  const toggleTheme = useCallback(() => {
    setPreference((prev) => (prev === "dark" ? "light" : "dark"));
  }, []);

  return { theme, locked: forceDark, toggleTheme };
}
