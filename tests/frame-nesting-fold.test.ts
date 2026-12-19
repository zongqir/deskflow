import { describe, expect, it } from "vitest";
import type { CanvasLayer, CardNode, StageFrame } from "../shared/types.js";
import {
  buildDefaultStageFrameTitle,
  buildFrameMap,
  canNestStageFrame,
  captureRootSnapshot,
  collectPlacementObstacles,
  computeAllStageFrameRects,
  computeFoldedFrameSize,
  computeProxyEdgePartition,
  computeStageFrameStats,
  createEmptyStageFrameInLayer,
  deleteNodesPreservingTrees,
  depositNodeIntoCollapsedFrame,
  diffRootShifts,
  FOLDED_FRAME_H_COMPACT,
  FOLDED_FRAME_H_FULL,
  FOLDED_FRAME_W,
  getFrameDepth,
  getStageFramePadTop,
  groupSelectedIntoStageFrame,
  isStageFrameUntitled,
  layerHasNestedFrames,
  pickAutoStageFrameTint,
  resolveLayerGeometry,
  resolveStageFrameDisplayTitle,
  resolveVisibleEdgeProxy,
  resolveZoomLod,
  revertExternalCollisionShifts,
  sanitizeStageFrameHierarchy,
  SPATIAL_GAP_X,
  spawnStackedCardBelowInLayer,
  STAGE_FRAME_PAD_TOP,
  STAGE_FRAME_UNTITLED_PAD_TOP,
  syncNestedChildFramesForResizedParent,
  syncNestedFrameParentForRect,
  unfoldFrameAndSeparate,
} from "../src/domain/index.js";
import { autoLayoutLayer } from "../src/domain/autoLayout.js";
import { shouldUseCompoundStageLayout } from "../src/domain/elkCompoundLayout.js";
import { cloneSubgraphWithFreshIds } from "../src/domain/clipboardOps.js";
import { buildMobileOutline } from "../src/domain/mobileOutline.js";
import { resolveAutoLayoutTargets } from "../src/domain/pinnedFrameLayout.js";
import { layerHasMeaningfulStages } from "../src/domain/stageOverview.js";

function makeNode(id: string, title: string, opts: Partial<CardNode> = {}): CardNode {
  return {
    id,
    title,
    html: `<p>${title}</p>`,
    x: 0,
    y: 0,
    weight: 0,
    flow: "none",
    done: false,
    children: { nodes: [], edges: [] },
    ...opts,
  };
}

function makeFrame(id: string, title: string, opts: Partial<StageFrame> = {}): StageFrame {
  return { id, title, x: 0, y: 0, w: 320, h: 200, tint: "sky", ...opts };
}

describe("2-layer StageFrame nesting invariants", () => {
  it("allows 2-layer nesting and rejects 3rd layer or cycles", () => {
    const frames: StageFrame[] = [
      makeFrame("z1", "大区"),
      makeFrame("s1", "子阶段", { parentFrameId: "z1" }),
      makeFrame("s2", "独立阶段"),
    ];
    expect(canNestStageFrame(frames, "s2", "z1")).toBe(true);
    expect(canNestStageFrame(frames, "s2", "s1")).toBe(false); // depth 3 rejected
    expect(canNestStageFrame(frames, "z1", "s2")).toBe(false); // z1 already has child s1 -> would create depth 3
    expect(canNestStageFrame(frames, "z1", "s1")).toBe(false); // cycle rejected
    expect(canNestStageFrame(frames, "s1", "s1")).toBe(false); // self-parent rejected
  });

  it("sanitizes corrupted cycles, dangling parentFrameId, and depth >= 3 frames", () => {
    const frames: StageFrame[] = [
      makeFrame("a", "A", { parentFrameId: "b" }),
      makeFrame("b", "B", { parentFrameId: "a" }),
      makeFrame("z", "Z"),
      makeFrame("c1", "C1", { parentFrameId: "z" }),
      makeFrame("c2", "C2", { parentFrameId: "c1" }),
      makeFrame("orphan", "Orphan", { parentFrameId: "missing" }),
    ];
    sanitizeStageFrameHierarchy(frames);
    const byId = buildFrameMap(frames);
    for (const f of frames) {
      expect(getFrameDepth(f.id, byId)).toBeLessThanOrEqual(1);
    }
    expect(byId.get("orphan")?.parentFrameId).toBeUndefined();
    expect(byId.get("c2")?.parentFrameId).toBeUndefined();
    expect(byId.get("c1")?.parentFrameId).toBe("z");
  });

  it("computes post-order outer zone bounds enclosing nested child stages", () => {
    const layer: CanvasLayer = {
      nodes: [
        makeNode("n1", "卡一", { x: 100, y: 120, frameId: "s1" }),
        makeNode("n2", "卡二", { x: 460, y: 120, frameId: "s2" }),
      ],
      edges: [{ id: "e1", from: "n1", to: "n2" }],
      frames: [
        makeFrame("z1", "架构域", { x: 60, y: 60, w: 300, h: 180 }),
        makeFrame("s1", "子阶段一", { x: 80, y: 90, w: 260, h: 150, parentFrameId: "z1" }),
        makeFrame("s2", "子阶段二", { x: 430, y: 90, w: 260, h: 150, parentFrameId: "z1" }),
      ],
    };
    const resolved = resolveLayerGeometry(layer);
    const zr = resolved.frameRects.get("z1")!;
    const s1r = resolved.frameRects.get("s1")!;
    const s2r = resolved.frameRects.get("s2")!;
    expect(zr.x).toBeLessThanOrEqual(s1r.x);
    expect(zr.x + zr.w).toBeGreaterThanOrEqual(s2r.x + s2r.w);
    expect(zr.y).toBeLessThanOrEqual(s1r.y);
    expect(zr.y + zr.h).toBeGreaterThanOrEqual(s2r.y + s2r.h);
    expect(layerHasNestedFrames(layer)).toBe(true);
  });

  it("syncs nested frame parent on drag-in and drag-out without violating depth 2", () => {
    const layer: CanvasLayer = {
      nodes: [],
      edges: [],
      frames: [
        makeFrame("z1", "大区", { x: 0, y: 0, w: 700, h: 420 }),
        makeFrame("s1", "阶段", { x: 80, y: 80, w: 240, h: 160 }),
      ],
    };
    const rects = computeAllStageFrameRects(layer, new Map());
    syncNestedFrameParentForRect(layer, "s1", { x: 80, y: 80, w: 240, h: 160 }, rects);
    expect(layer.frames![1].parentFrameId).toBe("z1");

    syncNestedFrameParentForRect(layer, "s1", { x: 900, y: 80, w: 240, h: 160 }, rects);
    expect(layer.frames![1].parentFrameId).toBeUndefined();
  });

  it("rotates low-saturation auto tints and generates neutral non-colliding fallback titles", () => {
    const f1 = makeFrame("f1", buildDefaultStageFrameTitle([]), { tint: pickAutoStageFrameTint([]) });
    expect(f1.title).toBe("Zone 1");
    expect(f1.tint).toBe("sky");

    const f2 = makeFrame("f2", buildDefaultStageFrameTitle([f1]), { tint: pickAutoStageFrameTint([f1]) });
    expect(f2.title).toBe("Zone 2");
    expect(f2.tint).toBe("mint");

    // When the previous frame manually has the next rotation tint, skip it so adjacent frames never clash
    const forced = makeFrame("f3", "Zone 3", { tint: "amber" });
    expect(pickAutoStageFrameTint([f1, f2, forced])).not.toBe("amber");
    expect(buildDefaultStageFrameTitle([f1, forced])).toBe("Zone 4");
  });

  it("tightens top padding on untitled StageFrames and borrows concise first-card summaries", () => {
    const titled = makeFrame("t1", "关键时代", { x: 0, y: 0, w: 200, h: 120 });
    const untitled = makeFrame("u1", "", { x: 0, y: 0, w: 200, h: 120 });
    expect(isStageFrameUntitled(titled)).toBe(false);
    expect(isStageFrameUntitled(untitled)).toBe(true);
    expect(getStageFramePadTop(titled)).toBe(STAGE_FRAME_PAD_TOP);
    expect(getStageFramePadTop(untitled)).toBe(STAGE_FRAME_UNTITLED_PAD_TOP);
    expect(STAGE_FRAME_PAD_TOP).toBeGreaterThan(STAGE_FRAME_UNTITLED_PAD_TOP);

    const layer: CanvasLayer = {
      nodes: [
        makeNode("n1", "过去", { frameId: "u-plain", x: 100, y: 100 }),
        makeNode("n2", "当下", { frameId: "u-plain", x: 100, y: 170 }),
        makeNode("n3", "阻塞卡", { frameId: "u-opt", flow: "waiting", x: 500, y: 100 }),
        makeNode("n4", "已完结卡", { frameId: "u-done", done: true, x: 900, y: 100 }),
      ],
      edges: [],
      frames: [
        makeFrame("u-plain", "", { x: 100, y: 100, w: 152, h: 108 }),
        makeFrame("u-opt", "", { x: 500, y: 100, w: 152, h: 108 }),
        makeFrame("u-done", "", { x: 900, y: 100, w: 152, h: 108 }),
        makeFrame("u-empty", "", { x: 1200, y: 100, w: 152, h: 108 }),
      ],
    };

    const resolved = resolveLayerGeometry(layer);
    // Untitled frame top edge tightens symmetrically to member.y - STAGE_FRAME_UNTITLED_PAD_TOP
    expect(resolved.frameRects.get("u-plain")!.y).toBe(100 - STAGE_FRAME_UNTITLED_PAD_TOP);

    const plainStats = computeStageFrameStats(layer, "u-plain");
    expect(resolveStageFrameDisplayTitle(layer.frames![0], plainStats)).toEqual({
      text: "过去 · 当下",
      isFallback: true,
    });
    // Untitled plain frame collapses to single-row compact height (zero duplicate summary)
    expect(computeFoldedFrameSize(plainStats, true).h).toBe(FOLDED_FRAME_H_COMPACT);

    const optStats = computeStageFrameStats(layer, "u-opt");
    expect(resolveStageFrameDisplayTitle(layer.frames![1], optStats)).toEqual({
      text: "阻塞卡",
      isFallback: true,
    });
    // Untitled optics frame keeps full 2-row height so row 1 = card summary, row 2 = optics
    expect(computeFoldedFrameSize(optStats, true).h).toBe(FOLDED_FRAME_H_FULL);

    const doneStats = computeStageFrameStats(layer, "u-done");
    expect(resolveStageFrameDisplayTitle(layer.frames![2], doneStats)).toEqual({
      text: "已完结卡",
      isFallback: true,
    });

    const emptyStats = computeStageFrameStats(layer, "u-empty");
    expect(resolveStageFrameDisplayTitle(layer.frames![3], emptyStats)).toEqual({
      text: "Empty group",
      isFallback: true,
    });
  });
});

describe("Scheme A1 manual folding, proxy edges & unfold separation", () => {
  it("computes Scheme A1 dossier stats and compact vs full heights accurately", () => {
    const layer: CanvasLayer = {
      nodes: [
        makeNode("a1", "需求对齐", { frameId: "f-plain", x: 20, y: 60 }),
        makeNode("a2", "方案评审", { frameId: "f-plain", x: 20, y: 120 }),
        makeNode("a3", "接口定稿", { frameId: "f-plain", x: 20, y: 180 }),
        makeNode("a4", "联调测试", { frameId: "f-plain", x: 20, y: 240 }),
        makeNode("b1", "阻塞项", { frameId: "f-opt", flow: "waiting", weight: 1, x: 400, y: 60 }),
        makeNode("b2", "进行项", { frameId: "f-opt", flow: "active", x: 400, y: 120 }),
        makeNode("c1", "已完成", { frameId: "f-done", done: true, x: 800, y: 60 }),
      ],
      edges: [],
      frames: [
        makeFrame("f-plain", "普通阶段"),
        makeFrame("f-opt", "光学阶段"),
        makeFrame("f-done", "完成阶段"),
        makeFrame("f-empty", "空阶段"),
      ],
    };

    const plainStats = computeStageFrameStats(layer, "f-plain");
    expect(plainStats.hasOptics).toBe(false);
    expect(plainStats.done).toBe(0);
    expect(plainStats.previewTitles).toEqual(["需求对齐", "方案评审", "接口定稿"]);
    expect(computeFoldedFrameSize(plainStats)).toEqual({ w: FOLDED_FRAME_W, h: FOLDED_FRAME_H_FULL });

    const optStats = computeStageFrameStats(layer, "f-opt");
    expect(optStats.hasOptics).toBe(true);
    expect(optStats.waiting).toBe(1);
    expect(optStats.active).toBe(1);
    expect(optStats.core).toBe(1);
    expect(computeFoldedFrameSize(optStats)).toEqual({ w: FOLDED_FRAME_W, h: FOLDED_FRAME_H_FULL });

    const doneStats = computeStageFrameStats(layer, "f-done");
    expect(doneStats.allDone).toBe(true);
    expect(computeFoldedFrameSize(doneStats)).toEqual({ w: FOLDED_FRAME_W, h: FOLDED_FRAME_H_COMPACT });

    const emptyStats = computeStageFrameStats(layer, "f-empty");
    expect(emptyStats.isEmpty).toBe(true);
    expect(computeFoldedFrameSize(emptyStats)).toEqual({ w: FOLDED_FRAME_W, h: FOLDED_FRAME_H_COMPACT });
  });

  it("aggregates cross-stage edges and hides intra-stage edges under fold, stage LOD, and zone LOD", () => {
    const layer: CanvasLayer = {
      nodes: [
        makeNode("n1", "卡1", { frameId: "s1", flow: "waiting" }),
        makeNode("n2", "卡2", { frameId: "s1" }),
        makeNode("n3", "卡3", { frameId: "s2" }),
        makeNode("free", "自由卡"),
      ],
      edges: [
        { id: "e-intra", from: "n1", to: "n2" },
        { id: "e-cross-1", from: "n1", to: "n3" },
        { id: "e-cross-2", from: "n2", to: "n3" },
        { id: "e-free", from: "n3", to: "free" },
      ],
      frames: [
        makeFrame("z1", "大区"),
        makeFrame("s1", "阶段一", { parentFrameId: "z1", collapsed: true }),
        makeFrame("s2", "阶段二", { parentFrameId: "z1" }),
      ],
    };
    const frameById = buildFrameMap(layer.frames);
    // Detail LOD with s1 folded: n1/n2 proxy to s1, n3 stays node
    expect(resolveVisibleEdgeProxy(layer.nodes[0], frameById, "detail")).toEqual({ kind: "frame", id: "s1" });
    expect(resolveVisibleEdgeProxy(layer.nodes[2], frameById, "detail")).toEqual({ kind: "node", id: "n3" });

    const detailPart = computeProxyEdgePartition(layer, "detail");
    const visibleDetail = layer.edges.filter((e) => !detailPart.hiddenDetailEdgeIds.has(e.id));
    expect(visibleDetail.map((e) => e.id)).toEqual(["e-free"]);
    expect(detailPart.macroEdges).toHaveLength(1);
    expect(detailPart.macroEdges[0]).toMatchObject({
      from: { kind: "frame", id: "s1" },
      to: { kind: "node", id: "n3" },
      count: 2,
      hasBlocked: true,
    });

    // Stage LOD: s1 and s2 both proxy to their leaf frames, free stays node
    const stagePart = computeProxyEdgePartition(layer, "stage");
    expect(layer.edges.filter((e) => !stagePart.hiddenDetailEdgeIds.has(e.id))).toHaveLength(0);
    expect(stagePart.macroEdges).toHaveLength(2);

    // Zone LOD: s1 & s2 both collapse into root zone z1 -> intra-zone edges vanish, only z1 -> free remains
    const zonePart = computeProxyEdgePartition(layer, "zone");
    expect(layer.edges.filter((e) => !zonePart.hiddenDetailEdgeIds.has(e.id))).toHaveLength(0);
    expect(zonePart.macroEdges).toHaveLength(1);
    expect(zonePart.macroEdges[0]).toMatchObject({
      from: { kind: "frame", id: "z1" },
      to: { kind: "node", id: "free" },
      count: 1,
    });
  });

  it("pushes colliding neighbors away when unfolding a collapsed StageFrame", () => {
    const layer: CanvasLayer = {
      nodes: [
        makeNode("n1", "阶段内一", { x: 40, y: 60, frameId: "f1" }),
        makeNode("n2", "阶段内二", { x: 300, y: 60, frameId: "f1" }),
        makeNode("neighbor", "紧挨着的外卡", { x: 280, y: 40 }),
      ],
      edges: [],
      frames: [makeFrame("f1", "阶段一", { x: 12, y: 12, w: 540, h: 170, collapsed: true })],
    };
    unfoldFrameAndSeparate(layer, "f1");
    expect(layer.frames![0].collapsed).toBeUndefined();
    const resolved = resolveLayerGeometry(layer);
    const fr = resolved.frameRects.get("f1")!;
    const nr = resolved.rects.get("neighbor")!;
    const overlaps = nr.left < fr.x + fr.w && nr.right > fr.x && nr.top < fr.y + fr.h && nr.bottom > fr.y;
    expect(overlaps).toBe(false);
  });

  it("deposits a dropped card cleanly inside a collapsed frame without shifting frame origin", () => {
    const frame = makeFrame("f1", "阶段一", { x: 100, y: 100, w: 320, h: 200, collapsed: true });
    const existing = makeNode("n1", "旧卡", { x: 128, y: 152, frameId: "f1" });
    const dropped = makeNode("n2", "新投递", { x: 105, y: 105, frameId: "f1" });
    const layer: CanvasLayer = { nodes: [existing, dropped], edges: [], frames: [frame] };
    depositNodeIntoCollapsedFrame(layer, dropped, frame);
    expect(dropped.x).toBeGreaterThanOrEqual(frame.x + 20);
    expect(dropped.y).toBeGreaterThan(existing.y);
  });
});

describe("4-tier semantic zoom hysteresis & 2-layer ELK compound layout", () => {
  it("enforces disjoint hysteresis bands and locked/eligibility guards", () => {
    const opts = { hasStages: true, hasZones: true, locked: false };
    expect(resolveZoomLod(0.8, "detail", opts)).toBe("detail");
    expect(resolveZoomLod(0.55, "detail", opts)).toBe("macro");
    expect(resolveZoomLod(0.59, "macro", opts)).toBe("macro"); // stays in hysteresis deadband
    expect(resolveZoomLod(0.63, "macro", opts)).toBe("detail");
    expect(resolveZoomLod(0.28, "macro", opts)).toBe("stage");
    expect(resolveZoomLod(0.32, "stage", opts)).toBe("stage"); // deadband
    expect(resolveZoomLod(0.37, "stage", opts)).toBe("macro");
    expect(resolveZoomLod(0.19, "stage", opts)).toBe("zone");
    expect(resolveZoomLod(0.22, "zone", opts)).toBe("zone"); // deadband
    expect(resolveZoomLod(0.26, "zone", opts)).toBe("stage");

    // No zones -> never enters zone even at 0.16
    expect(resolveZoomLod(0.16, "stage", { hasStages: true, hasZones: false })).toBe("stage");
    // No stages -> stays macro
    expect(resolveZoomLod(0.16, "macro", { hasStages: false, hasZones: false })).toBe("macro");
    // Locked (editing / spotlight) -> clamps stage/zone back to macro
    expect(resolveZoomLod(0.18, "zone", { hasStages: true, hasZones: true, locked: true })).toBe("macro");
  });

  it("lays out 2-layer nested StageFrames via ELK compound hierarchy with non-overlapping child stages", async () => {
    const layer: CanvasLayer = {
      nodes: [
        makeNode("a1", "采集一", { x: 0, y: 0, frameId: "s1" }),
        makeNode("a2", "采集二", { x: 10, y: 10, frameId: "s1" }),
        makeNode("b1", "加工一", { x: 20, y: 20, frameId: "s2" }),
      ],
      edges: [
        { id: "e1", from: "a1", to: "a2" },
        { id: "e2", from: "a2", to: "b1" },
      ],
      frames: [
        makeFrame("z1", "数据域"),
        makeFrame("s1", "采集阶段", { parentFrameId: "z1" }),
        makeFrame("s2", "加工阶段", { parentFrameId: "z1" }),
      ],
    };
    expect(shouldUseCompoundStageLayout(layer)).toBe(true);
    const ok = await autoLayoutLayer(layer);
    expect(ok).toBe(true);
    const s1 = layer.frames!.find((f) => f.id === "s1")!;
    const s2 = layer.frames!.find((f) => f.id === "s2")!;
    const z1 = layer.frames!.find((f) => f.id === "z1")!;
    const overlap = s1.x < s2.x + s2.w && s1.x + s1.w > s2.x && s1.y < s2.y + s2.h && s1.y + s1.h > s2.y;
    expect(overlap).toBe(false);
    expect(z1.x).toBeLessThanOrEqual(Math.min(s1.x, s2.x));
    expect(z1.x + z1.w).toBeGreaterThanOrEqual(Math.max(s1.x + s1.w, s2.x + s2.w));
  });
});

describe("Topology-aware 2-layer nesting creation (groupSelectedIntoStageFrame & resize capture)", () => {
  it("wraps an existing frame + external card into an outer Zone without emptying the original frame", () => {
    const layer: CanvasLayer = {
      nodes: [
        makeNode("n0", "思考未来总体镜像", { x: 20, y: 120 }),
        makeNode("n1", "过去", { x: 220, y: 100, frameId: "f1" }),
        makeNode("n2", "当下", { x: 220, y: 180, frameId: "f1" }),
      ],
      edges: [],
      frames: [makeFrame("f1", "阶段 1", { x: 192, y: 48, w: 180, h: 200, tint: "amber" })],
    };

    const res = groupSelectedIntoStageFrame(layer, new Set(["n0", "n1", "n2"]), { newFrameId: "z-new" });
    expect(res).toEqual({ ok: true, frameId: "z-new", mode: "outer-wrap" });

    const f1 = layer.frames!.find((f) => f.id === "f1")!;
    const zNew = layer.frames!.find((f) => f.id === "z-new")!;
    // Original frame keeps its cards and becomes a nested depth-1 child of z-new
    expect(f1.parentFrameId).toBe("z-new");
    expect(layer.nodes.find((n) => n.id === "n1")!.frameId).toBe("f1");
    expect(layer.nodes.find((n) => n.id === "n2")!.frameId).toBe("f1");
    // External card joins z-new directly
    expect(layer.nodes.find((n) => n.id === "n0")!.frameId).toBe("z-new");
    // New outer zone starts untitled, distinct tint, enclosing both f1 and n0
    expect(zNew.title).toBe("");
    expect(zNew.tint).not.toBe("amber");
    expect(zNew.x).toBeLessThan(20);
    expect(zNew.x + zNew.w).toBeGreaterThanOrEqual(f1.x + f1.w);
    expect(zNew.y).toBeLessThan(f1.y);
  });

  it("wraps multiple wholly-selected root leaf frames into one outer Zone", () => {
    const layer: CanvasLayer = {
      nodes: [
        makeNode("a1", "卡A1", { x: 40, y: 80, frameId: "f1" }),
        makeNode("a2", "卡A2", { x: 40, y: 150, frameId: "f1" }),
        makeNode("b1", "卡B1", { x: 320, y: 80, frameId: "f2" }),
      ],
      edges: [],
      frames: [
        makeFrame("f1", "阶段 1", { x: 12, y: 28, w: 180, h: 190, tint: "sky" }),
        makeFrame("f2", "阶段 2", { x: 292, y: 28, w: 180, h: 140, tint: "mint" }),
      ],
    };

    const res = groupSelectedIntoStageFrame(layer, new Set(["a1", "a2", "b1"]), { newFrameId: "z-wrap" });
    expect(res).toEqual({ ok: true, frameId: "z-wrap", mode: "outer-wrap" });
    expect(layer.frames!.find((f) => f.id === "f1")!.parentFrameId).toBe("z-wrap");
    expect(layer.frames!.find((f) => f.id === "f2")!.parentFrameId).toBe("z-wrap");
    expect(layer.nodes.find((n) => n.id === "a1")!.frameId).toBe("f1");
    expect(layer.nodes.find((n) => n.id === "b1")!.frameId).toBe("f2");
  });

  it("creates a nested inner child stage when grouping a strict subset inside an existing root frame", () => {
    const layer: CanvasLayer = {
      nodes: [
        makeNode("a1", "子一", { x: 40, y: 80, frameId: "z1" }),
        makeNode("a2", "子二", { x: 40, y: 150, frameId: "z1" }),
        makeNode("a3", "其余卡", { x: 280, y: 80, frameId: "z1" }),
      ],
      edges: [],
      frames: [makeFrame("z1", "总域", { x: 12, y: 28, w: 420, h: 220, tint: "sky" })],
    };

    const res = groupSelectedIntoStageFrame(layer, new Set(["a1", "a2"]), { newFrameId: "s-sub" });
    expect(res).toEqual({ ok: true, frameId: "s-sub", mode: "inner-nest" });
    const sub = layer.frames!.find((f) => f.id === "s-sub")!;
    expect(sub.parentFrameId).toBe("z1");
    expect(layer.nodes.find((n) => n.id === "a1")!.frameId).toBe("s-sub");
    expect(layer.nodes.find((n) => n.id === "a2")!.frameId).toBe("s-sub");
    expect(layer.nodes.find((n) => n.id === "a3")!.frameId).toBe("z1");
  });

  it("rejects wrapping an already 2-layer outer zone with max-depth without mutating ownership", () => {
    const layer: CanvasLayer = {
      nodes: [
        makeNode("n1", "内卡", { x: 60, y: 100, frameId: "s1" }),
        makeNode("ext", "外卡", { x: 420, y: 100 }),
      ],
      edges: [],
      frames: [
        makeFrame("z1", "大区", { x: 0, y: 0, w: 300, h: 240 }),
        makeFrame("s1", "子阶段", { x: 30, y: 60, w: 200, h: 140, parentFrameId: "z1" }),
      ],
    };

    const res = groupSelectedIntoStageFrame(layer, new Set(["n1", "ext"]), { newFrameId: "z-too-deep" });
    expect(res).toEqual({ ok: false, reason: "max-depth" });
    expect(layer.frames!.length).toBe(2);
    expect(layer.nodes.find((n) => n.id === "n1")!.frameId).toBe("s1");
    expect(layer.nodes.find((n) => n.id === "ext")!.frameId).toBeUndefined();
  });

  it("captures and detaches child leaf frames when resizing a root parent frame around them", () => {
    const layer: CanvasLayer = {
      nodes: [makeNode("c1", "卡1", { x: 140, y: 120, frameId: "s1" })],
      edges: [],
      frames: [
        makeFrame("z1", "外域", { x: 20, y: 20, w: 80, h: 120 }),
        makeFrame("s1", "阶段", { x: 112, y: 68, w: 180, h: 120 }),
      ],
    };

    syncNestedChildFramesForResizedParent(layer, "z1", { x: 20, y: 20, w: 340, h: 220 });
    expect(layer.frames!.find((f) => f.id === "s1")!.parentFrameId).toBe("z1");

    syncNestedChildFramesForResizedParent(layer, "z1", { x: 20, y: 20, w: 80, h: 120 });
    expect(layer.frames!.find((f) => f.id === "s1")!.parentFrameId).toBeUndefined();
  });

  it("wraps explicitly selected StageFrame(s) (including folded or empty frames) with cards or sibling frames", () => {
    const layer: CanvasLayer = {
      nodes: [
        makeNode("n1", "卡1", { x: 120, y: 100, frameId: "f-folded" }),
        makeNode("ext", "外部自由卡", { x: 420, y: 100 }),
      ],
      edges: [],
      frames: [
        makeFrame("f-folded", "折叠阶段", { x: 92, y: 48, w: 224, h: 66, collapsed: true, tint: "sky" }),
        makeFrame("f-empty", "空阶段", { x: 92, y: 200, w: 180, h: 120, tint: "mint" }),
      ],
    };

    // 1. Folded StageFrame + external free card -> outer zone wraps folded frame + external card
    const r1 = groupSelectedIntoStageFrame(layer, new Set(["ext"]), {
      newFrameId: "z-folded-wrap",
      selectedFrameIds: new Set(["f-folded"]),
    });
    expect(r1).toEqual({ ok: true, frameId: "z-folded-wrap", mode: "outer-wrap" });
    expect(layer.frames!.find((f) => f.id === "f-folded")!.parentFrameId).toBe("z-folded-wrap");
    expect(layer.nodes.find((n) => n.id === "n1")!.frameId).toBe("f-folded");
    expect(layer.nodes.find((n) => n.id === "ext")!.frameId).toBe("z-folded-wrap");

    // 2. Trying to wrap an already-nested outer zone + empty frame rejects with max-depth
    const r2 = groupSelectedIntoStageFrame(layer, new Set(), {
      newFrameId: "z-too-deep",
      selectedFrameIds: new Set(["z-folded-wrap", "f-empty"]),
    });
    expect(r2).toEqual({ ok: false, reason: "max-depth" });
  });
});

describe("Nested + Collapsed + Pinned Auto-Layout, Frame Clipboard & Mobile Outline", () => {
  it("prevents outer zones from ripping across each other when a child stage is pinned or collapsed", async () => {
    const buildScenario = (pinRightChild: boolean): CanvasLayer => ({
      nodes: [
        makeNode("d1", "思考1", { x: 80, y: 120, frameId: "deep", flow: "wait" }),
        makeNode("d2", "思考2", { x: 80, y: 190, frameId: "deep", flow: "active" }),
        makeNode("d3", "思考3", { x: 80, y: 260, frameId: "deep" }),
        makeNode("k1", "为什么会这么做呢?", { x: 260, y: 460, frameId: "key-era" }),
        makeNode("s1", "过去", { x: 1120, y: 280, frameId: "stage1" }),
        makeNode("s2", "当下", { x: 1120, y: 360, frameId: "stage1" }),
        makeNode("p1", "本周作战桌", {
          x: 960,
          y: 620,
          frameId: "zone-right",
          portal: { boardId: "b-week", fallbackTitle: "本周作战桌" },
        }),
      ],
      edges: [
        { id: "e1", from: "d1", to: "s1" },
        { id: "e2", from: "d2", to: "s2" },
        { id: "e3", from: "p1", to: "d1" },
        { id: "e4", from: "p1", to: "s2" },
      ],
      frames: [
        makeFrame("zone-left", "", { x: 20, y: 40, w: 620, h: 560, tint: "mint" }),
        makeFrame("deep", "深度思考", {
          parentFrameId: "zone-left",
          collapsed: true,
          x: 48,
          y: 72,
          w: 360,
          h: 280,
          tint: "rose",
        }),
        makeFrame("key-era", "关键时代", {
          parentFrameId: "zone-left",
          pinned: true,
          x: 200,
          y: 360,
          w: 340,
          h: 220,
          tint: "sky",
        }),
        makeFrame("zone-right", "", { x: 920, y: 180, w: 320, h: 540, tint: "mint" }),
        makeFrame("stage1", "阶段 1", {
          parentFrameId: "zone-right",
          pinned: pinRightChild,
          x: 1090,
          y: 220,
          w: 130,
          h: 210,
          tint: "amber",
        }),
      ],
    });

    // Case A: Both outer zones contain a pinned child -> both stay anchored (returns false, zero corruption)
    const bothPinned = buildScenario(true);
    const changedBoth = await autoLayoutLayer(bothPinned);
    expect(changedBoth).toBe(false);

    // Case B: Left outer zone has pinned child, right outer zone is unlocked -> right lays out cleanly without overlapping left
    const leftPinnedOnly = buildScenario(false);
    const changedRight = await autoLayoutLayer(leftPinnedOnly);
    expect(changedRight).toBe(true);
    const zl = leftPinnedOnly.frames!.find((f) => f.id === "zone-left")!;
    const zr = leftPinnedOnly.frames!.find((f) => f.id === "zone-right")!;
    const overlapZones =
      zl.x < zr.x + zr.w && zl.x + zl.w > zr.x && zl.y < zr.y + zr.h && zl.y + zl.h > zr.y;
    expect(overlapZones).toBe(false);

    // Case C: Unlocked 2-layer layout with collapsed child preserves collapsed frame's expanded w/h and translates hidden cards rigidly
    const allUnlocked = buildScenario(false);
    allUnlocked.frames!.forEach((f) => delete f.pinned);
    const deepBefore = allUnlocked.frames!.find((f) => f.id === "deep")!;
    const d1Before = allUnlocked.nodes.find((n) => n.id === "d1")!;
    const relDx = d1Before.x - deepBefore.x;
    const relDy = d1Before.y - deepBefore.y;
    const changedAll = await autoLayoutLayer(allUnlocked);
    expect(changedAll).toBe(true);
    const deepAfter = allUnlocked.frames!.find((f) => f.id === "deep")!;
    const d1After = allUnlocked.nodes.find((n) => n.id === "d1")!;
    expect(deepAfter.w).toBe(360);
    expect(deepAfter.h).toBe(280);
    expect(Math.abs((d1After.x - deepAfter.x) - relDx)).toBeLessThanOrEqual(2);
    expect(Math.abs((d1After.y - deepAfter.y) - relDy)).toBeLessThanOrEqual(2);
    const zlC = allUnlocked.frames!.find((f) => f.id === "zone-left")!;
    const zrC = allUnlocked.frames!.find((f) => f.id === "zone-right")!;
    const overlapZonesC =
      zlC.x < zrC.x + zrC.w && zlC.x + zlC.w > zrC.x && zlC.y < zrC.y + zrC.h && zlC.y + zlC.h > zrC.y;
    expect(overlapZonesC).toBe(false);
  });

  it("clones selected nested StageFrames with fresh IDs and remapped parentFrameId/frameId", () => {
    const nodes = [
      makeNode("n1", "卡一", { x: 100, y: 120, frameId: "s1" }),
      makeNode("n2", "卡二", { x: 100, y: 200, frameId: "z1" }),
    ];
    const edges = [{ id: "e1", from: "n1", to: "n2" }];
    const frames = [
      makeFrame("z1", "外域", { x: 40, y: 40, w: 300, h: 280 }),
      makeFrame("s1", "子阶段", { parentFrameId: "z1", x: 70, y: 88, w: 220, h: 120 }),
    ];
    let seq = 0;
    const cloned = cloneSubgraphWithFreshIds(nodes, edges, (p) => `${p}-fresh-${++seq}`, frames);
    expect(cloned.frames).toHaveLength(2);
    const cz = cloned.frames.find((f) => f.title === "外域")!;
    const cs = cloned.frames.find((f) => f.title === "子阶段")!;
    expect(cz.id).not.toBe("z1");
    expect(cs.id).not.toBe("s1");
    expect(cs.parentFrameId).toBe(cz.id);
    expect(cloned.nodes.find((n) => n.title === "卡一")!.frameId).toBe(cs.id);
    expect(cloned.nodes.find((n) => n.title === "卡二")!.frameId).toBe(cz.id);
    expect(cloned.edges).toHaveLength(1);
    expect(cloned.edges[0].from).toBe(cloned.nodes.find((n) => n.title === "卡一")!.id);
  });

  it("projects 2-layer nested StageFrames hierarchically in mobile stage outline", () => {
    const layer: CanvasLayer = {
      nodes: [
        makeNode("n1", "阶段卡", { x: 120, y: 120, frameId: "s1" }),
        makeNode("n2", "域卡", { x: 120, y: 260, frameId: "z1" }),
      ],
      edges: [],
      frames: [
        makeFrame("z1", "外域", { x: 40, y: 40, w: 320, h: 320 }),
        makeFrame("s1", "子阶段", { parentFrameId: "z1", x: 80, y: 90, w: 200, h: 120 }),
      ],
    };
    const outline = buildMobileOutline(layer, "stage");
    expect(outline.groups.map((g) => ({ title: g.title, depth: g.stageDepth, count: g.rows.length }))).toEqual([
      { title: "外域", depth: 0, count: 1 },
      { title: "子阶段", depth: 1, count: 1 },
    ]);
  });

  it("expands selected StageFrames for batch partial auto-layout without ever falling back to full-board layout", () => {
    const layer: CanvasLayer = {
      nodes: [
        makeNode("a1", "卡A1", { frameId: "f1" }),
        makeNode("a2", "卡A2", { frameId: "f1" }),
        makeNode("b1", "卡B1", { frameId: "f2" }),
        makeNode("free", "未选中卡"),
      ],
      edges: [],
      frames: [
        makeFrame("f1", "阶段1"),
        makeFrame("f2", "阶段2"),
        makeFrame("f-empty1", "空框1"),
        makeFrame("f-empty2", "空框2"),
      ],
    };
    // MultiSelectBar batch layout with 2 frames selected (0 direct card IDs) expands to their 3 member cards
    const r1 = resolveAutoLayoutTargets(layer, [], new Set(), new Set(["f1", "f2"]));
    expect(r1.kind).toBe("partial");
    if (r1.kind === "partial") {
      expect(Array.from(r1.targetSet).sort()).toEqual(["a1", "a2", "b1"]);
    }
    // MultiSelectBar batch layout with 2 empty frames never falls back to full-board layout
    const r2 = resolveAutoLayoutTargets(layer, [], new Set(), new Set(["f-empty1", "f-empty2"]));
    expect(r2.kind).toBe("insufficient");
  });

  it("gates stage semantic zoom LOD on meaningful framing ratio rather than a single incidental card", () => {
    const mostlyLoose: CanvasLayer = {
      nodes: [
        makeNode("f1", "框内唯一卡", { frameId: "s1" }),
        makeNode("l1", "散1"),
        makeNode("l2", "散2"),
        makeNode("l3", "散3"),
        makeNode("l4", "散4"),
      ],
      edges: [],
      frames: [makeFrame("s1", "偶发框")],
    };
    expect(layerHasMeaningfulStages(mostlyLoose)).toBe(false);
    mostlyLoose.nodes[1].frameId = "s1";
    expect(layerHasMeaningfulStages(mostlyLoose)).toBe(true);
  });
});

describe("Zero-line StageFrame flow (single-card framing, empty stages & frame-preserving Enter)", () => {
  it("frames a single free card cleanly, enforces 2-layer nesting ceiling, and rejects 0 items", () => {
    const layer: CanvasLayer = {
      nodes: [
        makeNode("n1", "卡一", { x: 100, y: 100 }),
        makeNode("n2", "邻卡", { x: 100, y: 170 }),
      ],
      edges: [],
      frames: [],
    };
    expect(groupSelectedIntoStageFrame(layer, new Set(), { newFrameId: "f0" })).toEqual({
      ok: false,
      reason: "too-few",
    });

    const r1 = groupSelectedIntoStageFrame(layer, new Set(["n1"]), { newFrameId: "f1" });
    expect(r1).toEqual({ ok: true, frameId: "f1", mode: "flat" });
    expect(layer.nodes[0].frameId).toBe("f1");
    const f1 = layer.frames!.find((f) => f.id === "f1")!;
    // Neighbor card n2 must be pushed clear of the newly created StageFrame shell
    expect(layer.nodes[1].y).toBeGreaterThanOrEqual(f1.y + f1.h);

    // Grouping the sole card of depth-0 leaf frame f1 wraps f1 in an outer zone
    const r2 = groupSelectedIntoStageFrame(layer, new Set(["n1"]), { newFrameId: "z1" });
    expect(r2).toEqual({ ok: true, frameId: "z1", mode: "outer-wrap" });
    expect(f1.parentFrameId).toBe("z1");

    // Grouping the sole card inside depth-1 frame f1 rejects with max-depth without mutation
    const r3 = groupSelectedIntoStageFrame(layer, new Set(["n1"]), { newFrameId: "z-too-deep" });
    expect(r3).toEqual({ ok: false, reason: "max-depth" });
    expect(layer.frames).toHaveLength(2);
  });

  it("places consecutive empty StageFrames horizontally side-by-side, top-aligned, with rotating tints", () => {
    const layer: CanvasLayer = { nodes: [], edges: [], frames: [] };
    const f1 = createEmptyStageFrameInLayer(layer, { newFrameId: "f1", preferredCenter: { x: 400, y: 300 } });
    const f2 = createEmptyStageFrameInLayer(layer, { newFrameId: "f2", preferredCenter: { x: 400, y: 300 } });
    const f3 = createEmptyStageFrameInLayer(layer, { newFrameId: "f3", preferredCenter: { x: 400, y: 300 } });

    expect(f1.tint).toBe("sky");
    expect(f2.tint).toBe("mint");
    expect(f3.tint).toBe("lavender");
    expect(f2.y).toBe(f1.y);
    expect(f3.y).toBe(f1.y);
    expect(f2.x).toBeGreaterThanOrEqual(f1.x + f1.w + SPATIAL_GAP_X);
    expect(f3.x).toBeGreaterThanOrEqual(f2.x + f2.w + SPATIAL_GAP_X);
  });

  it("keeps Enter-stacked cards inside the same StageFrame, cascades middle inserts & pushes external frames clear", () => {
    const layer: CanvasLayer = {
      nodes: [
        makeNode("a1", "第一条", { x: 100, y: 100, frameId: "f1" }),
        makeNode("a2", "第二条", { x: 100, y: 176, frameId: "f1" }),
        makeNode("a3", "第三条", { x: 100, y: 252, frameId: "f1" }),
        makeNode("ext", "下方外框卡", { x: 100, y: 400, frameId: "f2" }),
      ],
      edges: [],
      frames: [
        makeFrame("f1", "现状", { x: 72, y: 48, w: 220, h: 276, tint: "sky" }),
        makeFrame("f2", "下游阶段", { x: 72, y: 348, w: 220, h: 124, tint: "mint" }),
      ],
    };

    // Insert below middle card a1 -> stays inside f1, left-aligned, cascades a2 & a3 & f2 down, 0 edges created
    const snap = captureRootSnapshot(layer);
    const created = spawnStackedCardBelowInLayer(layer, "a1", "a-new");
    expect(created).not.toBeNull();
    expect(created!.frameId).toBe("f1");
    expect(created!.x).toBe(100);
    expect(layer.edges).toHaveLength(0);

    const a2 = layer.nodes.find((n) => n.id === "a2")!;
    const a3 = layer.nodes.find((n) => n.id === "a3")!;
    expect(a2.y).toBeGreaterThanOrEqual(created!.y + 46);
    expect(a3.y).toBeGreaterThanOrEqual(a2.y + 48);
    const f1 = layer.frames!.find((f) => f.id === "f1")!;
    const f2 = layer.frames!.find((f) => f.id === "f2")!;
    expect(f2.y).toBeGreaterThanOrEqual(f1.y + f1.h);

    // Reverting an Esc-cancelled spawn restores sibling cards and StageFrame height exactly
    const shifts = diffRootShifts(snap, layer, "a-new");
    deleteNodesPreservingTrees(layer, new Set(["a-new"]));
    revertExternalCollisionShifts(layer, shifts);
    expect(layer.nodes.find((n) => n.id === "a2")!.y).toBe(176);
    expect(layer.nodes.find((n) => n.id === "a3")!.y).toBe(252);
    expect(f1.h).toBe(276);
    expect(f2.y).toBe(348);
  });

  it("cascades N-level intra-zone sibling child frames and skips ancestor zone in collectPlacementObstacles", () => {
    const layer: CanvasLayer = {
      nodes: [
        makeNode("s1a", "子一卡", { x: 100, y: 120, frameId: "s1" }),
        makeNode("s2a", "子二卡", { x: 100, y: 260, frameId: "s2" }),
        makeNode("s3a", "子三卡", { x: 100, y: 400, frameId: "s3" }),
      ],
      edges: [],
      frames: [
        makeFrame("z1", "大区", { x: 40, y: 40, w: 300, h: 460, tint: "lavender" }),
        makeFrame("s1", "阶段1", { parentFrameId: "z1", x: 72, y: 76, w: 220, h: 116, tint: "sky" }),
        makeFrame("s2", "阶段2", { parentFrameId: "z1", x: 72, y: 216, w: 220, h: 116, tint: "mint" }),
        makeFrame("s3", "阶段3", { parentFrameId: "z1", x: 72, y: 356, w: 220, h: 116, tint: "amber" }),
      ],
    };

    // Ancestor z1 must NOT appear as an obstacle when targeting depth-1 child frame s1
    const obs = collectPlacementObstacles(layer, { targetFrameId: "s1" });
    expect(obs).toHaveLength(2); // only s2 and s3, never s1 or z1

    // Stacking inside s1 expands s1 and cascades s2 -> s3 -> z1 with zero overlap
    const created = spawnStackedCardBelowInLayer(layer, "s1a", "s1b");
    expect(created?.frameId).toBe("s1");
    const { frameRects } = resolveLayerGeometry(layer);
    const r1 = frameRects.get("s1")!;
    const r2 = frameRects.get("s2")!;
    const r3 = frameRects.get("s3")!;
    const rz = frameRects.get("z1")!;
    expect(r2.y).toBeGreaterThanOrEqual(r1.y + r1.h);
    expect(r3.y).toBeGreaterThanOrEqual(r2.y + r2.h);
    expect(rz.y + rz.h).toBeGreaterThanOrEqual(r3.y + r3.h);
  });
});
