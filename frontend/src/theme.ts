import { useEffect, useState } from "react";

export type Theme = "light" | "dark";

// Keep this key in sync with the inline script in index.html, which applies a
// stored dark theme before the first paint.
export const THEME_STORAGE_KEY = "hkai-theme";

function storedTheme(): Theme {
  return window.localStorage.getItem(THEME_STORAGE_KEY) === "dark" ? "dark" : "light";
}

// The theme only changes UI chrome. Saved contour colors, the PDF page and the
// camera image are never recolored.
export function useTheme() {
  const [theme, setTheme] = useState<Theme>(storedTheme);

  useEffect(() => {
    window.localStorage.setItem(THEME_STORAGE_KEY, theme);
    document.documentElement.dataset.theme = theme;
  }, [theme]);

  return { theme, setTheme };
}
