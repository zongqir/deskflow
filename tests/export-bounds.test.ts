import { describe, expect, it } from "vitest";
import type { CanvasLayer, CardNode } from "../shared/types.js";
import {
  buildLayerExportScene,
  collectExportLegendItems,
  computeExportLegendLayout,
  computeSafeExportPixelRatio,
} from "../src/domain/exportBounds.js";

function mkNode(id: string, title: string, x = 0, y = 0, extra: Partial<CardNode> = {}): CardNode {
  return {
    id,
    html: `<p>${title}</p>`,
    title,
    x,
    y,
    weight: 0,
    flow: "none",
    done: false,
    children: { nodes: [], edges: [] },
    ...extra,
  };
}

describe("exportBounds", () => {
  it("returns null for an empty layer", () => {
    const empty: CanvasLayer = { nodes: [], edges: [], frames: [] };
    expect(buildLayerExportScene({ layer: empty })).toBeNull();
  });

  it("frames nodes, stage frames, unified edges, and wide bend labels within positive canvas bounds", () => {
    const layer: CanvasLayer = {
      nodes: [
        mkNode("root", "主干目标", -200, -100, { weight: 1, frameId: "f1" }),
        mkNode("child", "子分支任务", 20, -100),
        mkNode("other", "下游节点", 260, 120, { flow: "fuzzy" }),
      ],
      edges: [
        { id: "e-child", from: "root", to: "child" },
        {
          id: "e1",
          from: "root",
          to: "other",
          label: "阻塞等待",
          bend: { x: 40, y: 180 },
        },
      ],
      frames: [
        { id: "f1", title: "第一阶段", x: -260, y: -160, w: 320, h: 220, tint: "sky" },
      ],
    };

    const scene = buildLayerExportScene({ layer, padding: 40, targetDpr: 2 });
    expect(scene).not.toBeNull();
    if (!scene) return;

    expect(scene.pixelRatio).toBe(2);
    expect(scene.bounds.width).toBeGreaterThan(500);
    expect(scene.bounds.height).toBeGreaterThan(300);

    for (const n of scene.nodes) {
      expect(n.x).toBeGreaterThanOrEqual(40);
      expect(n.y).toBeGreaterThanOrEqual(40);
      expect(n.x + n.rect.w).toBeLessThanOrEqual(scene.bounds.width - 40 + 1);
      expect(n.y + n.rect.h).toBeLessThanOrEqual(scene.bounds.height - 40 + 1);
    }

    for (const f of scene.frames) {
      expect(f.x).toBeGreaterThanOrEqual(40);
      expect(f.y).toBeGreaterThanOrEqual(40);
      expect(f.x + f.w).toBeLessThanOrEqual(scene.bounds.width - 40 + 1);
      expect(f.y + f.h).toBeLessThanOrEqual(scene.bounds.height - 40 + 1);
    }

    expect(scene.edges.some((e) => e.edge.to === "child")).toBe(true);
    const labeled = scene.edges.find((e) => e.edge.id === "e1");
    expect(labeled).toBeDefined();
    expect(labeled!.mid.x).toBeGreaterThan(0);
    expect(labeled!.mid.y).toBeGreaterThan(0);
    expect(labeled!.mid.x).toBeLessThan(scene.bounds.width);
    expect(labeled!.mid.y).toBeLessThan(scene.bounds.height);
    expect(labeled!.path.startsWith("M ")).toBe(true);
  });

  it("caps pixelRatio on oversized boards to prevent mobile browser OOM", () => {
    expect(computeSafeExportPixelRatio(800, 600, 2)).toBe(2);

    const hugeRatio = computeSafeExportPixelRatio(5000, 4000, 2, 4096, 12_000_000);
    expect(hugeRatio).toBeLessThan(1);
    expect(5000 * hugeRatio).toBeLessThanOrEqual(4096 + 5);
    expect(5000 * hugeRatio * (4000 * hugeRatio)).toBeLessThanOrEqual(12_000_000 + 25_000);
  });

  it("propagates focusOnly dimming consistently to nodes and edges", () => {
    const layer: CanvasLayer = {
      nodes: [
        mkNode("core", "核心卡片", 0, 0, { weight: 1 }),
        mkNode("plain", "普通卡片", 240, 0, { weight: 0 }),
      ],
      edges: [{ id: "e-dim", from: "core", to: "plain" }],
      frames: [],
    };
    const scene = buildLayerExportScene({ layer, focusOnly: true });
    expect(scene).not.toBeNull();
    if (!scene) return;

    expect(scene.nodes.find((n) => n.node.id === "core")?.dimmed).toBe(false);
    expect(scene.nodes.find((n) => n.node.id === "plain")?.dimmed).toBe(true);
    expect(scene.edges[0]?.dimmed).toBe(false);
  });

  it("omits legend on plain boards and wraps on-demand optical legend cleanly on narrow exports", () => {
    const plainLayer: CanvasLayer = {
      nodes: [mkNode("p1", "纯白卡", 0, 0)],
      edges: [],
      frames: [],
    };
    const plainScene = buildLayerExportScene({ layer: plainLayer });
    expect(plainScene?.legend).toBeNull();

    const mixedLayer: CanvasLayer = {
      nodes: [
        mkNode("c1", "核心", 0, 0, { weight: 1 }),
        mkNode("f1", "模糊", 0, 80, { flow: "fuzzy" }),
        mkNode("d1", "了结", 0, 160, { done: true }),
      ],
      edges: [],
      frames: [],
    };
    const mixedScene = buildLayerExportScene({ layer: mixedLayer });
    expect(mixedScene?.legend?.items.map((x) => x.kind)).toEqual(["core", "fuzzy", "done"]);
    expect(mixedScene!.bounds.height).toBeGreaterThan(mixedScene!.legend!.y);

    const allKinds = collectExportLegendItems([
      { node: mkNode("1", "a", 0, 0, { weight: 1 }), rect: { left: 0, top: 0, right: 100, bottom: 40, w: 100, h: 40, cx: 50, cy: 20 }, x: 0, y: 0, dimmed: false },
      { node: mkNode("2", "b", 0, 0, { weight: -1 }), rect: { left: 0, top: 0, right: 100, bottom: 40, w: 100, h: 40, cx: 50, cy: 20 }, x: 0, y: 0, dimmed: false },
      { node: mkNode("3", "c", 0, 0, { flow: "active" }), rect: { left: 0, top: 0, right: 100, bottom: 40, w: 100, h: 40, cx: 50, cy: 20 }, x: 0, y: 0, dimmed: false },
      { node: mkNode("4", "d", 0, 0, { flow: "fuzzy" }), rect: { left: 0, top: 0, right: 100, bottom: 40, w: 100, h: 40, cx: 50, cy: 20 }, x: 0, y: 0, dimmed: false },
      { node: mkNode("5", "e", 0, 0, { flow: "waiting" }), rect: { left: 0, top: 0, right: 100, bottom: 40, w: 100, h: 40, cx: 50, cy: 20 }, x: 0, y: 0, dimmed: false },
      { node: mkNode("6", "f", 0, 0, { done: true }), rect: { left: 0, top: 0, right: 100, bottom: 40, w: 100, h: 40, cx: 50, cy: 20 }, x: 0, y: 0, dimmed: false },
    ]);
    expect(allKinds).toHaveLength(6);
    const narrowLayout = computeExportLegendLayout(allKinds, 240, 200);
    const wideLayout = computeExportLegendLayout(allKinds, 900, 200);
    expect(narrowLayout!.height).toBeGreaterThan(wideLayout!.height);
  });
});
