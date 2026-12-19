import { describe, expect, it } from "vitest";
import type { CanvasLayer, CardNode } from "../shared/types.js";
import { estimateCardBox } from "../src/domain/index.js";
import { collectBoardAllIds, isUntitledBoardName, layoutGeneratedTree } from "../src/domain/aiLayout.js";

function mkCard(id: string, html: string, title: string, extra?: Partial<CardNode>): CardNode {
  return {
    id,
    html,
    title,
    x: 0,
    y: 0,
    weight: 0,
    flow: "none",
    done: false,
    children: { nodes: [], edges: [] },
    ...extra,
  };
}

describe("Phase 2 Web AI generation layout & helpers", () => {
  it("recursively lays out generated root stages and nested children with zero frame/card overlap", async () => {
    const raw: CanvasLayer = {
      nodes: [
        mkCard("n1", "<h3>准备阶段</h3><p>确定预算与日期</p>", "准备阶段", { weight: 1 }),
        mkCard("n2", "<p>订机票与酒店</p>", "订机票与酒店", {
          children: {
            nodes: [
              mkCard("c1", "<p>比价早班航班</p>", "比价早班航班"),
              mkCard("c2", "<p>锁可免费取消房型</p>", "锁可免费取消房型", { flow: "active" }),
            ],
            edges: [{ id: "ec1", from: "c1", to: "c2", label: "同步" }],
            frames: [{ id: "st-sub", title: "预订步骤", x: 0, y: 0, w: 180, h: 110, tint: "mint" }],
          },
        }),
        mkCard("n3", "<p>行前打包清单</p>", "行前打包清单"),
      ],
      edges: [
        { id: "e1", from: "n1", to: "n2", label: "定档" },
        { id: "e2", from: "n2", to: "n3", label: "出发前" },
      ],
      frames: [
        { id: "st-1", title: "阶段一", x: 0, y: 0, w: 180, h: 110, tint: "sky" },
        { id: "st-2", title: "阶段二", x: 0, y: 0, w: 180, h: 110, tint: "amber" },
      ],
    };

    const laid = await layoutGeneratedTree(raw, {
      "st-1": ["n1", "n2"],
      "st-2": ["n3"],
      "st-sub": ["c1", "c2"],
    });

    // Root stages do not overlap and progress left-to-right
    const [f1, f2] = laid.frames!;
    expect(f1.x + f1.w).toBeLessThan(f2.x);

    // Every root card stays strictly inside its stage frame (Top-Left coordinates)
    const n1 = laid.nodes.find((n) => n.id === "n1")!;
    const n2 = laid.nodes.find((n) => n.id === "n2")!;
    const n3 = laid.nodes.find((n) => n.id === "n3")!;
    expect(n1.x + estimateCardBox(n1).w).toBeLessThanOrEqual(f1.x + f1.w);
    expect(n2.x + estimateCardBox(n2).w).toBeLessThanOrEqual(f1.x + f1.w);
    expect(n3.x).toBeGreaterThanOrEqual(f2.x);

    // Nested children also got laid out and contained in their stage frame
    const [c1, c2] = n2.children.nodes;
    const subFrame = n2.children.frames![0];
    expect(c1.x).not.toBe(c2.x);
    expect(c1.x).toBeGreaterThanOrEqual(subFrame.x);
    expect(c2.x + estimateCardBox(c2).w).toBeLessThanOrEqual(subFrame.x + subFrame.w);

    // collectBoardAllIds collects root + nested nodes & frames
    const allIds = collectBoardAllIds(laid);
    expect(allIds).toEqual(expect.arrayContaining(["n1", "n2", "n3", "c1", "c2", "st-1", "st-2", "st-sub"]));
  });

  it("accounts for core font scale, heading, inline code, and taskList width within 280px CSS cap", () => {
    const plain = mkCard("p", "<p>校验权限</p>", "校验权限");
    const richCore = mkCard(
      "rc",
      '<h3>异步任务接口 <code>/api/ai/jobs</code></h3><ul data-type="taskList"><li data-type="taskItem" data-checked="false"><p>并发锁与限额</p></li></ul>',
      "异步任务接口 /api/ai/jobs",
      { weight: 1 }
    );
    const plainBox = estimateCardBox(plain);
    const coreBox = estimateCardBox(richCore);
    expect(coreBox.w).toBeGreaterThan(plainBox.w);
    expect(coreBox.w).toBeLessThanOrEqual(280);
    expect(coreBox.h).toBeGreaterThan(plainBox.h);
  });

  it("recognizes untitled placeholder board names safely", () => {
    expect(isUntitledBoardName("未命名盘面")).toBe(true);
    expect(isUntitledBoardName("新盘面 2")).toBe(true);
    expect(isUntitledBoardName("")).toBe(true);
    expect(isUntitledBoardName("周末京都行程")).toBe(false);
  });
});
