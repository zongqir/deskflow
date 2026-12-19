import { describe, expect, it } from "vitest";
import type { CanvasLayer, CardNode } from "../shared/types.js";
import { estimateCardBox, getNodeRect } from "../src/domain/cardBox.js";
import { computeBoxSnapGuides } from "../src/domain/dragSnap.js";
import { appendBalancedChild } from "../src/domain/branchLayout.js";
import { resolveGrowthCollisions } from "../src/domain/growthCollision.js";
import { refitStageFrames, resolveLayerGeometry } from "../src/domain/layerGeometry.js";
import { autoLayoutLayer } from "../src/domain/autoLayout.js";

function mkNode(id: string, title: string, x: number, y: number, extra?: Partial<CardNode>): CardNode {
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

function assertZeroOverlap(layer: CanvasLayer) {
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

describe("single-track snap guides, universal growth push-away & StageFrame fit", () => {
  it("snaps along all 6 box edges (left/center/right & top/middle/bottom) and equal-gap spacing", () => {
    const a = getNodeRect({ x: 100, y: 50 }, { w: 120, h: 48 }); // left=100, right=220
    const b = getNodeRect({ x: 260, y: 50 }, { w: 120, h: 48 }); // gap = 40, left=260, right=380

    const leftSnap = computeBoxSnapGuides(
      getNodeRect({ x: 104, y: 200 }, { w: 80, h: 48 }),
      [a, b],
      6
    );
    expect(leftSnap.dx).toBe(-4);
    expect(leftSnap.guides?.vertical).toEqual([100]);

    const rightSnap = computeBoxSnapGuides(
      getNodeRect({ x: 143, y: 200 }, { w: 80, h: 48 }),
      [a, b],
      6
    );
    expect(rightSnap.dx).toBe(-3);
    expect(rightSnap.guides?.vertical).toEqual([220]);

    const gapSnap = computeBoxSnapGuides(
      getNodeRect({ x: 423, y: 52 }, { w: 100, h: 48 }),
      [a, b],
      6
    );
    expect(gapSnap.dx).toBe(-3);
    expect(gapSnap.dy).toBe(-2);
  });

  it("pushes right children rightward and bottom siblings downward when any card grows on edit (pure tree + DAG + cross-tree)", () => {
    const layer: CanvasLayer = {
      nodes: [
        mkNode("root", "主干", 0, 100),
        mkNode("otherTree", "下方独立主题", 180, 260),
      ],
      edges: [],
    };
    const root = layer.nodes[0];
    const b1 = appendBalancedChild(layer, root, "b1", undefined, undefined, "right");
    b1.html = "<p>短</p>";
    b1.title = "短";
    const b2 = appendBalancedChild(layer, root, "b2", "b1", undefined, "right");
    b2.html = "<p>下兄弟</p>";
    b2.title = "下兄弟";
    const child = appendBalancedChild(layer, b1, "child", undefined, undefined, "right");
    child.html = "<p>右侧下游</p>";
    child.title = "右侧下游";
    // Add a multi-parent cross edge turning it into a DAG (single-track handles it identically!)
    layer.edges.push({ id: "e-cross", from: "b2", to: "child" });

    // Place child tightly to the right of b1 and b2 tightly below b1
    const b1BoxBefore = estimateCardBox(b1);
    child.x = b1.x + b1BoxBefore.w + 36;
    child.y = b1.y;
    b2.x = b1.x;
    b2.y = b1.y + b1BoxBefore.h + 28;
    const origChildX = child.x;
    const origB2Y = b2.y;

    // Grow b1 significantly wider AND taller
    b1.html = "<p>这是一段非常长非常长的多行卡片内容第一行</p><p>第二行继续撑高卡片高度</p><p>第三行确保彻底向下扩展</p><p>第四行触发级联避让</p>";
    b1.title = "这是一段非常长非常长的多行卡片内容第一行";

    expect(resolveGrowthCollisions(layer, "b1", estimateCardBox)).toBe(true);
    expect(child.x).toBeGreaterThan(origChildX);
    expect(b2.y).toBeGreaterThan(origB2Y);
    assertZeroOverlap(layer);
  });

  it("shifts a left-side branch child leftward clear of its right-side parent when growing wider (symmetry)", () => {
    const layer: CanvasLayer = {
      nodes: [
        mkNode("root", "中心节点", 300, 100),
        mkNode("leftChild", "左", 180, 100),
        mkNode("leftGrand", "左孙", 20, 100),
      ],
      edges: [
        { id: "e1", from: "root", to: "leftChild" },
        { id: "e2", from: "leftChild", to: "leftGrand" },
      ],
    };
    const rootX = layer.nodes[0].x;
    const leftChild = layer.nodes[1];
    const leftGrand = layer.nodes[2];
    const origGrandX = leftGrand.x;

    leftChild.html = "<p>左侧卡片写得很长很长很长导致向右溢出到父卡边界</p>";
    leftChild.title = "左侧卡片写得很长很长很长导致向右溢出到父卡边界";

    expect(resolveGrowthCollisions(layer, "leftChild", estimateCardBox)).toBe(true);
    // Root stays put; leftChild shifts left clear of root; leftGrand cascades further left!
    expect(layer.nodes[0].x).toBe(rootX);
    expect(leftChild.x + estimateCardBox(leftChild).w).toBeLessThanOrEqual(rootX - 28);
    expect(leftGrand.x).toBeLessThan(origGrandX);
    assertZeroOverlap(layer);
  });

  it("tightly shrinks StageFrame when member text shortens and prevents partial autoLayout from crushing external cards", async () => {
    const layer: CanvasLayer = {
      nodes: [
        mkNode("a", "超长文字卡片一行两行三行撑大底框", 0, 0, { frameId: "f1" }),
        mkNode("b", "同组卡片", 260, 0, { frameId: "f1" }),
        mkNode("ext", "外部未选中卡片", 190, 40),
      ],
      edges: [{ id: "e1", from: "a", to: "b" }],
      frames: [{ id: "f1", title: "阶段一", x: -28, y: -44, w: 600, h: 300 }],
    };

    // Shorten card `a` -> StageFrame shrinks tightly instead of staying stuck at 600x300
    layer.nodes[0].html = "<p>短</p>";
    layer.nodes[0].title = "短";
    refitStageFrames(layer);
    expect(layer.frames![0].h).toBeLessThan(200);

    // Partial auto-layout on {a, b} must not overlap unselected external card `ext`
    expect(await autoLayoutLayer(layer, undefined, new Set(["a", "b"]))).toBe(true);
    assertZeroOverlap(layer);
  });
});
