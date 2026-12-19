import { describe, expect, it } from "vitest";
import { detectPreferredLocale, getLocale, setLocale, t } from "../shared/i18n/index.js";
import { enCommon } from "../shared/i18n/locales/en/common.js";
import { enCanvas } from "../shared/i18n/locales/en/canvas.js";
import { enModals } from "../shared/i18n/locales/en/modals.js";
import { enToasts } from "../shared/i18n/locales/en/toasts.js";
import { zhCommon } from "../shared/i18n/locales/zh/common.js";
import { zhCanvas } from "../shared/i18n/locales/zh/canvas.js";
import { zhModals } from "../shared/i18n/locales/zh/modals.js";
import { zhToasts } from "../shared/i18n/locales/zh/toasts.js";
import { boardToMarkdownMirror } from "../shared/markdown.js";
import { createStarterBoard } from "../shared/starterBoard.js";

describe("i18n dictionaries & locale resolution", () => {
  it("keeps 100% key parity and placeholder parity across en and zh-CN bundles", () => {
    const enAll: Record<string, string> = { ...enCommon, ...enCanvas, ...enModals, ...enToasts };
    const zhAll: Record<string, string> = { ...zhCommon, ...zhCanvas, ...zhModals, ...zhToasts };
    const enKeys = Object.keys(enAll).sort();
    const zhKeys = Object.keys(zhAll).sort();
    expect(zhKeys).toEqual(enKeys);

    const extractPlaceholders = (s: string) => {
      const names = new Set<string>();
      for (const m of s.matchAll(/\{(\w+),\s*plural,\s*one\s*\{[^{}]*\}\s*other\s*\{[^{}]*\}\}/g)) {
        names.add(m[1]);
      }
      const stripped = s.replace(/\{(\w+),\s*plural,\s*one\s*\{[^{}]*\}\s*other\s*\{[^{}]*\}\}/g, "");
      for (const m of stripped.matchAll(/\{(\w+)\}/g)) {
        names.add(m[1]);
      }
      return Array.from(names).sort();
    };

    for (const k of enKeys) {
      expect(enAll[k].trim().length, `empty en value for ${k}`).toBeGreaterThan(0);
      expect(zhAll[k].trim().length, `empty zh value for ${k}`).toBeGreaterThan(0);
      expect(extractPlaceholders(zhAll[k]), `placeholder mismatch for ${k}`).toEqual(
        extractPlaceholders(enAll[k])
      );
    }
  });

  it("resolves preferred locale with URL > localStorage > navigator > en fallback", () => {
    expect(detectPreferredLocale({ search: "?lang=zh-CN", stored: "en", languages: ["en-US"] })).toBe("zh-CN");
    expect(detectPreferredLocale({ search: "?lang=en", stored: "zh-CN", languages: ["zh-CN"] })).toBe("en");
    expect(detectPreferredLocale({ search: "", stored: "zh-CN", languages: ["en-US"] })).toBe("zh-CN");
    expect(detectPreferredLocale({ search: "", stored: "en", languages: ["zh-CN"] })).toBe("en");
    expect(detectPreferredLocale({ search: "", stored: null, languages: ["zh-Hans-CN", "en"] })).toBe("zh-CN");
    expect(detectPreferredLocale({ search: "", stored: null, languages: ["en-GB", "zh-CN"] })).toBe("en");
    expect(detectPreferredLocale({ search: "", stored: null, languages: ["fr-FR", "ja-JP"] })).toBe("en");
  });

  it("formats interpolated translations and localized Markdown copy without breaking default golden mirror", () => {
    const prev = getLocale();
    try {
      setLocale("en");
      expect(t("drawer.activeSection", { count: 3 })).toBe("Active (3)");
      expect(t("common.cardCount", { count: 1 })).toBe("1 card");
      expect(t("common.cardCount", { count: 3 })).toBe("3 cards");
      expect(t("cmd.hitsHeader", { boards: 1, cards: 2 })).toBe("1 board · 2 cards");
      expect(t("toast.removedNodesAndFrames", { nodes: 1, frames: 1 })).toBe("Removed 1 card and 1 frame");
      setLocale("zh-CN");
      expect(t("drawer.activeSection", { count: 3 })).toBe("使用中 (3)");

      const starterEn = createStarterBoard("md-test", new Date("2026-12-19T12:00:00Z"), "en");
      const defaultMirror = boardToMarkdownMirror(starterEn);
      expect(defaultMirror).toContain("> 更新时间:");
      expect(defaultMirror).toContain("(核心");

      const englishCopy = boardToMarkdownMirror(starterEn, "en");
      expect(englishCopy).toContain("> Updated:");
      expect(englishCopy).toContain("(Core");
      expect(englishCopy).not.toContain("更新时间");
    } finally {
      setLocale(prev);
    }
  });
});
