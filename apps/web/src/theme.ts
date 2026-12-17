import { useSyncExternalStore } from "react";

export type Theme = "system" | "light" | "dark";

const KEY = "nocap-theme";
const listeners = new Set<() => void>();
/** Used when storage is blocked, so the choice still applies until the page reloads. */
let unsaved: Theme | null = null;

function readTheme(): Theme {
  if (unsaved) return unsaved;
  try {
    const saved = localStorage.getItem(KEY);
    return saved === "light" || saved === "dark" ? saved : "system";
  } catch {
    return "system";
  }
}

function setTheme(next: Theme) {
  const root = document.documentElement;
  if (next === "system") delete root.dataset.theme;
  else root.dataset.theme = next;
  try {
    if (next === "system") localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, next);
  } catch {
    unsaved = next;
  }
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/**
 * The panel theme. It follows the system until someone picks light or dark. Every switch on the
 * page shows the same choice. public/theme.js applies the saved value before the first paint.
 */
export function useTheme(): [Theme, (theme: Theme) => void] {
  return [useSyncExternalStore(subscribe, readTheme), setTheme];
}
