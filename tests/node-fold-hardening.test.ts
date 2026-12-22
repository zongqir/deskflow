import { describe, expect, it } from "vitest";
import type { Board, CanvasLayer, CardNode, EdgeItem, StageFrame } from "../shared/types.js";
import {
  analyzeLayerTopology,
  applyFoldPillEdgeClearance,
  buildFrameMap,
  computeProxyEdgePartition,
  createEmptyStageFrameInLayer,
  estimateFoldPillReach,
  getVisiblePlacementNodes,
  isNodeVisibleInFocus,
  placeQuickAddCardInLayer,
  pruneStaleNodeCollapsed,
  resolveGrowthCollisions,
  resolveLayerGeometry,
  resolveNodeFoldState,
  resolveOrbPeekMatchIds,
  spawnStackedCardBelowInLayer,
} from "../src/domain/index.js";
import { autoLayoutLayer } from "../src/domain/autoLayout.js";
import { buildLayerExportScene } from "../src/domain/exportBounds.js";
import { buildBoardOutline, computeInitialOutlineCollapsed } from "../src/domain/boardOutline.js";
import { computeSpatialSummary } from "../src/domain/aiDiff.js";
import { buildBoardMap, exportLayerView } from "../src/domain/aiExport.js";
import { collectHybridCarrySnapshot } from "../src/canvas/nodeDragHelpers.js";
import { computeProxyRenderedEdges } from "../src/canvas/macroEdgeGeometry.js";
import { layoutAIPlan, parseAndValidatePlanText } from "../cli/plan-parser.js";

function makeNode(id: string, x: number, y: number, extra: Partial<CardNode> = {}): CardNode {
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

describe("Node Branch Folding Hardening (10-issue regression matrix)", () => {
  it("Fix 1: 3-node cycle Root -> A -> B -> Root with A -> C never swallows upstream ancestors when folding B", () => {
    const layer: CanvasLayer = {
      nodes: [
        makeNode("Root", 0, 0),
        makeNode("A", 240, 0),
        makeNode("B", 480, 0, { collapsed: true }),
        makeNode("C", 480, 140),
      ],
      edges: [
        makeEdge("e1", "Root", "A"),
        makeEdge("e2", "A", "B"),
        makeEdge("e3", "B", "Root"),
        makeEdge("e4", "A", "C"),
      ],
    };
    const state = resolveNodeFoldState(layer);
    expect(state.hiddenNodeIds.size).toBe(0);
    expect(state.statsByCollapsedId.size).toBe(0);

    // Folding canonical Root (leftmost) still folds the pure cycle cleanly
    delete layer.nodes[2].collapsed;
    layer.nodes[0].collapsed = true;
    const fromRoot = resolveNodeFoldState(layer);
    expect(Array.from(fromRoot.hiddenNodeIds).sort()).toEqual(["A", "B", "C"]);
  });

  it("Fix 2: autoLayoutLayer with post-layout clearance never double-shifts folded hidden subtrees", async () => {
    const frames: StageFrame[] = [
      { id: "f1", title: "Pinned", x: 100, y: 100, w: 300, h: 160, pinned: true },
      { id: "f2", title: "Free Stage", x: 120, y: 120, w: 300, h: 160 },
    ];
    const layer: CanvasLayer = {
      frames,
      nodes: [
        makeNode("p1", 130, 150, { frameId: "f1" }),
        makeNode("r1", 140, 160, { frameId: "f2", collapsed: true }),
        makeNode("c1", 380, 140, { frameId: "f2" }),
        makeNode("r2", 140, 220, { frameId: "f2" }),
        makeNode("freeFold", 160, 170, { collapsed: true }),
        makeNode("freeChild", 400, 190),
      ],
      edges: [
        makeEdge("e1", "r1", "c1"),
        makeEdge("e2", "r1", "r2"),
        makeEdge("e3", "freeFold", "freeChild"),
      ],
    };

    const relFramed = { dx: 380 - 140, dy: 140 - 160 };
    const relFree = { dx: 400 - 160, dy: 190 - 170 };
    const changed = await autoLayoutLayer(layer);
    expect(changed).toBe(true);

    const r1 = layer.nodes.find((n) => n.id === "r1")!;
    const c1 = layer.nodes.find((n) => n.id === "c1")!;
    const ff = layer.nodes.find((n) => n.id === "freeFold")!;
    const fc = layer.nodes.find((n) => n.id === "freeChild")!;
    expect(c1.x - r1.x).toBe(relFramed.dx);
    expect(c1.y - r1.y).toBe(relFramed.dy);
    expect(fc.x - ff.x).toBe(relFree.dx);
    expect(fc.y - ff.y).toBe(relFree.dy);

    // Partial layout over a subset containing a folded root also preserves exact offset without leaking hidden child
    const partialLayer: CanvasLayer = {
      nodes: [
        makeNode("A", 100, 100, { collapsed: true }),
        makeNode("A1", 340, 130),
        makeNode("B", 110, 110),
        makeNode("Ext", 320, 100),
      ],
      edges: [makeEdge("e1", "A", "A1"), makeEdge("e2", "A", "B")],
    };
    await autoLayoutLayer(partialLayer, undefined, new Set(["A", "B"]));
    const pA = partialLayer.nodes.find((n) => n.id === "A")!;
    const pA1 = partialLayer.nodes.find((n) => n.id === "A1")!;
    expect(pA1.x - pA.x).toBe(240);
    expect(pA1.y - pA.y).toBe(30);
  });

  it("Fix 3: Orb Peek attributes hidden matches to folded root, ignores collapsed frames, and Focus/Frontier/proxy edges stay lit", () => {
    const frames: StageFrame[] = [
      { id: "fc", title: "Collapsed Stage", x: 0, y: 300, w: 220, h: 66, collapsed: true },
    ];
    const layer: CanvasLayer = {
      frames,
      nodes: [
        makeNode("R", 0, 0, { done: true, collapsed: true }),
        makeNode("H", 240, 0, { flow: "waiting" }),
        makeNode("M", 500, 0),
        makeNode("X", 0, 160),
        makeNode("InFrame", 20, 320, { frameId: "fc", flow: "fuzzy" }),
      ],
      edges: [
        makeEdge("e-rh", "R", "H"),
        makeEdge("e-hm", "H", "M"),
        makeEdge("e-xm", "X", "M"),
      ],
    };
    const fold = resolveNodeFoldState(layer);
    const frameById = buildFrameMap(layer.frames);

    // Orb Peek on "waiting" (only on hidden H) attributes to visible folded root R
    const waitMatch = resolveOrbPeekMatchIds(layer.nodes, "waiting", {
      frameById,
      foldedRootByHiddenId: fold.foldedRootByHiddenId,
    });
    expect(Array.from(waitMatch ?? [])).toEqual(["R"]);

    // Orb Peek on "fuzzy" (only inside collapsed StageFrame fc) returns null -> never dims visible canvas
    const fuzzyMatch = resolveOrbPeekMatchIds(layer.nodes, "fuzzy", {
      frameById,
      foldedRootByHiddenId: fold.foldedRootByHiddenId,
    });
    expect(fuzzyMatch).toBeNull();

    // Focus & Frontier lenses both keep folded root R lit because hidden H is waiting & frontier-lit
    const topo = analyzeLayerTopology(layer);
    const rStats = fold.statsByCollapsedId.get("R");
    expect(isNodeVisibleInFocus(layer.nodes[0], true, null, "focus", topo, rStats)).toBe(true);
    expect(isNodeVisibleInFocus(layer.nodes[0], false, null, "frontier", topo, rStats)).toBe(true);

    // Proxy edge R -> M stays lit under waiting Orb Peek and dims under unrelated core Orb Peek
    const resolved = resolveLayerGeometry(layer);
    const nodeMap = new Map(layer.nodes.map((n) => [n.id, n]));
    const litProxy = computeProxyRenderedEdges({
      layer,
      zoomLod: "detail",
      nodeMap,
      resolvedRects: resolved.rects,
      resolvedFrameRects: resolved.frameRects,
      viewport: { x: 0, y: 0, scale: 1 },
      stageSize: { w: 1200, h: 800 },
      orbPeekMatchIds: waitMatch,
      nodeFold: fold,
    });
    expect(litProxy.renderedMacroEdges).toHaveLength(1);
    expect(litProxy.renderedMacroEdges[0].dimmed).toBe(false);

    const dimmedProxy = computeProxyRenderedEdges({
      layer,
      zoomLod: "detail",
      nodeMap,
      resolvedRects: resolved.rects,
      resolvedFrameRects: resolved.frameRects,
      viewport: { x: 0, y: 0, scale: 1 },
      stageSize: { w: 1200, h: 800 },
      orbPeekMatchIds: new Set(["X"]),
      nodeFold: fold,
    });
    expect(dimmedProxy.renderedMacroEdges[0].dimmed).toBe(true);
  });

  it("Fix 4: PNG export scene includes DAG proxy edges and expands bounds for protruding fold pills", () => {
    const layer: CanvasLayer = {
      nodes: [
        makeNode("A", 0, 0, { collapsed: true }),
        makeNode("B", 240, 0, { flow: "waiting" }),
        makeNode("M", 500, 0),
        makeNode("X", 0, 200),
      ],
      edges: [
        makeEdge("e-ab", "A", "B"),
        makeEdge("e-bm", "B", "M", { label: "handoff" }),
        makeEdge("e-xm", "X", "M"),
      ],
    };
    const scene = buildLayerExportScene({ layer });
    expect(scene).not.toBeNull();
    const macroEdges = scene!.edges.filter((e) => e.isMacro);
    expect(macroEdges).toHaveLength(1);
    expect(macroEdges[0].hasBlocked).toBe(true);
    expect(macroEdges[0].edge.label).toBe("handoff");

    // Standalone right-folded root gets extra right bound padding for its +N pill
    const singleFold: CanvasLayer = {
      nodes: [makeNode("A", 0, 0, { collapsed: true }), makeNode("B", 240, 0)],
      edges: [makeEdge("e1", "A", "B")],
    };
    const plainOnly: CanvasLayer = {
      nodes: [makeNode("A", 0, 0)],
      edges: [],
    };
    const foldedScene = buildLayerExportScene({ layer: singleFold, padding: 20 })!;
    const plainScene = buildLayerExportScene({ layer: plainOnly, padding: 20 })!;
    expect(foldedScene.bounds.right).toBeGreaterThan(plainScene.bounds.right + 30);
  });

  it("Fix 6: absorbs overlapping direct+proxy edges, clears pill tip geometry, and splits bilateral hubs into 2 side badges", () => {
    const layer: CanvasLayer = {
      nodes: [
        makeNode("Hub", 400, 0, { collapsed: true }),
        makeNode("L1", 120, 0),
        makeNode("R1", 680, 0, { flow: "waiting" }),
        makeNode("R2", 940, 0),
        makeNode("M", 1200, 0),
        makeNode("Ext", 1200, 200),
      ],
      edges: [
        makeEdge("e-l1", "Hub", "L1"),
        makeEdge("e-r1", "Hub", "R1"),
        makeEdge("e-r2", "R1", "R2"),
        makeEdge("e-r2m", "R2", "M"),
        makeEdge("e-direct", "Hub", "M"), // Overlaps proxied Hub -> M
        makeEdge("e-extm", "Ext", "M"),
      ],
    };
    const fold = resolveNodeFoldState(layer);
    const stats = fold.statsByCollapsedId.get("Hub")!;
    expect(stats.isBilateral).toBe(true);
    expect(stats.sides.map((s) => `${s.side}:${s.total}`)).toEqual(["left:1", "right:2"]);
    expect(stats.sides[1].waiting).toBe(1);

    const part = computeProxyEdgePartition(layer, "detail");
    expect(part.hiddenDetailEdgeIds.has("e-direct")).toBe(true);
    expect(part.macroEdges).toHaveLength(1);
    expect(part.macroEdges[0].count).toBe(2);
    expect(part.macroEdges[0].edgeIds.sort()).toEqual(["e-direct", "e-r2m"]);

    // Pill clearance shifts right edge anchor outward beyond card border
    const resolved = resolveLayerGeometry(layer);
    const hubRect = resolved.rects.get("Hub")!;
    const mRect = resolved.rects.get("M")!;
    const cleared = applyFoldPillEdgeClearance(hubRect, mRect, stats);
    expect(cleared.right).toBe(hubRect.right + estimateFoldPillReach(stats.sides[1]));
  });

  it("Fix 7 & 8: carries folded subtrees in hybrid drag + growth parent protection, filters hidden nodes on placement, and prunes stale collapsed", () => {
    // Hybrid drag: StageFrame + selected free folded root
    const hybridLayer: CanvasLayer = {
      frames: [{ id: "f1", title: "Stage", x: 0, y: 0, w: 240, h: 140 }],
      nodes: [
        makeNode("inF", 30, 50, { frameId: "f1" }),
        makeNode("freeRoot", 400, 50, { collapsed: true }),
        makeNode("freeChild", 640, 50),
      ],
      edges: [makeEdge("e1", "freeRoot", "freeChild")],
    };
    const snap = collectHybridCarrySnapshot(
      hybridLayer,
      resolveLayerGeometry(hybridLayer),
      new Set(["freeRoot"]),
      new Set(["f1"]),
      { excludeSelfFrameId: "f1", includeFoldedSubtrees: true }
    );
    expect(snap.carriedNodeIds.has("freeChild")).toBe(true);

    // Growth parent protection carries folded hidden descendants rigidly with shifted root
    const growLayer: CanvasLayer = {
      nodes: [
        makeNode("Parent", 260, 100),
        makeNode("LeftFold", 100, 100, { collapsed: true }),
        makeNode("LeftHidden", -140, 120),
      ],
      edges: [
        makeEdge("e1", "Parent", "LeftFold"),
        makeEdge("e2", "LeftFold", "LeftHidden"),
      ],
    };
    const relX = -140 - 100;
    const relY = 120 - 100;
    resolveGrowthCollisions(growLayer, "LeftFold", (n) =>
      n.id === "LeftFold" ? { w: 220, h: 60 } : { w: 140, h: 50 }
    );
    const lf = growLayer.nodes.find((n) => n.id === "LeftFold")!;
    const lh = growLayer.nodes.find((n) => n.id === "LeftHidden")!;
    expect(lf.x).toBeLessThan(100);
    expect(lh.x - lf.x).toBe(relX);
    expect(lh.y - lf.y).toBe(relY);

    // Hidden nodes do not block new stage/card placement
    const placeLayer: CanvasLayer = {
      nodes: [
        makeNode("Root", 0, 0, { collapsed: true }),
        makeNode("Hidden", 260, 0),
      ],
      edges: [makeEdge("e1", "Root", "Hidden")],
      frames: [],
    };
    expect(getVisiblePlacementNodes(placeLayer).map((n) => n.id)).toEqual(["Root"]);
    const createdFrame = createEmptyStageFrameInLayer(placeLayer, {
      newFrameId: "f-new",
      preferredCenter: { x: 340, y: 40 },
    });
    expect(createdFrame.x).toBeLessThan(260);
    const stacked = spawnStackedCardBelowInLayer(placeLayer, "Root", "n-stack");
    expect(stacked).not.toBeNull();
    const quick = placeQuickAddCardInLayer(placeLayer, { id: "n-q", html: "<p>Q</p>", title: "Q" });
    expect(quick.x).toBe(0);

    // pruneStaleNodeCollapsed cleans childless/non-foldable flags while keeping valid nested folds
    const staleLayer: CanvasLayer = {
      nodes: [
        makeNode("Ghost", 0, 0, { collapsed: true }),
        makeNode("Outer", 200, 0, { collapsed: true }),
        makeNode("Inner", 420, 0, { collapsed: true }),
        makeNode("Leaf", 640, 0),
      ],
      edges: [makeEdge("e1", "Outer", "Inner"), makeEdge("e2", "Inner", "Leaf")],
    };
    expect(pruneStaleNodeCollapsed(staleLayer)).toBe(true);
    expect(staleLayer.nodes[0].collapsed).toBeUndefined();
    expect(staleLayer.nodes[1].collapsed).toBe(true);
    expect(staleLayer.nodes[2].collapsed).toBe(true);
  });

  it("Fix 10: Outline initial collapse, spatial summary, aiExport & CLI plan parser respect node.collapsed", async () => {
    const board: Board = {
      id: "b-out",
      name: "Folded Outline",
      archived: false,
      createdAt: "2026-12-22T00:00:00.000Z",
      updatedAt: "2026-12-22T00:00:00.000Z",
      schemaVersion: 2,
      root: {
        nodes: [
          makeNode("r1", 0, 0, { collapsed: true }),
          makeNode("c1", 240, 0),
          makeNode("c2", 240, 10), // Overlaps c1 while hidden; must NOT inflate spatial summary overlaps!
        ],
        edges: [makeEdge("e1", "r1", "c1"), makeEdge("e2", "r1", "c2")],
      },
    };

    const outline = buildBoardOutline(board);
    const initCollapsed = computeInitialOutlineCollapsed(outline);
    expect(initCollapsed.has("card::r1")).toBe(true);

    const spatial = computeSpatialSummary(board.root);
    expect(spatial.overlaps).toBe(0);

    const map = buildBoardMap(board);
    expect(map.nodes.find((n) => n.id === "r1")?.collapsed).toBe(true);
    const exported = exportLayerView(board);
    expect(exported.nodes.find((n) => n.id === "r1")?.collapsed).toBe(true);
    expect(exported.spatial.overlaps).toBe(0);

    const parsed = parseAndValidatePlanText(`
name: Collapsed Plan
nodes:
  - id: r1
    md: Root
    collapsed: true
  - id: c1
    md: Child 1
  - id: c2
    md: Child 2
edges:
  - r1 -> c1
  - r1 -> c2
`);
    expect(parsed.validation.valid).toBe(true);
    expect(parsed.plan.nodes[0].collapsed).toBe(true);
    const laid = await layoutAIPlan(parsed.plan);
    // Children get valid non-overlapping positions for future unfold while rootSpatial reflects folded root
    const c1Pos = laid.plan.nodes.find((n) => n.id === "c1")!.pos!;
    const c2Pos = laid.plan.nodes.find((n) => n.id === "c2")!.pos!;
    expect(Math.abs(c1Pos.y - c2Pos.y)).toBeGreaterThan(30);
    expect(laid.rootSpatial.overlaps).toBe(0);
  });
});
