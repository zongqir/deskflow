import type { MessageDict, MessageKey } from "./locales/en/index.js";
import {
  LOCALE_OPTIONS,
  LOCALE_STORAGE_KEY,
  SUPPORTED_LOCALES,
  detectPreferredLocale,
  normalizeLocale,
  type DetectLocaleOptions,
  type Locale,
  type MessageParams,
} from "./types.js";

export {
  LOCALE_OPTIONS,
  LOCALE_STORAGE_KEY,
  SUPPORTED_LOCALES,
  detectPreferredLocale,
  normalizeLocale,
  type DetectLocaleOptions,
  type Locale,
  type MessageDict,
  type MessageKey,
  type MessageParams,
};

export const DEFAULT_LOCALE: Locale = "en";

export function isZhLocale(locale: Locale = activeLocale): boolean {
  return locale === "zh-CN";
}

const bundles: Partial<Record<Locale, MessageDict>> = {};
const inflightLoads: Partial<Record<Locale, Promise<void>>> = {};

let activeLocale: Locale = DEFAULT_LOCALE;
const listeners = new Set<() => void>();

function notifyListeners(): void {
  for (const listener of listeners) {
    listener();
  }
}

export function registerLocaleMessages(locale: Locale, messages: MessageDict): void {
  bundles[locale] = messages;
}

export function hasLocaleMessages(locale: Locale): boolean {
  return Boolean(bundles[locale]);
}

export async function loadLocaleMessages(locale: Locale): Promise<void> {
  if (bundles[locale]) return;
  const existing = inflightLoads[locale];
  if (existing) return existing;
  const task = (async () => {
    if (locale === "zh-CN") {
      const mod = await import("./locales/zh/index.js");
      bundles["zh-CN"] = mod.zhMessages;
    } else {
      const mod = await import("./locales/en/index.js");
      bundles.en = mod.enMessages;
    }
    notifyListeners();
  })();
  inflightLoads[locale] = task;
  try {
    await task;
  } finally {
    delete inflightLoads[locale];
  }
}

export function getLocale(): Locale {
  return activeLocale;
}

export function setLocale(next: Locale): void {
  const normalized = normalizeLocale(next) ?? DEFAULT_LOCALE;
  if (normalized === activeLocale) return;
  activeLocale = normalized;
  notifyListeners();
}

export function subscribeLocale(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function t(key: MessageKey, params?: MessageParams, locale: Locale = activeLocale): string {
  const dict = bundles[locale] ?? bundles[DEFAULT_LOCALE];
  const template: string = dict?.[key] ?? bundles.en?.[key] ?? key;
  if (!params) return template;
  const withPlurals = template.replace(
    /\{(\w+),\s*plural,\s*one\s*\{([^{}]*)\}\s*other\s*\{([^{}]*)\}\}/g,
    (match: string, name: string, oneForm: string, otherForm: string) => {
      const val = params[name];
      if (val === undefined) return match;
      const chosen = Number(val) === 1 ? oneForm : otherForm;
      return chosen.replace(/#/g, String(val));
    }
  );
  return withPlurals.replace(/\{(\w+)\}/g, (_match: string, name: string) => {
    const val = params[name];
    return val === undefined ? `{${name}}` : String(val);
  });
}

/** Join short display items using locale-appropriate separator ("、" in Chinese, ", " in English). */
export function joinList(items: readonly string[], locale: Locale = activeLocale): string {
  return items.join(isZhLocale(locale) ? "、" : ", ");
}
