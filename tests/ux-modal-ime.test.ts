import { describe, expect, it } from "vitest";
import { setLocale } from "../shared/i18n/index.js";
import { extractTitleFromHtml } from "../shared/markdown.js";
import { computeSpatialSummary } from "../src/domain/aiDiff.js";
import { collectExportLegendItems } from "../src/domain/exportBounds.js";
import { useUiTransientStore } from "../src/store/useUiTransientStore.js";
import { isImeComposing } from "../src/utils/ime.js";

describe("Batch 3 UX, modal isolation, IME & i18n hardening", () => {
  it("tracks activeModalCount symmetrically with pushModal/popModal without going negative", () => {
    const store = useUiTransientStore.getState();
    while (useUiTransientStore.getState().activeModalCount > 0) store.popModal();
    expect(useUiTransientStore.getState().activeModalCount).toBe(0);
    store.popModal();
    expect(useUiTransientStore.getState().activeModalCount).toBe(0);
    store.pushModal();
    store.pushModal();
    expect(useUiTransientStore.getState().activeModalCount).toBe(2);
    store.popModal();
    expect(useUiTransientStore.getState().activeModalCount).toBe(1);
    store.popModal();
    expect(useUiTransientStore.getState().activeModalCount).toBe(0);
  });

  it("detects IME composition across standard isComposing, Safari keyCode 229, and explicit ref", () => {
    expect(isImeComposing({})).toBe(false);
    expect(isImeComposing({ isComposing: true })).toBe(true);
    expect(isImeComposing({ nativeEvent: { isComposing: true } })).toBe(true);
    expect(isImeComposing({ keyCode: 229 })).toBe(true);
    expect(isImeComposing({ nativeEvent: { keyCode: 229 } })).toBe(true);
    expect(isImeComposing({}, { current: true })).toBe(true);
  });

  it("localizes extractTitleFromHtml fallback, export legend orbs, and English aiDiff zones", () => {
    setLocale("en");
    try {
      expect(extractTitleFromHtml("<p></p>")).toBe("Untitled");
      const legendEn = collectExportLegendItems([
        {
          node: { id: "n1", title: "Core", html: "<p>Core</p>", x: 0, y: 0, weight: 1, flow: "active", done: false, children: { nodes: [], edges: [] } },
          rect: { left: 0, top: 0, right: 120, bottom: 48, w: 120, h: 48, cx: 60, cy: 24 },
          x: 0,
          y: 0,
          dimmed: false,
        },
      ], "en");
      expect(legendEn.some((i) => i.label === "Core")).toBe(true);

      const summary = computeSpatialSummary({
        nodes: [
          { id: "a", title: "A", html: "<p>A</p>", x: 0, y: 0, weight: 0, flow: "none", done: false, children: { nodes: [], edges: [] } },
          { id: "b", title: "B", html: "<p>B</p>", x: 800, y: 600, weight: 0, flow: "none", done: false, children: { nodes: [], edges: [] } },
        ],
        edges: [],
      });
      const zones = summary.unlinkedClusters?.map((c) => c.zone) ?? [];
      expect(zones.every((z) => z !== "lefttop" && z !== "rightbottom")).toBe(true);
      expect(zones.some((z) => z.includes("-"))).toBe(true);
    } finally {
      setLocale("zh-CN");
    }
  });
});
