import { getLocale, t, type Locale } from "../../shared/i18n/index.js";

export type ThemeId = "day" | "night";

export const THEME_STORAGE_KEY = "deskflow-theme";

export const THEME_META_COLORS: Record<ThemeId, string> = {
  day: "#f4f5f7",
  night: "#111215",
};

export function getThemes(locale: Locale = getLocale()): Array<{ id: ThemeId; name: string; label: string }> {
  return [
    { id: "day", name: t("theme.day.name", undefined, locale), label: t("theme.day.label", undefined, locale) },
    { id: "night", name: t("theme.night.name", undefined, locale), label: t("theme.night.label", undefined, locale) },
  ];
}

export const THEMES: Array<{ id: ThemeId; name: string; label: string }> = [
  { id: "day", name: "Light", label: "Paper" },
  { id: "night", name: "Dark", label: "Graphite" },
];

const LEGACY_NIGHT_IDS = new Set(["night", "dark", "graphite", "midnight"]);
const LEGACY_DAY_IDS = new Set(["day", "light", "paper", "sage", "sand", "prism"]);

/**
 * Resolve stored theme preference with seamless migration from legacy 6-theme IDs.
 * Returns null when no valid manual preference exists so caller falls back to OS preference.
 */
export function parseStoredTheme(raw: string | null): ThemeId | null {
  if (!raw) return null;
  const key = raw.trim().toLowerCase();
  if (LEGACY_NIGHT_IDS.has(key)) return "night";
  if (LEGACY_DAY_IDS.has(key)) return "day";
  return null;
}

export function resolveInitialTheme(saved: string | null, prefersDark: boolean): ThemeId {
  return parseStoredTheme(saved) ?? (prefersDark ? "night" : "day");
}
