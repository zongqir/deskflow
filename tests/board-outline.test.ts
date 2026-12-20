import { describe, expect, it } from "vitest";
import type { Board, CardNode, EdgeItem, StageFrame } from "../shared/types.js";
import {
  buildBoardOutline,
  computeCollapsedIdsForDepth,
  computeInitialOutlineCollapsed,
  filterVisibleOutlineRows,
  resolveActiveOutlinePreset,
} from "../src/domain/boardOutline.js";
import { buildMobileOutline } from "../src/domain/mobileOutline.js";
import {
  computeCameraGlideDuration,
  computeMacroFrameTitleScale,
  easeCameraGlide,
  interpolateCameraViewport,
  resolveCardFocusScale,
} from "../src/domain/index.js";

const FIXED_NOW = new Date(2026, 11, 18, 10, 0, 0);

function makeCard(id: string, overrides: Partial<CardNode> = {}): CardNode {
  return {
    id,
    html: `<p>${overrides.title ?? id}</p>`,
    title: overrides.title ?? id,
    x: 0,
    y: 0,
    weight: 0,
    flow: "none",
    done: false,
    children: { nodes: [], edges: [] },
    ...overrides,
  };
}

function makeEdge(from: string, to: string, overrides: Partial<EdgeItem> = {}): EdgeItem {
  return { id: `e-${from}-${to}`, from, to, ...overrides };
}

function makeBoard(
  nodes: CardNode[],
  edges: EdgeItem[] = [],
  frames: StageFrame[] = []
): Board {
  return {
    id: "b-outline",
    name: "结构测试盘",
    archived: false,
    schemaVersion: 2,
    createdAt: "2026-12-18T00:00:00Z",
    updatedAt: "2026-12-18T00:00:00Z",
    root: { nodes, edges, frames },
  };
}

describe("buildBoardOutline", () => {
  it("keeps cross-frame edges inside their own stage groups and records extraUpstream", () => {
    const f1: StageFrame = { id: "f1", title: "阶段一", x: 0, y: 0, w: 300, h: 200, tint: "sky" };
    const f2: StageFrame = { id: "f2", title: "阶段二", x: 400, y: 0, w: 300, h: 200, tint: "mint" };
    const a = makeCard("a", { title: "调研", x: 20, y: 40, frameId: "f1" });
    const b = makeCard("b", { title: "开发", x: 420, y: 40, frameId: "f2" });
    const free = makeCard("u", { title: "自由卡", x: 100, y: 300 });

    const model = buildBoardOutline(
      makeBoard([a, b, free], [makeEdge("a", "b", { label: "交付" })], [f1, f2]),
      FIXED_NOW
    );

    const stages = model.rows.filter((r) => r.kind === "stage");
    expect(stages.map((s) => s.title)).toEqual(["阶段一", "阶段二", "Free canvas"]);

    const rowB = model.rows.find((r) => r.nodeId === "b")!;
    expect(rowB.parentRowId).toBe("stage::f2");
    expect(rowB.extraUpstream?.map((u) => u.nodeId)).toEqual(["a"]);
    expect(model.presets.map((p) => p.id)).toEqual(["stages", "all"]);
  });

  it("strictly requires explicit frameId at runtime and ignores unmigrated spatial overlap", () => {
    const f1: StageFrame = { id: "f1", title: "需求与评审", x: -340, y: -30, w: 540, h: 250, tint: "sky" };
    const f2: StageFrame = { id: "f2", title: "日常推进", x: 240, y: -30, w: 240, h: 250, tint: "mint" };
    const in1 = makeCard("in1", { title: "排期边界", x: -240, y: 40, frameId: "f1" });
    const in2 = makeCard("in2", { title: "代码评审", x: 300, y: 40 }); // geometrically inside f2, no frameId
    const out = makeCard("out", { title: "线上报警", x: 40, y: -140 });

    const model = buildBoardOutline(makeBoard([in1, in2, out], [], [f1, f2]), FIXED_NOW);
    expect(model.rows.find((r) => r.nodeId === "in1")?.parentRowId).toBe("stage::f1");
    expect(model.rows.find((r) => r.nodeId === "in2")?.parentRowId).toBe("unframed:");
    expect(model.rows.find((r) => r.nodeId === "out")?.parentRowId).toBe("unframed:");
  });

  it("expands recursive sub-canvases before same-layer edges with accurate path and origin", () => {
    const sub1 = makeCard("sub-1", { title: "子任务一", x: 0, y: 0 });
    const sub2 = makeCard("sub-2", { title: "子任务二", x: 200, y: 0, weight: 1, flow: "fuzzy" });
    const parent = makeCard("p", {
      title: "主模块",
      x: 0,
      y: 0,
      weight: 1,
      children: { nodes: [sub1, sub2], edges: [makeEdge("sub-1", "sub-2")] },
    });
    const next = makeCard("n", { title: "后续上线", x: 240, y: 0 });

    const model = buildBoardOutline(makeBoard([parent, next], [makeEdge("p", "n")]), FIXED_NOW);

    expect(model.rows.map((r) => `${r.depth}:${r.origin}:${r.nodeId}`)).toEqual([
      "0:root:p",
      "1:subcanvas:sub-1",
      "2:edge:sub-2",
      "1:edge:n",
    ]);
    const sub2Row = model.rows.find((r) => r.nodeId === "sub-2")!;
    expect(sub2Row.path).toEqual(["p"]);
    expect(model.summary.nestedActiveCount).toBe(2);
    expect(model.presets.map((p) => p.id)).toEqual(["skeleton", "two", "all"]);
  });

  it("handles DAG multi-parent convergence and directed cycles without duplication or infinite loops", () => {
    const r1 = makeCard("r1", { title: "源1", x: 0, y: 0 });
    const r2 = makeCard("r2", { title: "源2", x: 0, y: 100 });
    const shared = makeCard("shared", { title: "汇聚点", x: 220, y: 50 });
    const c1 = makeCard("c1", { title: "环1", x: 0, y: 300 });
    const c2 = makeCard("c2", { title: "环2", x: 200, y: 300 });

    const model = buildBoardOutline(
      makeBoard(
        [r1, r2, shared, c1, c2],
        [
          makeEdge("r1", "shared", { dashed: true }),
          makeEdge("r2", "shared", { dashed: false }),
          makeEdge("c1", "c2"),
          makeEdge("c2", "c1"),
        ]
      ),
      FIXED_NOW
    );

    const cardIds = model.rows.map((r) => r.nodeId);
    expect(cardIds.length).toBe(5);
    expect(new Set(cardIds).size).toBe(5);
    // Solid parent r2 wins over dashed parent r1
    const sharedRow = model.rows.find((r) => r.nodeId === "shared")!;
    expect(sharedRow.parentRowId).toBe("card::r2");
    expect(sharedRow.extraUpstream?.map((u) => u.nodeId)).toEqual(["r1"]);
  });

  it("keeps done bridge parents in main tree while moving fully completed branches to doneItems", () => {
    const doneParent = makeCard("dp", { title: "已完成前置", done: true, x: 0, y: 0 });
    const activeChild = makeCard("ac", { title: "进行中下游", done: false, x: 200, y: 0 });
    const doneLeaf = makeCard("dl", { title: "已完结叶子", done: true, x: 200, y: 100 });
    const doneStandalone = makeCard("ds", { title: "已完结独立", done: true, x: 0, y: 200 });

    const model = buildBoardOutline(
      makeBoard(
        [doneParent, activeChild, doneLeaf, doneStandalone],
        [makeEdge("dp", "ac"), makeEdge("dp", "dl")]
      ),
      FIXED_NOW
    );

    expect(model.rows.map((r) => r.nodeId)).toEqual(["dp", "ac"]);
    expect(model.rows[0].done).toBe(true);
    expect(model.doneItems.map((d) => d.nodeId)).toEqual(["dl", "ds"]);
  });

  it("computes deterministic depth folding and exact state-identity preset matching", () => {
    const f1: StageFrame = { id: "f1", title: "阶段一", x: 0, y: 0, w: 400, h: 200 };
    const root = makeCard("r", { title: "总项", frameId: "f1", x: 20, y: 40 });
    const child = makeCard("c", { title: "子项", frameId: "f1", x: 200, y: 40 });

    const model = buildBoardOutline(makeBoard([root, child], [makeEdge("r", "c")], [f1]), FIXED_NOW);
    expect(model.presets.map((p) => p.id)).toEqual(["stages", "skeleton", "all"]);

    const stagesCollapsed = computeCollapsedIdsForDepth(model.rows, 0);
    expect(filterVisibleOutlineRows(model.rows, stagesCollapsed).map((r) => r.id)).toEqual(["stage::f1"]);
    expect(resolveActiveOutlinePreset(model, stagesCollapsed)).toBe("stages");

    const skeletonCollapsed = computeCollapsedIdsForDepth(model.rows, 1);
    expect(filterVisibleOutlineRows(model.rows, skeletonCollapsed).map((r) => r.id)).toEqual([
      "stage::f1",
      "card::r",
    ]);
    expect(resolveActiveOutlinePreset(model, skeletonCollapsed)).toBe("skeleton");

    const allCollapsed = computeCollapsedIdsForDepth(model.rows, Infinity);
    expect(filterVisibleOutlineRows(model.rows, allCollapsed).length).toBe(3);
    expect(resolveActiveOutlinePreset(model, allCollapsed)).toBe("all");
  });

  it("defaults dense boards (>14 active cards) to skeleton collapse and small boards to expanded", () => {
    const small = buildBoardOutline(makeBoard([makeCard("a"), makeCard("b")], [makeEdge("a", "b")]));
    expect(computeInitialOutlineCollapsed(small).size).toBe(0);

    const nodes = [makeCard("root", { x: 0, y: 0 })];
    const edges: EdgeItem[] = [];
    for (let i = 0; i < 16; i += 1) {
      nodes.push(makeCard(`c${i}`, { x: 200, y: i * 50 }));
      edges.push(makeEdge("root", `c${i}`));
    }
    const dense = buildBoardOutline(makeBoard(nodes, edges));
    const initial = computeInitialOutlineCollapsed(dense);
    expect(resolveActiveOutlinePreset(dense, initial)).toBe("skeleton");
    expect(filterVisibleOutlineRows(dense.rows, initial).map((r) => r.nodeId)).toEqual(["root"]);
  });

  it("shares identical StageFrame reading order and explicit-only membership with mobile stage lens", () => {
    const frames: StageFrame[] = [
      { id: "f-right", title: "右侧同带框", x: 520, y: 75, w: 260, h: 180 },
      { id: "f-left", title: "左侧同带框", x: 20, y: 10, w: 260, h: 180 },
      { id: "f-child", title: "内嵌子框", x: 40, y: 60, w: 180, h: 100, parentFrameId: "f-left" },
      { id: "f-next-row", title: "次行框", x: 10, y: 360, w: 260, h: 180 },
    ];
    const nodes: CardNode[] = [
      makeCard("n-left", { title: "左卡", frameId: "f-left", x: 30, y: 20 }),
      makeCard("n-child", { title: "子卡", frameId: "f-child", x: 60, y: 80 }),
      makeCard("n-right", { title: "右卡", frameId: "f-right", x: 540, y: 90 }),
      makeCard("n-row2", { title: "次行卡", frameId: "f-next-row", x: 20, y: 380 }),
      // Geometrically inside f-right without explicit frameId -> must land in unframed on BOTH views
      makeCard("n-free", { title: "未显式归属", x: 560, y: 120 }),
    ];
    const board = makeBoard(nodes, [], frames);

    const desktop = buildBoardOutline(board, FIXED_NOW);
    const desktopStageTitles = desktop.rows
      .filter((r) => r.kind === "stage")
      .map((r) => r.title);
    const mobile = buildMobileOutline(board.root, "stage", FIXED_NOW);
    const mobileStageTitles = mobile.groups.map((g) => g.title);

    // Expect identical band-ordered stage sequence: f-left -> f-child -> f-right -> f-next-row -> unframed
    expect(desktopStageTitles).toEqual(["左侧同带框", "内嵌子框", "右侧同带框", "次行框", "Free canvas"]);
    expect(mobileStageTitles).toEqual(["左侧同带框", "内嵌子框", "右侧同带框", "次行框", "Ungrouped"]);

    expect(desktop.rows.find((r) => r.nodeId === "n-free")?.parentRowId).toBe("unframed:");
    expect(mobile.groups.at(-1)?.rows.map((r) => r.node.id)).toEqual(["n-free"]);
  });
});

describe("computeMacroFrameTitleScale", () => {
  it("keeps StageFrame headers near ~10.5px readable across macro scales and clamps safely", () => {
    expect(computeMacroFrameTitleScale(0.56)).toBeCloseTo(1.70, 2);
    expect(computeMacroFrameTitleScale(0.45)).toBeCloseTo(2.12, 2);
    expect(computeMacroFrameTitleScale(0.35)).toBe(2.65);
    expect(computeMacroFrameTitleScale(0.15)).toBe(2.65);
    expect(computeMacroFrameTitleScale(1.0)).toBe(1.2);
  });
});

describe("smooth camera glide math", () => {
  it("eases monotonically with soft launch and feather-soft settle", () => {
    expect(easeCameraGlide(0)).toBe(0);
    expect(easeCameraGlide(1)).toBe(1);
    let prev = 0;
    for (let i = 1; i <= 20; i += 1) {
      const val = easeCameraGlide(i / 20);
      expect(val).toBeGreaterThanOrEqual(prev);
      expect(val).toBeLessThanOrEqual(1);
      prev = val;
    }
    // Gentle launch (no harsh first-frame teleport) and smooth long tail
    expect(easeCameraGlide(0.05)).toBeLessThan(0.08);
    expect(easeCameraGlide(0.5)).toBeGreaterThan(0.65);
    expect(easeCameraGlide(0.8)).toBeGreaterThan(0.94);
  });

  it("interpolates world focal center linearly and scale exponentially (straight zoom+pan path)", () => {
    const start = { x: -400 * 0.4, y: -200 * 0.4, scale: 0.4 };
    const target = { x: -1000 * 1.0, y: -500 * 1.0, scale: 1.0 };

    const mid = interpolateCameraViewport(start, target, 0.5);
    // Exponential scale midpoint = sqrt(0.4 * 1.0)
    expect(mid.scale).toBeCloseTo(Math.sqrt(0.4), 4);
    // World focal point at t=0.5 must be exact midpoint (700, 350) with zero sideways arc
    expect(-mid.x / mid.scale).toBeCloseTo(700, 3);
    expect(-mid.y / mid.scale).toBeCloseTo(350, 3);

    expect(interpolateCameraViewport(start, target, 0)).toEqual(start);
    expect(interpolateCameraViewport(start, target, 1)).toEqual(target);
  });

  it("scales glide duration with travel distance and zoom change inside [260ms, 460ms]", () => {
    const nearby = computeCameraGlideDuration(
      { x: 0, y: 0, scale: 1 },
      { x: -120, y: 0, scale: 1 },
      1440,
      900
    );
    const farZoom = computeCameraGlideDuration(
      { x: 0, y: 0, scale: 0.35 },
      { x: -1400, y: -600, scale: 1 },
      1440,
      900
    );
    expect(nearby).toBeGreaterThanOrEqual(260);
    expect(nearby).toBeLessThan(320);
    expect(farZoom).toBeGreaterThan(400);
    expect(farZoom).toBeLessThanOrEqual(460);
  });

  it("preserves comfortable reading scale on card jumps and normalizes extreme zoom to 1.0", () => {
    expect(resolveCardFocusScale(0.92)).toBe(0.92);
    expect(resolveCardFocusScale(1.15)).toBe(1.15);
    expect(resolveCardFocusScale(0.35)).toBe(1);
    expect(resolveCardFocusScale(0.6)).toBe(1);
    expect(resolveCardFocusScale(1.8)).toBe(1);
  });
});
