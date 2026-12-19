export type Locale = "en" | "zh-CN";

export const SUPPORTED_LOCALES: readonly Locale[] = ["en", "zh-CN"] as const;

export const LOCALE_STORAGE_KEY = "deskflow-locale";

export const LOCALE_OPTIONS: ReadonlyArray<{ id: Locale; shortLabel: string; nativeLabel: string }> = [
  { id: "en", shortLabel: "EN", nativeLabel: "English" },
  { id: "zh-CN", shortLabel: "中文", nativeLabel: "简体中文" },
];

export type MessageParams = Record<string, string | number>;

export function normalizeLocale(raw: string | null | undefined): Locale | null {
  if (!raw) return null;
  const s = raw.trim().toLowerCase().replace(/_/g, "-");
  if (!s) return null;
  if (s === "zh" || s.startsWith("zh-")) return "zh-CN";
  if (s === "en" || s.startsWith("en-")) return "en";
  return null;
}

export interface DetectLocaleOptions {
  search?: string;
  stored?: string | null;
  languages?: readonly string[] | null;
  fallback?: Locale;
}

/**
 * Deterministic locale resolution:
 * 1. Explicit URL query param `?lang=en|zh|zh-CN`
 * 2. Persisted manual choice in localStorage (`deskflow-locale`)
 * 3. Browser `navigator.languages` / `navigator.language` priority match (`zh*` -> `zh-CN`, else `en`)
 * 4. Fallback (`en`)
 */
export function detectPreferredLocale(opts: DetectLocaleOptions = {}): Locale {
  const fallback: Locale = opts.fallback ?? "en";

  if (opts.search) {
    try {
      const qs = new URLSearchParams(opts.search);
      const fromUrl = normalizeLocale(qs.get("lang"));
      if (fromUrl) return fromUrl;
    } catch {
      // ignore malformed query strings
    }
  }

  const fromStore = normalizeLocale(opts.stored);
  if (fromStore) return fromStore;

  if (opts.languages && opts.languages.length > 0) {
    for (const lang of opts.languages) {
      const normalized = normalizeLocale(lang);
      if (normalized) return normalized;
    }
  }

  return fallback;
}
