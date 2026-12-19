import { describe, expect, it } from "vitest";
import type { CanvasLayer, CardNode, ViewportState } from "../shared/types.js";
import {
  computeEnsureNodeVisibleViewport,
  findNextNodeInDirection,
  type CardBoxSize,
  type ViewportSafeInsets,
} from "../src/domain/index.js";

function makeNode(partial: Partial<CardNode> & { id: string }): CardNode {
  return {
    title: partial.title ?? partial.id,
    html: partial.html ?? `<p>${partial.title ?? partial.id}</p>`,
    x: partial.x ?? 0,
    y: partial.y ?? 0,
    weight: partial.weight ?? 0,
    flow: partial.flow ?? "none",
    done: partial.done ?? false,
    children: partial.children ?? { nodes: [], edges: [] },
    ...partial,
  };
}

function makeLayer(nodes: CardNode[], edges: CanvasLayer["edges"] = []): CanvasLayer {
  return {
    nodes,
    edges,
    viewport: { x: 0, y: 0, scale: 1 },
  };
}

describe("spatialNav · single-track topology + 2D AABB directional navigation", () => {
  it("navigates bilateral trees symmetrically with independent per-side child memory", () => {
    const layer = makeLayer(
      [
        makeNode({ id: "root", x: 0, y: 0 }),
        makeNode({ id: "r1", x: 220, y: -44 }),
        makeNode({ id: "r2", x: 220, y: 44 }),
        makeNode({ id: "r2a", x: 440, y: 44 }),
        makeNode({ id: "l1", x: -220, y: -44 }),
        makeNode({ id: "l2", x: -220, y: 44 }),
        makeNode({ id: "l1a", x: -440, y: -44 }),
      ],
      [
        { id: "e-r1", from: "root", to: "r1" },
        { id: "e-r2", from: "root", to: "r2" },
        { id: "e-r2a", from: "r2", to: "r2a" },
        { id: "e-l1", from: "root", to: "l1" },
        { id: "e-l2", from: "root", to: "l2" },
        { id: "e-l1a", from: "l1", to: "l1a" },
      ]
    );
    const memory = new Map<string, string>();
    const step = (from: string, dir: "up" | "down" | "left" | "right") => {
      const res = findNextNodeInDirection(layer, new Set([from]), dir, { childMemory: memory });
      if (res?.rememberChild) memory.set(res.rememberChild.key, res.rememberChild.childId);
      return res?.targetId ?? null;
    };

    // Right branch: root -> r1/r2 -> sibling -> grandchild -> back -> root -> remembers r2
    const firstRight = step("root", "right");
    expect(["r1", "r2"]).toContain(firstRight);
    expect(step("r1", "down")).toBe("r2");
    expect(step("r2", "up")).toBe("r1");
    expect(step("r2", "right")).toBe("r2a");
    expect(step("r2a", "left")).toBe("r2");
    expect(step("r2", "left")).toBe("root");
    expect(step("root", "right")).toBe("r2");

    // Left branch: mirrored left/right + independent memory key
    const firstLeft = step("root", "left");
    expect(["l1", "l2"]).toContain(firstLeft);
    expect(step("l1", "down")).toBe("l2");
    expect(step("l2", "up")).toBe("l1");
    expect(step("l1", "left")).toBe("l1a");
    expect(step("l1a", "right")).toBe("l1");
    expect(step("l2", "right")).toBe("root");
    expect(step("root", "left")).toBe("l2");
    // Right side memory must remain intact
    expect(step("root", "right")).toBe("r2");
  });

  it("crosses cleanly from tree leaves and sibling edges to neighboring clusters", () => {
    const layer = makeLayer(
      [
        makeNode({ id: "root", x: 0, y: 0 }),
        makeNode({ id: "r1", x: 220, y: -40 }),
        makeNode({ id: "r2", x: 220, y: 40 }),
        makeNode({ id: "far-right", x: 520, y: -40 }),
        makeNode({ id: "below-tree", x: 220, y: 220 }),
      ],
      [
        { id: "e1", from: "root", to: "r1" },
        { id: "e2", from: "root", to: "r2" },
      ]
    );

    expect(findNextNodeInDirection(layer, new Set(["r1"]), "right")?.targetId).toBe("far-right");
    expect(findNextNodeInDirection(layer, new Set(["r2"]), "down")?.targetId).toBe("below-tree");
  });

  it("rejects wider left-aligned cards in the same column as horizontal neighbors", () => {
    const layer = makeLayer([
      makeNode({ id: "short-top", x: 0, y: 0 }),
      makeNode({ id: "wide-bottom", x: 0, y: 76 }),
    ]);
    const measured = new Map<string, CardBoxSize>([
      ["short-top", { w: 80, h: 48 }],
      ["wide-bottom", { w: 260, h: 48 }],
    ]);

    expect(
      findNextNodeInDirection(layer, new Set(["short-top"]), "right", { measuredSizes: measured })
    ).toBeNull();
    expect(
      findNextNodeInDirection(layer, new Set(["wide-bottom"]), "left", { measuredSizes: measured })
    ).toBeNull();

    expect(
      findNextNodeInDirection(layer, new Set(["short-top"]), "down", { measuredSizes: measured })?.targetId
    ).toBe("wide-bottom");
    expect(
      findNextNodeInDirection(layer, new Set(["wide-bottom"]), "up", { measuredSizes: measured })?.targetId
    ).toBe("short-top");

    layer.nodes.push(makeNode({ id: "real-right", x: 320, y: 0 }));
    measured.set("real-right", { w: 100, h: 48 });
    expect(
      findNextNodeInDirection(layer, new Set(["short-top"]), "right", { measuredSizes: measured })?.targetId
    ).toBe("real-right");
  });

  it("favors directly linked flowchart neighbors without flying over a much closer neighbor", () => {
    const measured = new Map<string, CardBoxSize>([
      ["start", { w: 120, h: 48 }],
      ["linked-diag", { w: 120, h: 48 }],
      ["unlinked-mid", { w: 120, h: 48 }],
      ["immediate-right", { w: 120, h: 48 }],
      ["far-jump", { w: 120, h: 48 }],
    ]);
    const layer = makeLayer(
      [
        makeNode({ id: "start", x: 0, y: 0 }),
        makeNode({ id: "linked-diag", x: 240, y: 95 }),
        makeNode({ id: "unlinked-mid", x: 260, y: 145 }),
        makeNode({ id: "far-jump", x: 1400, y: 0 }),
      ],
      [
        { id: "e1", from: "start", to: "linked-diag" },
        { id: "e2", from: "start", to: "far-jump" },
      ]
    );

    expect(
      findNextNodeInDirection(layer, new Set(["start"]), "right", { measuredSizes: measured })?.targetId
    ).toBe("linked-diag");

    const immediateLayer = makeLayer(
      [
        makeNode({ id: "start", x: 0, y: 0 }),
        makeNode({ id: "immediate-right", x: 170, y: 0 }),
        makeNode({ id: "far-jump", x: 1400, y: 0 }),
      ],
      [{ id: "e-far", from: "start", to: "far-jump" }]
    );
    expect(
      findNextNodeInDirection(immediateLayer, new Set(["start"]), "right", { measuredSizes: measured })?.targetId
    ).toBe("immediate-right");
  });

  it("lands on the card closest to viewport center when nothing is selected and collapses multi-select cleanly", () => {
    const layer = makeLayer([
      makeNode({ id: "left", x: -600, y: 0 }),
      makeNode({ id: "center", x: 10, y: -10 }),
      makeNode({ id: "right", x: 400, y: 0 }),
    ]);
    const vp: ViewportState = { x: 0, y: 0, scale: 1 };

    const initial = findNextNodeInDirection(layer, new Set(), "right", {
      viewport: vp,
      stageWidth: 1000,
      stageHeight: 700,
    });
    expect(initial?.targetId).toBe("center");

    expect(findNextNodeInDirection(layer, new Set(["left", "center"]), "right")?.targetId).toBe("right");
    expect(findNextNodeInDirection(layer, new Set(["center", "right"]), "right")?.targetId).toBe("right");
  });

  it("respects spotlightChain and focusOnly filtering unless escaping a dimmed card", () => {
    const layer = makeLayer([
      makeNode({ id: "a", x: 0, y: 0, weight: 1 }),
      makeNode({ id: "b-normal", x: 200, y: 0, weight: 0 }),
      makeNode({ id: "c-core", x: 420, y: 0, weight: 1 }),
    ]);

    expect(
      findNextNodeInDirection(layer, new Set(["a"]), "right", { focusOnly: true })?.targetId
    ).toBe("c-core");

    expect(
      findNextNodeInDirection(layer, new Set(["a"]), "right", {
        spotlightChain: { nodeIds: new Set(["a", "c-core"]), edgeIds: new Set() },
      })?.targetId
    ).toBe("c-core");

    expect(
      findNextNodeInDirection(layer, new Set(["b-normal"]), "right", { focusOnly: true })?.targetId
    ).toBe("c-core");
  });
});

describe("spatialNav · computeEnsureNodeVisibleViewport", () => {
  const insets: ViewportSafeInsets = { top: 100, bottom: 90, left: 40, right: 40 };

  it("returns null when the card is already inside the safe area (no camera jitter)", () => {
    const vp: ViewportState = { x: 0, y: 0, scale: 1 };
    const rect = { left: -60, top: -24, right: 60, bottom: 24, w: 120, h: 48, cx: 0, cy: 0 };
    expect(computeEnsureNodeVisibleViewport(vp, rect, 1200, 800, insets)).toBeNull();
  });

  it("pans by the minimal distance preserving scale when the card overflows an edge", () => {
    const vp: ViewportState = { x: 0, y: 0, scale: 1 };
    const rect = { left: 560, top: -24, right: 700, bottom: 24, w: 140, h: 48, cx: 630, cy: 0 };
    const next = computeEnsureNodeVisibleViewport(vp, rect, 1200, 800, insets);
    expect(next).not.toBeNull();
    expect(next?.scale).toBe(1);
    expect(next?.x).toBe(-140);
    expect(next?.y).toBe(0);
    expect(computeEnsureNodeVisibleViewport(next!, rect, 1200, 800, insets)).toBeNull();
  });

  it("centers cards larger than the safe area without NaN or oscillation", () => {
    const vp: ViewportState = { x: 0, y: 0, scale: 2 };
    const wideRect = { left: 100, top: -20, right: 900, bottom: 20, w: 800, h: 40, cx: 500, cy: 0 };
    const next = computeEnsureNodeVisibleViewport(vp, wideRect, 1000, 600, insets);
    expect(next).not.toBeNull();
    expect(Number.isFinite(next!.x)).toBe(true);
    expect(next!.scale).toBe(2);
    expect(computeEnsureNodeVisibleViewport(next!, wideRect, 1000, 600, insets)).toBeNull();
  });
});
