import { describe, expect, it } from "vitest";
import type { Board, CanvasLayer, CardNode, EdgeItem, StageFrame } from "../shared/types.js";
import {
  alignNodesCleanly,
  applyCommittedNodeMoves,
  canNodeFoldBranch,
  computeFitViewport,
  computeProxyEdgePartition,
  deleteNodesPreservingTrees,
  findNextNodeInDirection,
  getFoldedSubtreeIdsForNodes,
  groupSelectedIntoStageFrame,
  resolveNodeFoldState,
  revealHiddenNodeInLayer,
  selectAllLayerNodeIds,
  syncFrameMembershipForRect,
  unfoldNodeAndSeparate,
} from "../src/domain/index.js";
import { autoLayoutLayer } from "../src/domain/autoLayout.js";
import { buildLayerExportScene } from "../src/domain/exportBounds.js";
import { threeWayMergeBoard } from "../src/domain/boardMerge.js";

function makeNode(
  id: string,
  x: number,
  y: number,
  extra: Partial<CardNode> = {}
): CardNode {
  return {
    id,
    html: `<p>${extra.title ?? id}</p>`,
    title: extra.title ?? id,
    x,
    y,
    weight: 0,
    flow: "none",
    done: false,
    children: { nodes: [], edges: [] },
    ...extra,
  };
}

function makeEdge(id: string, from: string, to: string, extra: Partial<EdgeItem> = {}): EdgeItem {
  return { id, from, to, ...extra };
}

function makeBoard(layer: CanvasLayer): Board {
  return {
    id: "b-fold",
    name: "Fold Test",
    archived: false,
    createdAt: "2026-12-20T00:00:00.000Z",
    updatedAt: "2026-12-20T00:00:00.000Z",
    schemaVersion: 2,
    root: layer,
  };
}

describe("Node Branch Folding (CardNode.collapsed)", () => {
  it("folds pure trees, computes optical summary stats, and tracks left vs right badgeSide", () => {
    const layer: CanvasLayer = {
      nodes: [
        makeNode("root", 400, 100, { collapsed: true }),
        makeNode("c1", 680, 40, { weight: 1, flow: "active" }),
        makeNode("c2", 680, 160, { flow: "waiting" }),
        makeNode("gc1", 960, 40, { done: true }),
        makeNode("leftRoot", 400, 400, { collapsed: true }),
        makeNode("l1", 100, 400, { done: true }),
      ],
      edges: [
        makeEdge("e1", "root", "c1"),
        makeEdge("e2", "root", "c2"),
        makeEdge("e3", "c1", "gc1"),
        makeEdge("e4", "leftRoot", "l1"),
      ],
    };

    const state = resolveNodeFoldState(layer);
    expect(Array.from(state.hiddenNodeIds).sort()).toEqual(["c1", "c2", "gc1", "l1"]);

    const rightStats = state.statsByCollapsedId.get("root");
    expect(rightStats).toBeDefined();
    expect(rightStats?.total).toBe(3);
    expect(rightStats?.core).toBe(1);
    expect(rightStats?.active).toBe(1);
    expect(rightStats?.waiting).toBe(1);
    expect(rightStats?.done).toBe(1);
    expect(rightStats?.allDone).toBe(false);
    expect(rightStats?.badgeSide).toBe("right");

    const leftStats = state.statsByCollapsedId.get("leftRoot");
    expect(leftStats?.total).toBe(1);
    expect(leftStats?.allDone).toBe(true);
    expect(leftStats?.badgeSide).toBe("left");
  });

  it("protects multi-parent DAG diamond joins and projects proxy edges across boundary", () => {
    // A (collapsed) -> B -> M -> N, while external visible X -> M
    const layer: CanvasLayer = {
      nodes: [
        makeNode("A", 0, 0, { collapsed: true }),
        makeNode("B", 240, 0),
        makeNode("X", 0, 200),
        makeNode("M", 500, 100),
        makeNode("N", 760, 100),
      ],
      edges: [
        makeEdge("e-ab", "A", "B"),
        makeEdge("e-bm", "B", "M", { label: "handoff" }),
        makeEdge("e-xm", "X", "M"),
        makeEdge("e-mn", "M", "N"),
      ],
    };

    const state = resolveNodeFoldState(layer);
    expect(Array.from(state.hiddenNodeIds)).toEqual(["B"]);
    expect(state.foldedRootByHiddenId.get("B")).toBe("A");

    const proxy = computeProxyEdgePartition(layer, "detail");
    expect(proxy.hiddenDetailEdgeIds.has("e-ab")).toBe(true);
    expect(proxy.hiddenDetailEdgeIds.has("e-bm")).toBe(true);
    expect(proxy.hiddenDetailEdgeIds.has("e-xm")).toBe(false);
    expect(proxy.hiddenDetailEdgeIds.has("e-mn")).toBe(false);
    expect(proxy.macroEdges).toHaveLength(1);
    expect(proxy.macroEdges[0].from).toEqual({ kind: "node", id: "A" });
    expect(proxy.macroEdges[0].to).toEqual({ kind: "node", id: "M" });
    expect(proxy.macroEdges[0].labels).toEqual(["handoff"]);
  });

  it("stops folding at StageFrame boundary and treats dashed links as non-structural references", () => {
    const frames: StageFrame[] = [
      { id: "f1", title: "Stage 1", x: -20, y: -40, w: 460, h: 180 },
      { id: "f2", title: "Stage 2", x: 520, y: -40, w: 260, h: 180 },
    ];
    const layer: CanvasLayer = {
      frames,
      nodes: [
        makeNode("A", 0, 20, { frameId: "f1", collapsed: true }),
        makeNode("B", 240, 20, { frameId: "f1" }),
        makeNode("C", 560, 20, { frameId: "f2" }),
        makeNode("Z", 560, 260),
        makeNode("U", 0, 260),
      ],
      edges: [
        makeEdge("e-ab", "A", "B"),
        makeEdge("e-bc", "B", "C"),
        makeEdge("e-bz", "B", "Z", { dashed: true }),
        makeEdge("e-uc", "U", "C"),
      ],
    };

    const state = resolveNodeFoldState(layer);
    expect(Array.from(state.hiddenNodeIds)).toEqual(["B"]);
    // Unframed U only links across frame boundary into f2 -> not foldable
    expect(canNodeFoldBranch(layer, "U")).toBe(false);
    expect(canNodeFoldBranch(layer, "A")).toBe(true);

    const proxy = computeProxyEdgePartition(layer, "detail");
    expect(proxy.macroEdges.map((m) => `${m.from.id}->${m.to.id}:${m.dashed}`).sort()).toEqual([
      "A->C:false",
      "A->Z:true",
    ]);
  });

  it("handles cycles safely without swallowing upstream ancestors or vanishing mutually collapsed 2-cycles", () => {
    // Ancestor back-edge: P -> A (collapsed) -> B -> P, and P -> Q
    const backEdgeLayer: CanvasLayer = {
      nodes: [
        makeNode("P", 0, 0),
        makeNode("Q", 220, 160),
        makeNode("A", 220, 0, { collapsed: true }),
        makeNode("B", 460, 0),
      ],
      edges: [
        makeEdge("e1", "P", "A"),
        makeEdge("e2", "A", "B"),
        makeEdge("e3", "B", "P"),
        makeEdge("e4", "P", "Q"),
      ],
    };
    const backState = resolveNodeFoldState(backEdgeLayer);
    expect(Array.from(backState.hiddenNodeIds)).toEqual(["B"]);

    // Mutual 2-cycle where both nodes have collapsed: true -> deterministic tie-break keeps first node visible
    const mutualCycle: CanvasLayer = {
      nodes: [
        makeNode("A", 0, 0, { collapsed: true }),
        makeNode("B", 240, 0, { collapsed: true }),
      ],
      edges: [makeEdge("e1", "A", "B"), makeEdge("e2", "B", "A")],
    };
    const mutualState = resolveNodeFoldState(mutualCycle);
    expect(mutualState.hiddenNodeIds.has("A")).toBe(false);
    expect(mutualState.hiddenNodeIds.has("B")).toBe(true);
    expect(mutualState.statsByCollapsedId.get("A")?.total).toBe(1);
  });

  it("supports nested collapsed nodes and reveals deeply hidden descendants step-by-step", () => {
    const layer: CanvasLayer = {
      nodes: [
        makeNode("A", 0, 0, { collapsed: true }),
        makeNode("B", 240, 0, { collapsed: true }),
        makeNode("C", 480, 0),
      ],
      edges: [makeEdge("e1", "A", "B"), makeEdge("e2", "B", "C")],
    };

    const s0 = resolveNodeFoldState(layer);
    expect(Array.from(s0.hiddenNodeIds).sort()).toEqual(["B", "C"]);
    expect(s0.foldedRootByHiddenId.get("C")).toBe("A");
    expect(s0.statsByCollapsedId.has("B")).toBe(false);

    // Unfolding A reveals B while preserving B's own collapsed state over C
    expect(unfoldNodeAndSeparate(layer, "A")).toBe(true);
    const s1 = resolveNodeFoldState(layer);
    expect(Array.from(s1.hiddenNodeIds)).toEqual(["C"]);
    expect(s1.statsByCollapsedId.get("B")?.total).toBe(1);

    // Re-collapse A, then revealHiddenNodeInLayer("C") unfolds both A and B cleanly
    layer.nodes[0].collapsed = true;
    expect(revealHiddenNodeInLayer(layer, "C")).toBe(true);
    expect(resolveNodeFoldState(layer).hiddenNodeIds.size).toBe(0);
  });

  it("separates colliding external cards on unfold while keeping parent anchored (and 0px move when clear)", () => {
    const clearLayer: CanvasLayer = {
      nodes: [
        makeNode("A", 0, 0, { collapsed: true }),
        makeNode("B", 240, 0),
        makeNode("Far", 0, 300),
      ],
      edges: [makeEdge("e1", "A", "B")],
    };
    unfoldNodeAndSeparate(clearLayer, "A");
    expect(clearLayer.nodes.map((n) => [n.id, n.x, n.y])).toEqual([
      ["A", 0, 0],
      ["B", 240, 0],
      ["Far", 0, 300],
    ]);

    // External card moved right onto B's hidden slot while A was folded
    const crowdedLayer: CanvasLayer = {
      nodes: [
        makeNode("A", 0, 0, { collapsed: true }),
        makeNode("B", 240, 0),
        makeNode("Intruder", 248, 4),
      ],
      edges: [makeEdge("e1", "A", "B")],
    };
    unfoldNodeAndSeparate(crowdedLayer, "A");
    const a = crowdedLayer.nodes.find((n) => n.id === "A")!;
    const b = crowdedLayer.nodes.find((n) => n.id === "B")!;
    const intr = crowdedLayer.nodes.find((n) => n.id === "Intruder")!;
    expect(a.x).toBe(0);
    expect(a.y).toBe(0);
    const separated =
      Math.abs(intr.x - b.x) >= 120 || Math.abs(intr.y - b.y) >= 48;
    expect(separated).toBe(true);
  });

  it("preserves rigid hidden subtree offsets during autoLayout and filters hidden nodes from nav/fit/Ctrl+A/export", async () => {
    const layer: CanvasLayer = {
      nodes: [
        makeNode("R", 800, 600),
        makeNode("A", 1200, 900, { collapsed: true }),
        makeNode("B", 1460, 860),
        makeNode("C", 1460, 960),
        makeNode("M", 1000, 500),
      ],
      edges: [
        makeEdge("e-ra", "R", "A"),
        makeEdge("e-rm", "R", "M"),
        makeEdge("e-ab", "A", "B"),
        makeEdge("e-ac", "A", "C"),
        makeEdge("e-bm", "B", "M"),
      ],
    };

    // Viewport fit, spatial nav, Ctrl+A, export, and carry-map all respect folded hidden nodes
    const fold = resolveNodeFoldState(layer);
    expect(getFoldedSubtreeIdsForNodes(layer, ["A"]).get("A")?.sort()).toEqual(["B", "C"]);
    const selAll = selectAllLayerNodeIds(layer, false, null);
    expect(Array.from(selAll).sort()).toEqual(["A", "M", "R"]);
    const navRight = findNextNodeInDirection(layer, new Set(["A"]), "right");
    expect(navRight?.targetId).not.toBe("B");
    expect(navRight?.targetId).not.toBe("C");
    const fitWithoutHidden = computeFitViewport(layer.nodes, 1200, 800, false, [], "fit", {
      hiddenNodeIds: fold.hiddenNodeIds,
    });
    const fitAll = computeFitViewport(layer.nodes, 1200, 800, false, [], "fit");
    expect(fitWithoutHidden.scale).toBeGreaterThanOrEqual(fitAll.scale);
    const exportScene = buildLayerExportScene({ layer });
    expect(exportScene?.nodes.map((n) => n.node.id).sort()).toEqual(["A", "M", "R"]);

    // Auto-layout preserves exact relative vector from folded root A to hidden children B, C
    const relBx = 1460 - 1200;
    const relBy = 860 - 900;
    const relCx = 1460 - 1200;
    const relCy = 960 - 900;
    const changed = await autoLayoutLayer(layer);
    expect(changed).toBe(true);
    const aAfter = layer.nodes.find((n) => n.id === "A")!;
    const bAfter = layer.nodes.find((n) => n.id === "B")!;
    const cAfter = layer.nodes.find((n) => n.id === "C")!;
    const mAfter = layer.nodes.find((n) => n.id === "M")!;
    expect(bAfter.x - aAfter.x).toBe(relBx);
    expect(bAfter.y - aAfter.y).toBe(relBy);
    expect(cAfter.x - aAfter.x).toBe(relCx);
    expect(cAfter.y - aAfter.y).toBe(relCy);
    // Proxy edge A -> M kept M strictly downstream (to the right of A)
    expect(mAfter.x).toBeGreaterThan(aAfter.x);
  });

  it("merges CardNode.collapsed cleanly in 3-way merge", () => {
    const base = makeBoard({
      nodes: [makeNode("A", 0, 0), makeNode("B", 240, 0)],
      edges: [makeEdge("e1", "A", "B")],
    });
    const local = structuredClone(base);
    const remote = structuredClone(base);
    local.root.nodes[0].title = "Updated Title";
    local.root.nodes[0].html = "<p>Updated Title</p>";
    remote.root.nodes[0].collapsed = true;

    const merged = threeWayMergeBoard(base, local, remote);
    expect(merged.conflicts).toHaveLength(0);
    expect(merged.merged.root.nodes[0].title).toBe("Updated Title");
    expect(merged.merged.root.nodes[0].collapsed).toBe(true);
  });

  it("protects multi-hop upstream ancestors in 4-node cycles while keeping subtree-only loops foldable", () => {
    // 4-cycle G -> P -> A -> B -> G: folding A must protect BOTH P and grandparent G, hiding only B
    const cycle4: CanvasLayer = {
      nodes: [makeNode("G", 0, 0), makeNode("P", 220, 0), makeNode("A", 440, 0, { collapsed: true }), makeNode("B", 660, 0)],
      edges: [
        makeEdge("e1", "G", "P"),
        makeEdge("e2", "P", "A"),
        makeEdge("e3", "A", "B"),
        makeEdge("e4", "B", "G"),
      ],
    };
    const f4 = resolveNodeFoldState(cycle4);
    expect(Array.from(f4.hiddenNodeIds)).toEqual(["B"]);
    const proxy4 = computeProxyEdgePartition(cycle4, "detail");
    expect(proxy4.macroEdges.map((m) => `${m.from.id}->${m.to.id}`)).toEqual(["A->G"]);

    // Pure downstream subtree cycle A -> B -> C -> B: both B and C are exclusive to A and fold cleanly
    const subLoop: CanvasLayer = {
      nodes: [makeNode("A", 0, 0, { collapsed: true }), makeNode("B", 220, 0), makeNode("C", 440, 0)],
      edges: [
        makeEdge("e1", "A", "B"),
        makeEdge("e2", "B", "C"),
        makeEdge("e3", "C", "B"),
      ],
    };
    const fSub = resolveNodeFoldState(subLoop);
    expect(Array.from(fSub.hiddenNodeIds).sort()).toEqual(["B", "C"]);
  });

  it("carries folded hidden subtrees cleanly through StageFrame grouping and resize membership sync", () => {
    const layer: CanvasLayer = {
      nodes: [
        makeNode("A", 100, 100, { collapsed: true }),
        makeNode("B", 340, 60),
        makeNode("C", 340, 150),
      ],
      edges: [makeEdge("e1", "A", "B"), makeEdge("e2", "A", "C")],
      frames: [],
    };
    const grouped = groupSelectedIntoStageFrame(layer, new Set(["A"]), { newFrameId: "f-new" });
    expect(grouped.ok).toBe(true);
    // All 3 nodes belong to f-new so A remains folded, while f-new fits tightly around visible A (not bloated to x=340)
    expect(layer.nodes.every((n) => n.frameId === "f-new")).toBe(true);
    expect(Array.from(resolveNodeFoldState(layer).hiddenNodeIds).sort()).toEqual(["B", "C"]);
    const frame = layer.frames![0];
    expect(frame.x + frame.w).toBeLessThan(340);

    // Resizing f-new away from A detaches A AND its hidden descendants B, C together so fold stays intact
    syncFrameMembershipForRect(layer, "f-new", { x: 600, y: 600, w: 260, h: 180 });
    expect(layer.nodes.every((n) => !n.frameId)).toBe(true);
    expect(Array.from(resolveNodeFoldState(layer).hiddenNodeIds).sort()).toEqual(["B", "C"]);
  });

  it("preserves rigid hidden subtree offsets across alignNodesCleanly, deleteNodesPreservingTrees, and collapsed-frame deposit", () => {
    // 1. Align two folded roots vertically -> hidden children inherit exact parent shift
    const alignLayer: CanvasLayer = {
      nodes: [
        makeNode("A", 40, 0, { collapsed: true }),
        makeNode("A1", 280, -20),
        makeNode("B", 90, 140, { collapsed: true }),
        makeNode("B1", 330, 180),
      ],
      edges: [makeEdge("e1", "A", "A1"), makeEdge("e2", "B", "B1")],
    };
    const relA1 = { dx: 280 - 40, dy: -20 - 0 };
    const relB1 = { dx: 330 - 90, dy: 180 - 140 };
    alignNodesCleanly(alignLayer, ["A", "B"]);
    const aAfter = alignLayer.nodes.find((n) => n.id === "A")!;
    const a1After = alignLayer.nodes.find((n) => n.id === "A1")!;
    const bAfter = alignLayer.nodes.find((n) => n.id === "B")!;
    const b1After = alignLayer.nodes.find((n) => n.id === "B1")!;
    expect(a1After.x - aAfter.x).toBe(relA1.dx);
    expect(a1After.y - aAfter.y).toBe(relA1.dy);
    expect(b1After.x - bAfter.x).toBe(relB1.dx);
    expect(b1After.y - bAfter.y).toBe(relB1.dy);

    // 2. Delete middle sibling D next to folded A -> pure tree re-align excludes hidden A1/A2 and translates them rigidly with A
    const delLayer: CanvasLayer = {
      nodes: [
        makeNode("R", 0, 100),
        makeNode("A", 240, 0, { collapsed: true }),
        makeNode("A1", 480, -40),
        makeNode("A2", 480, 40),
        makeNode("D", 240, 160),
        makeNode("E", 480, 160),
      ],
      edges: [
        makeEdge("e1", "R", "A"),
        makeEdge("e2", "A", "A1"),
        makeEdge("e3", "A", "A2"),
        makeEdge("e4", "R", "D"),
        makeEdge("e5", "D", "E"),
      ],
    };
    deleteNodesPreservingTrees(delLayer, new Set(["D"]));
    const da = delLayer.nodes.find((n) => n.id === "A")!;
    const da1 = delLayer.nodes.find((n) => n.id === "A1")!;
    const da2 = delLayer.nodes.find((n) => n.id === "A2")!;
    expect(da1.x - da.x).toBe(240);
    expect(da1.y - da.y).toBe(-40);
    expect(da2.x - da.x).toBe(240);
    expect(da2.y - da.y).toBe(40);

    // 3. Deposit folded branch into collapsed StageFrame regardless of node ordering ([child, root])
    const depLayer: CanvasLayer = {
      nodes: [
        makeNode("C1", 320, 40),
        makeNode("P", 100, 0, { collapsed: true }),
      ],
      edges: [makeEdge("e1", "P", "C1")],
      frames: [{ id: "fc", title: "Folded Stage", x: 500, y: 500, w: 220, h: 66, collapsed: true }],
    };
    const deposited = applyCommittedNodeMoves(
      depLayer,
      new Map([["P", { x: 520, y: 510 }], ["C1", { x: 740, y: 550 }]]),
      new Map([["P", "fc"], ["C1", "fc"]]),
      undefined,
      "Stage"
    );
    expect(deposited).toHaveLength(1);
    const dp = depLayer.nodes.find((n) => n.id === "P")!;
    const dc1 = depLayer.nodes.find((n) => n.id === "C1")!;
    expect(dp.frameId).toBe("fc");
    expect(dc1.frameId).toBe("fc");
    expect(dc1.x - dp.x).toBe(220);
    expect(dc1.y - dp.y).toBe(40);
  });
});
