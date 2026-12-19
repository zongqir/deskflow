import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { describe, expect, it } from "vitest";
import {
  BACK_SENTINEL_KEY,
  BackSentinelController,
  resolveTopBackAction,
  type BackLayerSnapshot,
  type HistoryAdapter,
} from "../src/hooks/useMobileBackHistory.js";
import {
  computeDampedSheetOffset,
  computeScrimFade,
  shouldDismissSheetSwipe,
} from "../src/hooks/useSheetSwipeDismiss.js";
import { parsePwaShortcut } from "../src/hooks/useShareTarget.js";
import {
  clearMobileScrollMemory,
  readMobileScrollPosition,
  saveMobileScrollPosition,
} from "../src/hooks/useMobileListScroll.js";

function createFakeHistory(initialState: unknown = null) {
  const stack: unknown[] = [initialState];
  let idx = 0;
  let queuedBacks = 0;

  const adapter: HistoryAdapter = {
    getState: () => stack[idx],
    pushState: (state) => {
      stack.splice(idx + 1);
      stack.push(state);
      idx = stack.length - 1;
    },
    back: () => {
      queuedBacks += 1;
    },
  };

  const flushBack = (onPop: () => void) => {
    while (queuedBacks > 0) {
      queuedBacks -= 1;
      if (idx > 0) {
        idx -= 1;
        onPop();
      }
    }
  };

  const simulateUserBack = (onPop: () => void) => {
    if (idx > 0) {
      idx -= 1;
      onPop();
    }
  };

  return {
    adapter,
    flushBack,
    simulateUserBack,
    depth: () => idx,
    currentState: () => stack[idx],
  };
}

const EMPTY_SNAPSHOT: BackLayerSnapshot = {
  localOverlayCount: 0,
  cardReaderOpen: false,
  deadlineOpen: false,
  cmdOpen: false,
  helpOpen: false,
  sourcesOpen: false,
  aiComposeOpen: false,
  transferOpen: false,
  drawerOpen: false,
  editing: false,
  spotlightActive: false,
  selectedCount: 0,
  pathLength: 0,
};

describe("PWA system Back history sentinel", () => {
  it("enforces strict top-to-bottom overlay & sub-canvas dismissal priority", () => {
    expect(resolveTopBackAction(EMPTY_SNAPSHOT)).toBeNull();
    expect(resolveTopBackAction({ ...EMPTY_SNAPSHOT, pathLength: 2 })).toBe("subcanvas");
    expect(resolveTopBackAction({ ...EMPTY_SNAPSHOT, pathLength: 2, selectedCount: 1 })).toBe("selection");
    expect(resolveTopBackAction({ ...EMPTY_SNAPSHOT, selectedCount: 1, drawerOpen: true })).toBe("drawer");
    expect(resolveTopBackAction({ ...EMPTY_SNAPSHOT, drawerOpen: true, deadlineOpen: true })).toBe("deadline");
    expect(resolveTopBackAction({ ...EMPTY_SNAPSHOT, deadlineOpen: true, cardReaderOpen: true })).toBe("card-reader");
    expect(resolveTopBackAction({ ...EMPTY_SNAPSHOT, cardReaderOpen: true, localOverlayCount: 1 })).toBe("local-overlay");
  });

  it("maintains single +1 sentinel across nested layers and exits cleanly at root", () => {
    const hist = createFakeHistory({ existingKey: "keep" });
    const ctrl = new BackSentinelController(hist.adapter, "sid-1");
    const dismissed: string[] = [];

    ctrl.sync(true);
    expect(hist.depth()).toBe(1);
    expect((hist.currentState() as Record<string, unknown>).existingKey).toBe("keep");
    expect((hist.currentState() as Record<string, unknown>)[BACK_SENTINEL_KEY]).toBe("sid-1");

    // Repeated sync(true) for nested overlays must never stack extra history entries
    ctrl.sync(true);
    ctrl.sync(true);
    expect(hist.depth()).toBe(1);

    // User Back #1 closes drawer while sub-canvas stays active -> re-arms single sentinel
    hist.simulateUserBack(() => {
      const handled = ctrl.handlePopState(() => dismissed.push("drawer"));
      expect(handled).toBe(true);
    });
    expect(dismissed).toEqual(["drawer"]);
    expect(hist.depth()).toBe(0);

    ctrl.sync(true);
    expect(hist.depth()).toBe(1);

    // User Back #2 exits sub-canvas -> back at root, no sentinel re-armed
    hist.simulateUserBack(() => {
      const handled = ctrl.handlePopState(() => dismissed.push("subcanvas"));
      expect(handled).toBe(true);
    });
    expect(dismissed).toEqual(["drawer", "subcanvas"]);
    ctrl.sync(false);
    expect(hist.depth()).toBe(0);
    expect(ctrl.isArmed()).toBe(false);
  });

  it("handles fast programmatic close -> reopen race without closing the newly opened overlay", () => {
    const hist = createFakeHistory(null);
    const ctrl = new BackSentinelController(hist.adapter, "sid-race");
    let unexpectedDismiss = 0;

    // 1. Open drawer -> armed at depth 1
    ctrl.sync(true);
    expect(hist.depth()).toBe(1);

    // 2. Close drawer via button -> queues async history.back()
    ctrl.sync(false);
    expect(ctrl.isPendingCleanup()).toBe(true);

    // 3. Before async popstate fires, user immediately opens CommandPalette
    ctrl.sync(true);
    expect(hist.depth()).toBe(1);

    // 4. Async popstate from step 2 arrives -> ignored AND re-arms sentinel immediately
    hist.flushBack(() => {
      const handled = ctrl.handlePopState(() => {
        unexpectedDismiss += 1;
      });
      expect(handled).toBe(false);
    });
    expect(unexpectedDismiss).toBe(0);
    expect(ctrl.isPendingCleanup()).toBe(false);
    expect(ctrl.isArmed()).toBe(true);
    expect(hist.depth()).toBe(1);
  });
});

describe("mobile sheet & drawer swipe-to-dismiss physics", () => {
  it("tracks 1:1 in dismiss direction and rubber-bands cleanly in opposite direction", () => {
    expect(computeDampedSheetOffset(64, "down")).toBe(64);
    expect(computeDampedSheetOffset(-200, "down")).toBe(-18);
    expect(computeDampedSheetOffset(-72, "left")).toBe(-72);
    expect(computeDampedSheetOffset(200, "left")).toBe(14);
  });

  it("triggers dismiss by distance or velocity flick while rejecting opposite-direction flicks", () => {
    expect(
      shouldDismissSheetSwipe({ rawDelta: 110, velocity: 0.1, dir: 1, direction: "down", panelSize: 360 })
    ).toBe(true);
    expect(
      shouldDismissSheetSwipe({ rawDelta: 32, velocity: 0.6, dir: 1, direction: "down", panelSize: 360 })
    ).toBe(true);
    expect(
      shouldDismissSheetSwipe({ rawDelta: 32, velocity: 0.6, dir: -1, direction: "down", panelSize: 360 })
    ).toBe(false);
    expect(
      shouldDismissSheetSwipe({ rawDelta: -90, velocity: 0.1, dir: -1, direction: "left", panelSize: 300 })
    ).toBe(true);
    expect(
      shouldDismissSheetSwipe({ rawDelta: -30, velocity: 0.55, dir: -1, direction: "left", panelSize: 300 })
    ).toBe(true);
    expect(
      shouldDismissSheetSwipe({ rawDelta: 80, velocity: 0.9, dir: 1, direction: "left", panelSize: 300 })
    ).toBe(false);
  });

  it("fades scrim monotonically within safe bounds", () => {
    expect(computeScrimFade(0, 300)).toBe(1);
    expect(computeScrimFade(150, 300)).toBeLessThan(0.6);
    expect(computeScrimFade(600, 300)).toBe(0.08);
  });
});

describe("PWA shortcuts, scroll memory, manifest & anti-flash boot script", () => {
  it("parses supported PWA shortcut actions and rejects unknown inputs", () => {
    expect(parsePwaShortcut("capture")).toBe("capture");
    expect(parsePwaShortcut(" FOCUS ")).toBe("focus");
    expect(parsePwaShortcut("Canvas")).toBe("canvas");
    expect(parsePwaShortcut("evil")).toBeNull();
    expect(parsePwaShortcut(null)).toBeNull();
  });

  it("remembers per-layer scroll positions with bounded LRU eviction", () => {
    clearMobileScrollMemory();
    saveMobileScrollPosition("b1:root:outline", 480);
    saveMobileScrollPosition("b1:root:focus", -20);
    expect(readMobileScrollPosition("b1:root:outline")).toBe(480);
    expect(readMobileScrollPosition("b1:root:focus")).toBe(0);
    for (let i = 0; i < 70; i++) {
      saveMobileScrollPosition(`k-${i}`, i * 10);
    }
    expect(readMobileScrollPosition("b1:root:outline")).toBe(0);
    expect(readMobileScrollPosition("k-69")).toBe(690);
    clearMobileScrollMemory();
  });

  it("ships valid manifest id/shortcuts and CSP-safe theme-init.js syncing all theme-color metas", () => {
    const manifestPath = path.resolve(process.cwd(), "public/manifest.webmanifest");
    const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8")) as {
      id?: string;
      display?: string;
      shortcuts?: Array<{ url: string }>;
    };
    expect(manifest.id).toBe("/");
    expect(manifest.display).toBe("standalone");
    expect(manifest.shortcuts?.map((s) => s.url)).toEqual([
      "/?shortcut=capture",
      "/?shortcut=focus",
      "/?shortcut=canvas",
    ]);

    const bootScript = fs.readFileSync(path.resolve(process.cwd(), "public/theme-init.js"), "utf8");
    const runBoot = (stored: string | null, prefersDark: boolean) => {
      const metas = [{ content: "#f4f5f7" }, { content: "#111215" }];
      const docEl = { dataset: {} as Record<string, string> };
      vm.runInNewContext(bootScript, {
        localStorage: { getItem: () => stored },
        window: { matchMedia: () => ({ matches: prefersDark }) },
        document: {
          documentElement: docEl,
          querySelectorAll: () =>
            metas.map((m) => ({ setAttribute: (_k: string, v: string) => { m.content = v; } })),
        },
      });
      return { theme: docEl.dataset.theme, metas: metas.map((m) => m.content) };
    };

    expect(runBoot("night", false)).toEqual({ theme: "night", metas: ["#111215", "#111215"] });
    expect(runBoot("day", true)).toEqual({ theme: "day", metas: ["#f4f5f7", "#f4f5f7"] });
    expect(runBoot(null, true)).toEqual({ theme: "night", metas: ["#111215", "#111215"] });
    expect(runBoot("graphite", false)).toEqual({ theme: "night", metas: ["#111215", "#111215"] });
  });
});
