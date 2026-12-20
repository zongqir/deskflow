import { describe, expect, it } from "vitest";
import type { CanvasLayer, CardNode } from "../shared/types.js";
import { buildMobileOutline, filterCollapsedRows } from "../src/domain/mobileOutline.js";
import { flattenMobileOutlineRows } from "../src/components/MobileVirtualList.js";

function makeNode(
  id: string,
  title: string,
  x: number,
  y: number,
  extra: Partial<CardNode> = {}
): CardNode {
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

describe("buildMobileOutline — graph-aware mobile projection", () => {
  it("preserves parent-before-child hierarchy even when parents are vertically centered", () => {
    // Mirrors real board topology where layoutPureTree centers parent Y among its children
    const layer: CanvasLayer = {
      nodes: [
        makeNode("staff", "人员编排分析", -25, -346),
        makeNode("p1", "吴学明", 140, -486),
        makeNode("p1-note", "暂时没时间", 299, -486),
        makeNode("p2", "杨乐", 133, -416),
        makeNode("p3", "杨帆", 133, -346),
        makeNode("p3-note", "IDT暂停了", 296, -346),
        makeNode("p4", "延顺", 133, -241),
        makeNode("p4-a", "测试", 278, -276),
        makeNode("p4-b", "可以", 278, -206),
        makeNode("p5", "傅立", 133, -171),
        makeNode("work", "工作事项分析", -25, 67),
        makeNode("w1", "S1接口对齐", 155, -73),
        makeNode("w2", "资产发现", 147, 67),
        makeNode("w3", "OOM问题", 151, 207),
      ],
      edges: [
        { id: "e1", from: "staff", to: "p1" },
        { id: "e2", from: "staff", to: "p2" },
        { id: "e3", from: "staff", to: "p3" },
        { id: "e4", from: "staff", to: "p4" },
        { id: "e5", from: "staff", to: "p5" },
        { id: "e6", from: "p1", to: "p1-note" },
        { id: "e7", from: "p3", to: "p3-note" },
        { id: "e8", from: "p4", to: "p4-a" },
        { id: "e9", from: "p4", to: "p4-b" },
        { id: "e10", from: "work", to: "w1" },
        { id: "e11", from: "work", to: "w2" },
        { id: "e12", from: "work", to: "w3" },
      ],
    };

    const res = buildMobileOutline(layer, "outline");
    expect(res.summary.hasEdges).toBe(true);
    expect(res.groups).toHaveLength(2);
    expect(res.groups[0].kind).toBe("tree");
    expect(res.groups[1].kind).toBe("tree");

    expect(res.groups[0].rows.map((r) => [r.node.title, r.depth])).toEqual([
      ["人员编排分析", 0],
      ["吴学明", 1],
      ["暂时没时间", 2],
      ["杨乐", 1],
      ["杨帆", 1],
      ["IDT暂停了", 2],
      ["延顺", 1],
      ["测试", 2],
      ["可以", 2],
      ["傅立", 1],
    ]);

    expect(res.groups[1].rows.map((r) => [r.node.title, r.depth])).toEqual([
      ["工作事项分析", 0],
      ["S1接口对齐", 1],
      ["资产发现", 1],
      ["OOM问题", 1],
    ]);

    // No redundant upstream spam on single-parent tree nodes
    for (const g of res.groups) {
      for (const row of g.rows) {
        expect(row.extraUpstream).toHaveLength(0);
      }
    }
    expect(res.groups[0].rows[0].childCount).toBe(5);
    expect(res.groups[0].rows[0].descendantCount).toBe(9);
  });

  it("handles converging multi-parent DAG without losing or duplicating nodes", () => {
    const layer: CanvasLayer = {
      nodes: [
        makeNode("a", "砍掉二期模块", -200, -60, { weight: 1 }),
        makeNode("b", "压测基线数据", -180, 95, { flow: "fuzzy" }),
        makeNode("c", "补齐降级容灾方案", 160, -50, { weight: 1 }),
      ],
      edges: [
        { id: "e1", from: "a", to: "c", label: "前置" },
        { id: "e2", from: "b", to: "c", label: "卡点" },
      ],
    };

    const res = buildMobileOutline(layer, "outline");
    const allIds = res.groups.flatMap((g) => g.rows.map((r) => r.node.id));
    expect(allIds.sort()).toEqual(["a", "b", "c"]);
    expect(new Set(allIds).size).toBe(3);

    const rowC = res.groups.flatMap((g) => g.rows).find((r) => r.node.id === "c")!;
    expect(rowC.parentId).toBe("a");
    expect(rowC.edgeLabel).toBe("前置");
    expect(rowC.extraUpstream).toEqual([{ id: "b", title: "压测基线数据", label: "卡点" }]);
  });

  it("is cycle-safe and emits every node in a directed cycle exactly once", () => {
    const layer: CanvasLayer = {
      nodes: [
        makeNode("a", "阶段A", 0, 0),
        makeNode("b", "阶段B", 200, 0),
        makeNode("c", "阶段C", 100, 140),
      ],
      edges: [
        { id: "e1", from: "a", to: "b" },
        { id: "e2", from: "b", to: "c" },
        { id: "e3", from: "c", to: "a", label: "回环" },
      ],
    };

    const res = buildMobileOutline(layer, "outline");
    const rows = res.groups.flatMap((g) => g.rows);
    expect(rows.map((r) => r.node.id)).toEqual(["a", "b", "c"]);
    expect(rows[0].extraUpstream).toEqual([{ id: "c", title: "阶段C", label: "回环" }]);
  });

  it("preserves ancestorTrail in focus lens and separates standalone core cards in mixed boards", () => {
    const now = new Date("2026-12-17T08:00:00Z");
    const layer: CanvasLayer = {
      nodes: [
        makeNode("hot", "线上报警排查", 240, -115, { weight: 1, deadline: "2026-12-18" }),
        makeNode("root", "项目排期", -200, 0),
        makeNode("leaf", "阻塞项确认", 120, 0, { flow: "fuzzy" }),
        makeNode("act", "正在推进的事项", 120, 80, { flow: "active" }),
        makeNode("wait", "等外部回信", 120, 140, { flow: "waiting" }),
        makeNode("lowFuzzy", "弱化且模糊", 260, 160, { weight: -1, flow: "fuzzy" }),
        makeNode("low", "补工时", 260, 200, { weight: -1 }),
        makeNode("fin", "已完结任务", 0, 300, { done: true }),
      ],
      edges: [{ id: "e1", from: "root", to: "leaf", label: "卡点" }],
    };

    const outline = buildMobileOutline(layer, "outline", now);
    expect(outline.groups.map((g) => g.kind)).toEqual(["priority", "tree", "standalone"]);
    expect(outline.groups[0].title).toBeUndefined();
    expect(outline.groups[0].rows[0].node.id).toBe("hot");
    expect(outline.doneNodes).toHaveLength(1);

    const focus = buildMobileOutline(layer, "focus", now);
    // lowFuzzy (weight=-1, flow="fuzzy") must NOT leak into focus!
    expect(focus.summary.focusCount).toBe(4);
    expect(focus.groups.find((g) => g.id === "focus-active")?.rows[0]?.node.id).toBe("act");
    expect(focus.groups.find((g) => g.id === "focus-waiting")?.rows[0]?.node.id).toBe("wait");
    const fuzzyRow = focus.groups.find((g) => g.id === "focus-fuzzy")?.rows[0];
    expect(fuzzyRow?.node.id).toBe("leaf");
    expect(fuzzyRow?.ancestorTrail).toEqual(["项目排期"]);
    expect(focus.groups.flatMap((g) => g.rows).some((r) => r.node.id === "lowFuzzy")).toBe(false);
  });

  it("preserves tree hierarchy inside stage frames and collapses branches cleanly", () => {
    const layer: CanvasLayer = {
      nodes: [
        { ...makeNode("r", "调研", 50, 50), frameId: "f1" },
        { ...makeNode("c1", "访谈", 180, 30), frameId: "f1" },
        { ...makeNode("c2", "竞品", 180, 90), frameId: "f1" },
        makeNode("out", "外部事项", 500, 50),
      ],
      edges: [
        { id: "e1", from: "r", to: "c1" },
        { id: "e2", from: "r", to: "c2" },
      ],
      frames: [{ id: "f1", title: "第一阶段", x: 0, y: 0, w: 320, h: 180, tint: "mint" }],
    };

    const stage = buildMobileOutline(layer, "stage");
    expect(stage.groups).toHaveLength(2);
    expect(stage.groups[0].tint).toBe("mint");
    expect(stage.groups[0].rows.map((r) => [r.node.id, r.depth])).toEqual([
      ["r", 0],
      ["c1", 1],
      ["c2", 1],
    ]);

    const collapsed = filterCollapsedRows(stage.groups[0].rows, new Set(["r"]));
    expect(collapsed.map((r) => r.node.id)).toEqual(["r"]);
  });

  it("projects single-track edge trees and explicit frameId membership directly without geometry guesses", () => {
    const layer: CanvasLayer = {
      nodes: [
        makeNode("root", "ASM人员规划", 0, 0, { frameId: "f1" }),
        makeNode("b", "杨乐", 180, -40, { frameId: "f1" }),
        makeNode("a", "吴学明", 180, 10, { frameId: "f1" }),
        makeNode("fin", "已完结子项", 180, 50, { done: true, frameId: "f1" }),
      ],
      edges: [
        { id: "e1", from: "root", to: "b" },
        { id: "e2", from: "root", to: "a", label: "核心" },
        { id: "e3", from: "root", to: "fin" },
      ],
      frames: [{ id: "f1", title: "编排阶段", x: -1000, y: -1000, w: 200, h: 120, tint: "sky" }],
    };

    const outline = buildMobileOutline(layer, "outline");
    expect(outline.summary.hasEdges).toBe(true);
    expect(outline.groups).toHaveLength(1);
    expect(outline.groups[0].rows.map((r) => [r.node.id, r.depth])).toEqual([
      ["root", 0],
      ["b", 1],
      ["a", 1],
    ]);
    expect(outline.groups[0].rows[2].edgeLabel).toBe("核心");
    expect(outline.doneNodes[0].parentTitle).toBe("ASM人员规划");

    // Stage lens assigns all explicit frameId members to f1 even though stored frame rect is far away
    const stage = buildMobileOutline(layer, "stage");
    expect(stage.groups).toHaveLength(1);
    expect(stage.groups[0].rows.map((r) => r.node.id)).toEqual(["root", "b", "a"]);
  });

  it("hides stage lens when all stage frames are empty of active nodes", () => {
    const layer: CanvasLayer = {
      nodes: [
        makeNode("a", "独立核心卡", 600, 600, { weight: 1, flow: "fuzzy" }),
        makeNode("b", "已完成卡", 50, 50, { done: true }),
      ],
      edges: [],
      frames: [{ id: "f-empty", title: "空阶段框", x: 0, y: 0, w: 200, h: 160, tint: "sky" }],
    };

    const res = buildMobileOutline(layer, "outline");
    expect(res.summary.hasFrames).toBe(false);
    const stageFallback = buildMobileOutline(layer, "stage");
    expect(stageFallback.groups.every((g) => g.kind !== "stage")).toBe(true);
  });

  it("flattens groups, respects collapsed branches, and toggles done section rows", () => {
    const layer: CanvasLayer = {
      nodes: [
        makeNode("r", "主线", 0, 0),
        makeNode("c1", "子项一", 180, 0),
        makeNode("c2", "子项二", 180, 60),
        makeNode("d1", "已完成", 0, 200, { done: true }),
      ],
      edges: [
        { id: "e1", from: "r", to: "c1" },
        { id: "e2", from: "r", to: "c2" },
      ],
    };
    const outline = buildMobileOutline(layer, "outline");
    const expanded = flattenMobileOutlineRows(outline.groups, new Set(), "outline", outline.doneNodes, false);
    expect(expanded.map((it) => it.kind)).toEqual(["card", "card", "card", "done-toggle"]);

    const collapsed = flattenMobileOutlineRows(outline.groups, new Set(["r"]), "outline", outline.doneNodes, false);
    expect(collapsed.map((it) => it.kind)).toEqual(["card", "done-toggle"]);

    const withDone = flattenMobileOutlineRows(outline.groups, new Set(["r"]), "outline", outline.doneNodes, true);
    expect(withDone.map((it) => it.kind)).toEqual(["card", "done-toggle", "done-card"]);
  });
});
