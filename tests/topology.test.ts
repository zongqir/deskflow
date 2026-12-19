import { describe, expect, it } from "vitest";
import type { Board, CanvasLayer, CardNode } from "../shared/types.js";
import { buildBoardExecutionPlan } from "../src/domain/boardExecution.js";
import {
  analyzeLayerTopology,
  isNodeLitInFrontier,
  isNodeVisibleInFocus,
} from "../src/domain/index.js";

function mkNode(id: string, title = id, extra: Partial<CardNode> = {}): CardNode {
  return {
    id,
    html: `<p>${title}</p>`,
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

describe("topology · single-track frontier & bottleneck engine", () => {
  it("computes actionable frontier, bottlenecks, and live unlocking as upstream nodes complete", () => {
    const layer: CanvasLayer = {
      nodes: [mkNode("a"), mkNode("b"), mkNode("c"), mkNode("d")],
      edges: [
        { id: "e1", from: "a", to: "b" },
        { id: "e2", from: "b", to: "c" },
        { id: "e3", from: "c", to: "d" },
      ],
    };

    const t1 = analyzeLayerTopology(layer);
    expect(t1.hasDependencyFlow).toBe(true);
    expect(t1.actionableIds).toEqual(["a"]);
    expect(t1.blockedIds).toEqual(["b", "c", "d"]);
    expect(t1.byId.get("a")?.isBottleneck).toBe(true);
    expect(t1.byId.get("a")?.blockedDownstream).toBe(3);
    expect(isNodeLitInFrontier(t1.byId.get("a"))).toBe(true);
    expect(isNodeLitInFrontier(t1.byId.get("d"))).toBe(false);

    // Mark A done -> B immediately unlocks as actionable bottleneck blocking 2 downstream items
    layer.nodes[0].done = true;
    const t2 = analyzeLayerTopology(layer);
    expect(t2.actionableIds).toEqual(["b"]);
    expect(t2.blockedIds).toEqual(["c", "d"]);
    expect(t2.byId.get("b")?.isBottleneck).toBe(true);
    expect(t2.byId.get("b")?.blockedDownstream).toBe(2);
    expect(isNodeVisibleInFocus(layer.nodes[0], false, null, "frontier", t2)).toBe(false);
    expect(isNodeVisibleInFocus(layer.nodes[1], false, null, "frontier", t2)).toBe(true);
  });

  it("Scheme C: cascades category containers top-down and restores blocking when marked", () => {
    const layer: CanvasLayer = {
      nodes: [
        mkNode("root", "人员编排分析"),
        mkNode("wu", "吴学明"),
        mkNode("yang", "杨帆"),
        mkNode("yang1", "IDT暂停了"),
        mkNode("yang2", "跟进测试"),
        mkNode("stray", "旁路草稿"),
      ],
      edges: [
        { id: "e1", from: "root", to: "wu" },
        { id: "e2", from: "root", to: "yang" },
        { id: "e3", from: "yang", to: "yang1" },
        { id: "e4", from: "yang", to: "yang2" },
      ],
    };

    const t = analyzeLayerTopology(layer);
    expect(t.hasDependencyFlow).toBe(false);
    expect(t.containerIds).toEqual(["root", "yang"]);
    expect(t.byId.get("root")?.isBottleneck).toBe(false);
    expect(t.byId.get("yang")?.isBottleneck).toBe(false);
    expect(t.blockedIds).toEqual([]);
    expect(t.byId.get("wu")?.unmetUpstreamCount).toBe(0);
    expect(t.byId.get("yang1")?.unmetUpstreamCount).toBe(0);
    expect(t.byId.get("yang2")?.unmetUpstreamCount).toBe(0);
    expect(t.byId.get("stray")?.role).toBe("standalone");
    expect(isNodeLitInFrontier(t.byId.get("stray"))).toBe(false);

    // Any mark on level-1 sub-header immediately turns it into a real blocking bottleneck
    const markVariants: Array<() => void> = [
      () => {
        layer.nodes[2].flow = "active";
      },
      () => {
        layer.nodes[2].weight = 1;
      },
      () => {
        layer.nodes[2].flow = "fuzzy";
      },
      () => {
        layer.nodes[2].deadline = "2026-12-31";
      },
      () => {
        layer.nodes[2].shape = "decision";
      },
    ];
    for (const apply of markVariants) {
      const saved = structuredClone(layer);
      apply();
      const tm = analyzeLayerTopology(layer);
      expect(tm.containerIds).toEqual(["root"]);
      expect(tm.hasDependencyFlow).toBe(true);
      expect(tm.blockedIds).toEqual(["yang1", "yang2"]);
      expect(tm.byId.get("yang")?.isBottleneck).toBe(true);
      Object.assign(layer, saved);
    }

    // Labeling an edge root->yang promotes BOTH endpoints out of containerSet into a real dependency chain
    const labeledRoot = structuredClone(layer);
    labeledRoot.edges[1].label = "阻塞";
    const tLabeledRoot = analyzeLayerTopology(labeledRoot);
    expect(tLabeledRoot.containerIds).toEqual([]);
    expect(tLabeledRoot.hasDependencyFlow).toBe(true);
    expect(tLabeledRoot.byId.get("root")?.isBottleneck).toBe(true);
    expect(tLabeledRoot.blockedIds.sort()).toEqual(["wu", "yang", "yang1", "yang2"]);

    // Labeling an outgoing edge yang->yang1 promotes only yang out of containerSet, keeping root as container
    const labeledSub = structuredClone(layer);
    labeledSub.edges[2].label = "阻塞";
    const tLabeledSub = analyzeLayerTopology(labeledSub);
    expect(tLabeledSub.containerIds).toEqual(["root"]);
    expect(tLabeledSub.hasDependencyFlow).toBe(true);
    expect(tLabeledSub.byId.get("yang")?.isBottleneck).toBe(true);
    expect(tLabeledSub.blockedIds).toEqual(["yang1", "yang2"]);

    // Stamping fuzzy on root immediately turns it into a real stop-gate bottleneck
    layer.nodes[0].flow = "fuzzy";
    const tFuzzy = analyzeLayerTopology(layer);
    expect(tFuzzy.containerIds).toEqual([]);
    expect(tFuzzy.clarifyIds).toEqual(["root"]);
    expect(tFuzzy.byId.get("root")?.isBottleneck).toBe(true);
    expect(tFuzzy.byId.get("root")?.blockedDownstream).toBe(4);
  });

  it("Scheme C: exposes all 7 leaves of a 3-level pure category mindmap as actionable with zero false blockers", () => {
    const layer: CanvasLayer = {
      nodes: [
        mkNode("root", "本周待办事项"),
        mkNode("c1", "工具效果提升"),
        mkNode("c2", "工作思考"),
        mkNode("c3", "人性思考"),
        mkNode("t1", "工具1"),
        mkNode("t2", "工具2"),
        mkNode("t3", "工具3"),
        mkNode("w1", "工作1"),
        mkNode("w2", "工作2"),
        mkNode("h1", "人性1"),
        mkNode("h2", "人性2"),
      ],
      edges: [
        { id: "e1", from: "root", to: "c1" },
        { id: "e2", from: "root", to: "c2" },
        { id: "e3", from: "root", to: "c3" },
        { id: "e4", from: "c1", to: "t1" },
        { id: "e5", from: "c1", to: "t2" },
        { id: "e6", from: "c1", to: "t3" },
        { id: "e7", from: "c2", to: "w1" },
        { id: "e8", from: "c2", to: "w2" },
        { id: "e9", from: "c3", to: "h1" },
        { id: "e10", from: "c3", to: "h2" },
      ],
    };
    const t = analyzeLayerTopology(layer);
    expect(t.hasDependencyFlow).toBe(false);
    expect(t.containerIds).toEqual(["root", "c1", "c2", "c3"]);
    expect(t.blockedIds).toEqual([]);

    const board: Board = {
      id: "b-mindmap",
      name: "本周作战桌",
      archived: false,
      schemaVersion: 2,
      createdAt: "2026-12-19T00:00:00Z",
      updatedAt: "2026-12-19T00:00:00Z",
      root: layer,
    };
    const plan = buildBoardExecutionPlan(board, new Date("2026-12-19T10:00:00+08:00"));
    expect(plan.blocked).toEqual([]);
    expect(plan.actionable.map((i) => i.nodeId).sort()).toEqual(["h1", "h2", "t1", "t2", "t3", "w1", "w2"]);
  });

  it("Scheme C: keeps single chains (outDeg=1) and diamond joins (inDeg>=2) as real dependencies", () => {
    const chainLayer: CanvasLayer = {
      nodes: [mkNode("root"), mkNode("a"), mkNode("b"), mkNode("c")],
      edges: [
        { id: "e1", from: "root", to: "a" },
        { id: "e2", from: "root", to: "c" },
        { id: "e3", from: "a", to: "b" },
      ],
    };
    const tc = analyzeLayerTopology(chainLayer);
    expect(tc.containerIds).toEqual(["root"]);
    expect(tc.hasDependencyFlow).toBe(true);
    expect(tc.actionableIds).toEqual(["a", "c"]);
    expect(tc.blockedIds).toEqual(["b"]);

    const diamondLayer: CanvasLayer = {
      nodes: [
        mkNode("root"),
        mkNode("c1"),
        mkNode("c2"),
        mkNode("l1"),
        mkNode("l2"),
        mkNode("join"),
        mkNode("x"),
        mkNode("y"),
      ],
      edges: [
        { id: "e1", from: "root", to: "c1" },
        { id: "e2", from: "root", to: "c2" },
        { id: "e3", from: "c1", to: "l1" },
        { id: "e4", from: "c1", to: "join" },
        { id: "e5", from: "c2", to: "l2" },
        { id: "e6", from: "c2", to: "join" },
        { id: "e7", from: "join", to: "x" },
        { id: "e8", from: "join", to: "y" },
      ],
    };
    const td = analyzeLayerTopology(diamondLayer);
    expect(td.containerIds).toEqual(["root", "c1", "c2"]);
    expect(td.containerIds).not.toContain("join");
    expect(td.byId.get("join")?.role).toBe("actionable");
    expect(td.blockedIds).toEqual(["x", "y"]);
  });

  it("ignores dashed reference edges, excludes receded branches, and treats fuzzy blockers as stop-gates", () => {
    const layer: CanvasLayer = {
      nodes: [
        mkNode("a", "调研", { done: true }),
        mkNode("b", "接口口径待定", { flow: "fuzzy" }),
        mkNode("c", "主线研发"),
        mkNode("alt", "备选参考"),
        mkNode("drop", "落选方案", { weight: -1 }),
      ],
      edges: [
        { id: "e1", from: "a", to: "b" },
        { id: "e2", from: "b", to: "c" },
        { id: "e3", from: "b", to: "alt", dashed: true },
        { id: "e4", from: "b", to: "drop" },
      ],
    };

    const t = analyzeLayerTopology(layer);
    expect(t.hasDependencyFlow).toBe(true);
    expect(t.clarifyIds).toEqual(["b"]);
    // Only counts active solid child `c` (not dashed `alt`, not receded `drop`) -> still bottleneck because fuzzy + >=1!
    expect(t.byId.get("b")?.blockedDownstream).toBe(1);
    expect(t.byId.get("b")?.isBottleneck).toBe(true);
    expect(t.byId.get("c")?.role).toBe("blocked");
    expect(t.byId.get("alt")?.role).toBe("standalone");
    expect(t.byId.get("drop")?.role).toBe("recede");
  });

  it("stays cycle-safe and disables dependency flow on isolated or flat 1-level scratchpads", () => {
    const isolated: CanvasLayer = {
      nodes: [mkNode("x"), mkNode("y"), mkNode("z")],
      edges: [{ id: "d1", from: "x", to: "y", dashed: true }],
    };
    expect(analyzeLayerTopology(isolated).hasDependencyFlow).toBe(false);

    const cyclic: CanvasLayer = {
      nodes: [mkNode("c1"), mkNode("c2"), mkNode("c3")],
      edges: [
        { id: "e1", from: "c1", to: "c2" },
        { id: "e2", from: "c2", to: "c1" },
        { id: "e3", from: "c2", to: "c3" },
      ],
    };
    const tc = analyzeLayerTopology(cyclic);
    expect(tc.hasDependencyFlow).toBe(true);
    expect(tc.bottleneckIds.length).toBeGreaterThan(0);
    // Cycle bottlenecks stay lit so frontier lens never dims the entire canvas blank
    expect(isNodeLitInFrontier(tc.byId.get("c2"))).toBe(true);
  });

  it("treats waiting nodes as external blockers that stay lit in frontier and block downstream", () => {
    const layer: CanvasLayer = {
      nodes: [
        mkNode("w", "等对方接口审批", { flow: "waiting" }),
        mkNode("d", "联调上线"),
        mkNode("rf", "低优模糊草稿", { weight: -1, flow: "fuzzy" }),
      ],
      edges: [{ id: "e1", from: "w", to: "d" }],
    };
    const t = analyzeLayerTopology(layer);
    expect(t.waitingIds).toEqual(["w"]);
    expect(t.byId.get("w")?.role).toBe("waiting");
    expect(t.byId.get("w")?.isBottleneck).toBe(true);
    expect(t.byId.get("w")?.blockedDownstream).toBe(1);
    expect(isNodeLitInFrontier(t.byId.get("w"))).toBe(true);
    expect(t.byId.get("d")?.role).toBe("blocked");
    // Recede+fuzzy must stay excluded from focus lens (fixes legacy semantic split)
    expect(isNodeVisibleInFocus(layer.nodes[2], true, null)).toBe(false);
    expect(isNodeVisibleInFocus(layer.nodes[0], true, null)).toBe(true);
  });
});
