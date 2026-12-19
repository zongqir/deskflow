import { describe, expect, it } from "vitest";
import type { CanvasLayer, CardNode } from "../shared/types.js";
import { autoLayoutLayer } from "../src/domain/autoLayout.js";
import {
  alignNodesCleanly,
  appendBalancedChild,
  captureRootSnapshot,
  deleteNodesPreservingTrees,
  diffRootShifts,
  estimateCardBox,
  resolveGrowthCollisions,
  resolveLayerGeometry,
  revertExternalCollisionShifts,
  spawnChildAtPort,
} from "../src/domain/index.js";

function mkCard(id: string, title: string, x = 0, y = 0, extra?: Partial<CardNode>): CardNode {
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

function assertZeroNodeOverlap(layer: CanvasLayer) {
  const resolved = resolveLayerGeometry(layer);
  const ids = layer.nodes.map((n) => n.id);
  for (let i = 0; i < ids.length; i++) {
    for (let j = i + 1; j < ids.length; j++) {
      const a = resolved.rects.get(ids[i])!;
      const b = resolved.rects.get(ids[j])!;
      const ox = a.left < b.right && a.right > b.left;
      const oy = a.top < b.bottom && a.bottom > b.top;
      expect(ox && oy, `cards ${ids[i]} and ${ids[j]} overlapped`).toBe(false);
    }
  }
}

describe("Single-track structural layout & edit invariants", () => {
  it("pushes side-by-side trees/StageFrames horizontally (+X) and rolls back to 0px on Esc cancel", () => {
    const layer: CanvasLayer = {
      nodes: [
        mkCard("r1", "左区主题", 0, 100, { frameId: "f1" }),
        mkCard("r2", "右区主题", 290, 100, { frameId: "f2" }),
      ],
      edges: [],
      frames: [
        { id: "f1", title: "阶段左", x: -28, y: 56, w: 180, h: 120 },
        { id: "f2", title: "阶段右", x: 262, y: 56, w: 180, h: 120 },
      ],
    };

    const origR2X = layer.nodes[1].x;
    const origR2Y = layer.nodes[1].y;
    const origF2X = layer.frames![1].x;
    const origF2Y = layer.frames![1].y;

    const snap = captureRootSnapshot(layer);
    const r1 = layer.nodes[0];
    const c1 = appendBalancedChild(layer, r1, "c1", undefined, undefined, "right");
    c1.html = "<p>很长的右扩分支卡片内容</p>";
    c1.title = "很长的右扩分支卡片内容";
    resolveGrowthCollisions(layer, c1.id, estimateCardBox);
    const shifts = diffRootShifts(snap, layer, "c1");

    const r2 = layer.nodes.find((n) => n.id === "r2")!;
    const f2 = layer.frames![1];
    expect(r2.x).toBeGreaterThan(origR2X);
    expect(r2.y).toBe(origR2Y);
    expect(f2.x).toBeGreaterThan(origF2X);
    expect(f2.y).toBe(origF2Y);

    const resolved = resolveLayerGeometry(layer);
    const fr1 = resolved.frameRects.get("f1")!;
    const fr2 = resolved.frameRects.get("f2")!;
    expect(fr1.x + fr1.w).toBeLessThan(fr2.x);
    assertZeroNodeOverlap(layer);

    deleteNodesPreservingTrees(layer, new Set(["c1"]));
    revertExternalCollisionShifts(layer, shifts);
    expect(r2.x).toBe(origR2X);
    expect(r2.y).toBe(origR2Y);
    expect(f2.x).toBe(origF2X);
    expect(f2.y).toBe(origF2Y);
  });

  it("repeated inward opposite-side branch spawns stack vertically in one column instead of horizontal train", () => {
    const layer: CanvasLayer = {
      nodes: [mkCard("root", "主干", 0, 100)],
      edges: [],
    };
    const p3 = appendBalancedChild(layer, layer.nodes[0], "p3", undefined, undefined, "right");
    p3.html = "<p>右子</p>";
    p3.title = "右子";

    const in1 = spawnChildAtPort(layer, p3, "in1", "left");
    in1.html = "<p>内向一</p>";
    const in2 = spawnChildAtPort(layer, p3, "in2", "left");
    in2.html = "<p>内向二</p>";

    expect(in2.x).toBe(in1.x);
    expect(in2.y).toBeGreaterThan(in1.y + estimateCardBox(in1).h);
    assertZeroNodeOverlap(layer);
  });

  it("unbounded top-port AABB placement supports >14 siblings and tall top-port edit lifts upward clear of parent", () => {
    const layer: CanvasLayer = {
      nodes: [mkCard("p", "核心母卡", 0, 200)],
      edges: [],
    };
    const parent = layer.nodes[0];
    for (let i = 0; i < 15; i++) {
      const k = spawnChildAtPort(layer, parent, `top-${i}`, "top");
      k.html = `<p>上方宽卡片内容编号 ${i + 1}</p>`;
      k.title = `上方宽卡片内容编号 ${i + 1}`;
    }
    assertZeroNodeOverlap(layer);

    const firstTop = layer.nodes.find((n) => n.id === "top-0")!;
    firstTop.html = "<p>第一行</p><p>第二行</p><p>第三行</p><p>第四行很长很长</p>";
    firstTop.title = "第一行";
    resolveGrowthCollisions(layer, firstTop.id, estimateCardBox);
    expect(firstTop.y + estimateCardBox(firstTop).h).toBeLessThanOrEqual(parent.y);
  });

  it("DAG autoLayoutLayer arranges merged branches with zero overlap and zero ownership conversion needed", async () => {
    const layer: CanvasLayer = {
      nodes: [mkCard("r", "根", 0, 0)],
      edges: [],
    };
    const a = appendBalancedChild(layer, layer.nodes[0], "a", undefined, undefined, "right");
    a.html = "<p>分支A</p>";
    const b = appendBalancedChild(layer, layer.nodes[0], "b", undefined, undefined, "right");
    b.html = "<p>分支B</p>";
    const merge = mkCard("m", "汇合点", 420, 40);
    layer.nodes.push(merge);
    layer.edges.push({ id: "ea", from: "a", to: "m" }, { id: "eb", from: "b", to: "m" });

    expect(await autoLayoutLayer(layer)).toBe(true);
    assertZeroNodeOverlap(layer);
  });

  it("deleting middle tree nodes splices surviving descendants into exact reading-order slots with 0px left alignment", () => {
    const layer: CanvasLayer = {
      nodes: [mkCard("root", "根", 0, 0)],
      edges: [],
    };
    const root = layer.nodes[0];
    const a = appendBalancedChild(layer, root, "a", undefined, undefined, "right");
    a.html = "<p>甲</p>";
    const b = appendBalancedChild(layer, root, "b", undefined, undefined, "right");
    b.html = "<p>乙</p>";
    const c = appendBalancedChild(layer, root, "c", undefined, undefined, "right");
    c.html = "<p>丙</p>";
    const b1 = appendBalancedChild(layer, b, "b1");
    b1.html = "<p>乙1</p>";
    const b2 = appendBalancedChild(layer, b, "b2");
    b2.html = "<p>乙2</p>";
    const b1a = appendBalancedChild(layer, b1, "b1a");
    b1a.html = "<p>乙1子</p>";

    deleteNodesPreservingTrees(layer, new Set(["b"]));
    const rootKids1 = layer.edges
      .filter((e) => e.from === "root")
      .map((e) => layer.nodes.find((n) => n.id === e.to)!)
      .sort((x, y) => x.y - y.y);
    expect(rootKids1.map((n) => n.id)).toEqual(["a", "b1", "b2", "c"]);
    const r1 = resolveLayerGeometry(layer).rects;
    expect(r1.get("a")!.left).toBe(r1.get("b1")!.left);

    deleteNodesPreservingTrees(layer, new Set(["b1"]));
    const rootKids2 = layer.edges
      .filter((e) => e.from === "root")
      .map((e) => layer.nodes.find((n) => n.id === e.to)!)
      .sort((x, y) => x.y - y.y);
    expect(rootKids2.map((n) => n.id)).toEqual(["a", "b1a", "b2", "c"]);
    assertZeroNodeOverlap(layer);
  });

  it("alignNodesCleanly aligns ANY 2+ selected cards cleanly without overlap", () => {
    const layer: CanvasLayer = {
      nodes: [
        mkCard("n1", "卡片一", 10, 0),
        mkCard("n2", "卡片二", 40, 20),
        mkCard("n3", "卡片三", 25, 110),
      ],
      edges: [],
    };
    expect(alignNodesCleanly(layer, ["n1", "n2", "n3"])).toBe("vertical");
    expect(layer.nodes[0].x).toBe(10);
    expect(layer.nodes[1].x).toBe(10);
    expect(layer.nodes[2].x).toBe(10);
    assertZeroNodeOverlap(layer);
  });
});
