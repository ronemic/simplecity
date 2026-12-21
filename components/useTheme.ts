"use client";

import { useSyncExternalStore } from "react";
import type { Theme } from "@/lib/config/theme";

// The theme lives on <html data-theme>, set before paint by the script in
// app/layout.tsx; this follows it rather than keeping a copy.
function subscribe(onChange: () => void) {
  const observer = new MutationObserver(onChange);
  observer.observe(document.documentElement, { attributeFilter: ["data-theme"] });
  return () => observer.disconnect();
}

export const readTheme = (): Theme =>
  document.documentElement.getAttribute("data-theme") === "dark" ? "dark" : "light";

// The server cannot know the theme, so a server-rendered first pass gets null.
const readServerTheme = (): Theme | null => null;

export function useTheme(): Theme | null {
  return useSyncExternalStore(subscribe, readTheme, readServerTheme);
}
