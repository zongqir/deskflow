import { useCallback, useSyncExternalStore } from "react";
import {
  detectPreferredLocale,
  getLocale,
  loadLocaleMessages,
  LOCALE_STORAGE_KEY,
  setLocale,
  subscribeLocale,
  t,
  type Locale,
  type MessageKey,
  type MessageParams,
} from "../../shared/i18n/index.js";

export type { Locale, MessageKey, MessageParams };

export const LOCALE_CHANGED_EVENT = "deskflow:locale-changed";

function applyHtmlLang(locale: Locale): void {
  if (typeof document !== "undefined" && document.documentElement) {
    document.documentElement.lang = locale;
  }
}

export async function initAppLocale(): Promise<Locale> {
  if (typeof window === "undefined") {
    const loc = getLocale();
    await loadLocaleMessages(loc);
    return loc;
  }
  let stored: string | null;
  try {
    stored = window.localStorage.getItem(LOCALE_STORAGE_KEY);
  } catch {
    stored = null;
  }
  const langs =
    Array.isArray(window.navigator?.languages) && window.navigator.languages.length > 0
      ? window.navigator.languages
      : window.navigator?.language
        ? [window.navigator.language]
        : [];
  const resolved = detectPreferredLocale({
    search: window.location.search,
    stored,
    languages: langs,
    fallback: "en",
  });
  await loadLocaleMessages(resolved);
  setLocale(resolved);
  applyHtmlLang(resolved);
  return resolved;
}

export async function switchAppLocale(next: Locale): Promise<void> {
  await loadLocaleMessages(next);
  setLocale(next);
  applyHtmlLang(next);
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(LOCALE_STORAGE_KEY, next);
  } catch {
    // ignore storage quota / private mode errors
  }
  try {
    const url = new URL(window.location.href);
    if (url.searchParams.has("lang")) {
      url.searchParams.delete("lang");
      const nextUrl = `${url.pathname}${url.search}${url.hash}`;
      window.history.replaceState(window.history.state, "", nextUrl);
    }
  } catch {
    // ignore history API errors
  }
  window.dispatchEvent(new CustomEvent<Locale>(LOCALE_CHANGED_EVENT, { detail: next }));
}

export function useLocale(): Locale {
  return useSyncExternalStore(subscribeLocale, getLocale, getLocale);
}

export function useI18n(): {
  locale: Locale;
  setLocale: (next: Locale) => void;
  t: (key: MessageKey, params?: MessageParams) => string;
} {
  const locale = useLocale();
  const translate = useCallback(
    (key: MessageKey, params?: MessageParams) => t(key, params, locale),
    [locale]
  );
  const handleSwitch = useCallback((next: Locale) => {
    void switchAppLocale(next);
  }, []);
  return { locale, setLocale: handleSwitch, t: translate };
}
