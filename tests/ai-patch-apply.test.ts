import { describe, expect, it } from "vitest";
import type { AIPatchResult } from "../shared/contracts.js";
import type { CanvasLayer, CardNode } from "../shared/types.js";
import { applyAiPatchToLayer, buildLayerContextForAi } from "../src/domain/aiPatchApply.js";
import { estimateCardBox } from "../src/domain/cardBox.js";

function makeCard(id: string, title: string, x: number, y: number, frameId?: string): CardNode {
  return {
    id,
    title,
    html: `<h3>${title}</h3>`,
    x,
    y,
    frameId,
    weight: 0,
    flow: "none",
    done: false,
    children: { nodes: [], edges: [] },
  };
}

function boxesOverlap(a: { x: number; y: number; w: number; h: number }, b: { x: number; y: number; w: number; h: number }): boolean {
  return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
}

describe("aiPatchApply", () => {
  it("builds compact layer context with selectedIds", () => {
    const layer: CanvasLayer = {
      nodes: [makeCard("n1", "卡片一", 100, 100), makeCard("n2", "卡片二", 400, 100)],
      edges: [{ id: "e1", from: "n1", to: "n2", label: "前置" }],
      frames: [{ id: "st1", title: "阶段一", tint: "sky", x: 70, y: 56, w: 580, h: 180 }],
    };
    const ctx = buildLayerContextForAi(layer, new Set(["n2", "nonexistent"]));
    expect(ctx.nodes).toHaveLength(2);
    expect(ctx.edges).toHaveLength(1);
    expect(ctx.frames).toHaveLength(1);
    expect(ctx.selectedIds).toEqual(["n2"]);
  });

  it("preserves existing card positions, expands stage frames, and places added cards without AABB overlap", async () => {
    const n1 = makeCard("n1", "现状调研", 100, 120, "st1");
    const n2 = makeCard("n2", "核心方案", 420, 120, "st1");
    const layer: CanvasLayer = {
      nodes: [n1, n2],
      edges: [{ id: "e1", from: "n1", to: "n2" }],
      frames: [{ id: "st1", title: "一期", tint: "sky", x: 72, y: 76, w: 580, h: 160 }],
    };

    const patch: AIPatchResult = {
      summary: "补充两个审批步骤",
      addNodes: [
        {
          node: makeCard("p1", "安全评审（新增）", 0, 0),
          stageId: "st1",
          afterNodeId: "n1", // intentionally right near n2 to force collision avoidance!
        },
        {
          node: makeCard("p2", "上线灰度验证", 0, 0),
          afterNodeId: "p1",
        },
      ],
      updateNodes: [
        {
          id: "n2",
          appendHtml: "<p>补充预算上限校验</p>",
          weight: 1,
        },
      ],
      addEdges: [
        { id: "pe1", from: "n1", to: "p1", label: "并行" },
        { id: "pe2", from: "p1", to: "p2" },
      ],
      removeEdges: [],
      addStages: [
        { id: "st2", title: "二期发布", tint: "mint", nodes: ["p2"] },
      ],
    };

    const res = await applyAiPatchToLayer(layer, patch);
    expect(res.addedCount).toBe(2);
    expect(res.updatedCount).toBe(1);
    expect(res.nextLayer.nodes).toHaveLength(4);

    // Existing cards retain exact manual coordinates
    const outN1 = res.nextLayer.nodes.find((n) => n.id === "n1")!;
    const outN2 = res.nextLayer.nodes.find((n) => n.id === "n2")!;
    expect(outN1.x).toBe(100);
    expect(outN1.y).toBe(120);
    expect(outN2.x).toBe(420);
    expect(outN2.y).toBe(120);
    expect(outN2.weight).toBe(1);
    expect(outN2.html).toContain("补充预算上限校验");

    // Zero AABB overlap across all 4 cards
    for (let i = 0; i < res.nextLayer.nodes.length; i++) {
      for (let j = i + 1; j < res.nextLayer.nodes.length; j++) {
        const a = res.nextLayer.nodes[i];
        const b = res.nextLayer.nodes[j];
        const boxA = { x: a.x, y: a.y, ...estimateCardBox(a) };
        const boxB = { x: b.x, y: b.y, ...estimateCardBox(b) };
        expect(boxesOverlap(boxA, boxB)).toBe(false);
      }
    }

    // Stage frame st1 expanded to contain p1, and st2 created for p2
    const st1 = res.nextLayer.frames!.find((f) => f.id === "st1")!;
    const p1 = res.nextLayer.nodes.find((n) => n.id === "p1")!;
    const p1Box = estimateCardBox(p1);
    expect(p1.frameId).toBe("st1");
    expect(st1.x).toBeLessThanOrEqual(p1.x);
    expect(st1.y).toBeLessThanOrEqual(p1.y);
    expect(st1.x + st1.w).toBeGreaterThanOrEqual(p1.x + p1Box.w);
    expect(st1.y + st1.h).toBeGreaterThanOrEqual(p1.y + p1Box.h);

    const st2 = res.nextLayer.frames!.find((f) => f.id === "st2")!;
    expect(st2).toBeDefined();
    expect(res.nextLayer.nodes.find((n) => n.id === "p2")!.frameId).toBe("st2");
  });
});
