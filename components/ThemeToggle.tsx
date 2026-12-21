"use client";

import { Moon, Sun } from "lucide-react";
import { saveTheme } from "@/lib/config/theme";
import type { Locale } from "@/lib/i18n";
import { cn } from "@/lib/utils/cn";
import { readTheme, useTheme } from "@/components/useTheme";

// Until hydration the theme is unknown, so the label stays neutral; the icons
// themselves switch with CSS and are right from first paint.
export function ThemeToggle({ locale, className }: { locale: Locale; className?: string }) {
  const theme = useTheme();
  const es = locale === "es";
  const label =
    theme === "dark"
      ? es ? "Usar tema claro" : "Switch to light theme"
      : theme === "light"
        ? es ? "Usar tema oscuro" : "Switch to dark theme"
        : es ? "Cambiar tema de color" : "Change color theme";

  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={() => saveTheme(readTheme() === "dark" ? "light" : "dark")}
      className={cn(
        "inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-black/15 bg-surface text-black/70 shadow-sm transition hover:border-civic/30 hover:text-ink focus-visible:focus-ring",
        className
      )}
    >
      <Moon aria-hidden className="h-4 w-4 dark:hidden" />
      <Sun aria-hidden className="hidden h-4 w-4 dark:block" />
    </button>
  );
}
