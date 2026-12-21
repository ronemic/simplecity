export type Theme = "light" | "dark";

// Saved only once the reader picks a theme; without it the site follows the
// operating system's light or dark setting.
export const THEME_STORAGE_KEY = "simplecity.theme";

// Hover transitions on buttons and cards would otherwise fade their colors
// while the rest of the page changes at once, so a switch happens in two
// steps. Transitions are off for the frame in which the theme changes.
const NO_TRANSITIONS_CSS = "*,*::before,*::after{transition:none!important}";

// Runs in <head> before first paint so a dark-theme reader never sees a flash
// of the light page. It also follows later changes to the system setting and
// to the saved choice in other tabs. Keep in step with setTheme below.
export const THEME_INIT_SCRIPT = `(function(){var k=${JSON.stringify(THEME_STORAGE_KEY)},d=document.documentElement,m=window.matchMedia("(prefers-color-scheme: dark)");function a(q){var t=null;try{t=localStorage.getItem(k)}catch(e){}t=t==="dark"||(t!=="light"&&m.matches)?"dark":"light";if(d.getAttribute("data-theme")===t)return;var s;if(q){s=document.createElement("style");s.textContent=${JSON.stringify(NO_TRANSITIONS_CSS)};document.head.appendChild(s)}d.setAttribute("data-theme",t);if(s){getComputedStyle(d).color;requestAnimationFrame(function(){requestAnimationFrame(function(){s.remove()})})}}a(false);function c(){a(true)}if(m.addEventListener)m.addEventListener("change",c);window.addEventListener("storage",function(e){if(e.key===k)c()})})()`;

/** Switches the page to a theme in one step, with no color transitions. */
function setTheme(theme: Theme) {
  const root = document.documentElement;
  if (root.getAttribute("data-theme") === theme) return;
  const freeze = document.createElement("style");
  freeze.textContent = NO_TRANSITIONS_CSS;
  document.head.appendChild(freeze);
  root.setAttribute("data-theme", theme);
  // Apply the new colors while transitions are off, then allow them again.
  void getComputedStyle(root).color;
  requestAnimationFrame(() => requestAnimationFrame(() => freeze.remove()));
}

export function readSavedTheme(): Theme | null {
  try {
    const saved = window.localStorage.getItem(THEME_STORAGE_KEY);
    return saved === "light" || saved === "dark" ? saved : null;
  } catch {
    return null;
  }
}

export function systemTheme(): Theme {
  return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

/** Sets the page theme from the saved choice, or the system setting if none. */
export function applyTheme() {
  setTheme(readSavedTheme() ?? systemTheme());
}

export function saveTheme(theme: Theme) {
  try {
    // Choosing the theme the system already uses means "follow the system".
    if (theme === systemTheme()) window.localStorage.removeItem(THEME_STORAGE_KEY);
    else window.localStorage.setItem(THEME_STORAGE_KEY, theme);
  } catch {
    // Storage can be blocked; the choice then lasts for this page only.
  }
  setTheme(theme);
}
