import { useCallback, useEffect, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";

export type ColorSchemePreference = "auto" | "light" | "dark";
export type ResolvedColorScheme = "light" | "dark";

const STORAGE_KEY = "color-scheme";

export interface ThemeSnapshot {
  preference: ColorSchemePreference;
  resolved: ResolvedColorScheme;
  system: ResolvedColorScheme;
}

export interface HexPalette {
  background: string;
  panel: string;
  surface: string;
  border: string;
  text: string;
  accent: string;
  codeLineNumber: string;
  codeSelection: string;
  codeSelectionInactive: string;
  terminalBackground: string;
  terminalSelection: string;
  terminalBlack: string;
  terminalRed: string;
  terminalGreen: string;
  terminalYellow: string;
  terminalBlue: string;
  terminalMagenta: string;
  terminalCyan: string;
  terminalWhite: string;
}

const PALETTES: Record<ResolvedColorScheme, HexPalette> = {
  dark: {
    background: "#17181b",
    panel: "#232429",
    surface: "#2a2b31",
    border: "#353740",
    text: "#ececef",
    accent: "#4c8bf5",
    codeLineNumber: "#6d7079",
    codeSelection: "#264066",
    codeSelectionInactive: "#202b3d",
    terminalBackground: "#131416",
    terminalSelection: "#264066",
    terminalBlack: "#1b1c20",
    terminalRed: "#e06c75",
    terminalGreen: "#52c987",
    terminalYellow: "#e0b566",
    terminalBlue: "#60a5fa",
    terminalMagenta: "#c084fc",
    terminalCyan: "#56b6c2",
    terminalWhite: "#ededf0",
  },
  light: {
    background: "#ffffff",
    panel: "#ffffff",
    surface: "#eef0f4",
    border: "#cfd4df",
    text: "#14161b",
    accent: "#2563eb",
    codeLineNumber: "#8b92a1",
    codeSelection: "#cce0ff",
    codeSelectionInactive: "#e4ecf8",
    terminalBackground: "#f7f8fa",
    terminalSelection: "#cce0ff",
    terminalBlack: "#14161b",
    terminalRed: "#c81e32",
    terminalGreen: "#15803d",
    terminalYellow: "#a16207",
    terminalBlue: "#2563eb",
    terminalMagenta: "#7e22ce",
    terminalCyan: "#0e7490",
    terminalWhite: "#475569",
  },
};

export function paletteForScheme(scheme: ResolvedColorScheme): HexPalette {
  return PALETTES[scheme];
}

export function monacoThemeName(scheme: ResolvedColorScheme): "workbench-light" | "workbench-dark" {
  return scheme === "light" ? "workbench-light" : "workbench-dark";
}

export function themeTokens() {
  const style = getComputedStyle(document.documentElement);
  return (name: string) => style.getPropertyValue(`--${name}`).trim();
}

export function getSystemColorScheme(): ResolvedColorScheme {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return "dark";
  return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

export function getColorSchemePreference(): ColorSchemePreference {
  if (typeof window === "undefined") return "auto";
  try {
    const stored = window.localStorage.getItem(STORAGE_KEY);
    if (stored === "light" || stored === "dark") return stored;
  } catch {
    // Ignore storage access errors (e.g., restricted environments).
  }
  return "auto";
}

export function resolveColorScheme(
  preference: ColorSchemePreference = getColorSchemePreference(),
  system: ResolvedColorScheme = getSystemColorScheme(),
): ResolvedColorScheme {
  return preference === "auto" ? system : preference;
}

export function getThemeSnapshot(): ThemeSnapshot {
  const preference = getColorSchemePreference();
  const system = getSystemColorScheme();
  return { preference, system, resolved: resolveColorScheme(preference, system) };
}

type ThemeListener = (snapshot: ThemeSnapshot) => void;
const listeners = new Set<ThemeListener>();
let globalsBound = false;

function syncNativeWindowTheme(preference: ColorSchemePreference) {
  if (typeof window === "undefined" || !("__TAURI_INTERNALS__" in window)) return;
  try {
    void getCurrentWindow().setTheme(preference === "auto" ? null : preference).catch(() => undefined);
  } catch {
    // Ignore outside Tauri runtime.
  }
}

export function applyColorSchemeToDocument(snapshot: ThemeSnapshot = getThemeSnapshot()) {
  if (typeof document === "undefined") return;
  const meta = document.querySelector<HTMLMetaElement>('meta[name="color-scheme"]');
  const content = snapshot.preference === "auto" ? "light dark" : snapshot.preference;
  if (meta && meta.content !== content) meta.content = content;
  const themeColor = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
  if (themeColor) themeColor.content = snapshot.resolved === "dark" ? "#17181b" : "#ffffff";
  syncNativeWindowTheme(snapshot.preference);
}

function notifyListeners() {
  const snapshot = getThemeSnapshot();
  applyColorSchemeToDocument(snapshot);
  for (const listener of listeners) listener(snapshot);
}

function bindGlobalListeners() {
  if (globalsBound || typeof window === "undefined") return;
  globalsBound = true;
  if (typeof window.matchMedia === "function") {
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    // Never delete a stored override retroactively when the OS changes to match it.
    media.addEventListener("change", notifyListeners);
  }
  window.addEventListener("storage", (event) => {
    if (event.key === STORAGE_KEY || event.key === null) notifyListeners();
  });
}

export function setColorSchemePreference(preference: ColorSchemePreference): ThemeSnapshot {
  if (typeof window !== "undefined") {
    try {
      if (preference === "auto") window.localStorage.removeItem(STORAGE_KEY);
      else window.localStorage.setItem(STORAGE_KEY, preference);
    } catch {
      // Still apply in-memory / DOM even if storage is unavailable.
    }
  }
  const snapshot: ThemeSnapshot = {
    preference,
    system: getSystemColorScheme(),
    resolved: resolveColorScheme(preference),
  };
  applyColorSchemeToDocument(snapshot);
  for (const listener of listeners) listener(snapshot);
  return snapshot;
}

/**
 * Two-state quick toggle per modern-web-guidance:
 * picks the opposite of the currently rendered scheme; if that matches the OS
 * system preference, removes the stored override so the app follows the OS again.
 */
export function toggleColorScheme(): ThemeSnapshot {
  const current = getThemeSnapshot();
  const target: ResolvedColorScheme = current.resolved === "dark" ? "light" : "dark";
  return setColorSchemePreference(target === current.system ? "auto" : target);
}

export function subscribeColorScheme(listener: ThemeListener): () => void {
  bindGlobalListeners();
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useColorScheme() {
  const [snapshot, setSnapshot] = useState<ThemeSnapshot>(getThemeSnapshot);

  useEffect(() => {
    applyColorSchemeToDocument(getThemeSnapshot());
    return subscribeColorScheme(setSnapshot);
  }, []);

  const setPreference = useCallback((preference: ColorSchemePreference) => {
    setColorSchemePreference(preference);
  }, []);

  const toggle = useCallback(() => {
    toggleColorScheme();
  }, []);

  return { ...snapshot, setPreference, toggle };
}
