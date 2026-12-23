import { describe, expect, it } from "vitest";
import { reconcileEdgeOverridesAfterLayout } from "../src/domain/layoutAnchoring.js";
import {
  classifyStagePointerDown,
  classifyWheelInput,
  computeCenterAtScaleViewport,
  computeCurvedEdge,
  computeDesktopZoomResetTarget,
  computeFitViewport,
  computeGridLayerLayout,
  computeLayerContentBounds,
  computeMobileZoomToggleTarget,
  computeParallelSpreadMap,
  computeRelativeOverlayTransform,
  findNonOverlappingGroupOffset,
  findNonOverlappingWorldPos,
  formatGridTransform,
  formatWorldTransform,
  GRID_LAYER_PAD_PX,
  isLayerContentOffscreen,
  isMultiSelectModifier,
  isStoredViewportValidForLayer,
  MAX_SCALE,
  MIN_SCALE,
  pickNearestPortSide,
  resolveCardPointerSelection,
  screenToWorld,
  snapViewportToDevicePixels,
  worldToScreen,
  zoomAtPoint,
  zoomAtViewportCenter,
} from "../src/domain/geometry.js";
import {
  autoLayoutLayer,
  DEFAULT_CARD_BOX,
  estimateCardBox,
  LAYOUT_COL_GAP,
  LAYOUT_ROW_GAP,
  LAYOUT_SUBTREE_EXTRA_GAP,
} from "../src/domain/autoLayout.js";
import {
  alignNodesCleanly,
  appendBalancedChild,
  deleteNodesPreservingTrees,
  inferNodeBranchSide,
  spawnChildAtPort,
} from "../src/domain/branchLayout.js";
import { migrateBoardToV2, resolveLayerGeometry } from "../src/domain/layerGeometry.js";
import { selectAllLayerNodeIds } from "../src/domain/causalGraph.js";
import { computeRenderedEdges } from "../src/canvas/canvasGeometry.js";
import { createStarterBoard } from "./fixtures/starterBoard.js";

describe("world/screen geometry & cursor-centered zoom", () => {
  it("inverts worldToScreen and screenToWorld precisely", () => {
    const vp = { x: 120, y: -45, scale: 1.4 };
    const s = worldToScreen(240, -110, vp, 1280, 720);
    const w = screenToWorld(s.x, s.y, vp, 1280, 720);
    expect(w.x).toBeCloseTo(240, 5);
    expect(w.y).toBeCloseTo(-110, 5);
  });

  it("keeps the world point under cursor stationary on zoom", () => {
    const vp = { x: 40, y: -20, scale: 1 };
    const cursor = { x: 830, y: 210 };
    const before = screenToWorld(cursor.x, cursor.y, vp, 1280, 720);
    const nextVp = zoomAtPoint(vp, 1.65, cursor.x, cursor.y, 1280, 720);
    const after = screenToWorld(cursor.x, cursor.y, nextVp, 1280, 720);
    expect(after.x).toBeCloseTo(before.x, 5);
    expect(after.y).toBeCloseTo(before.y, 5);
  });

  it("draws a straight line when aligned and smooth S-curve when vertically offset", () => {
    const aligned = computeCurvedEdge({ x: 100, y: 100 }, { x: 420, y: 100 }, 80, 24, 70, 24);
    expect(aligned).not.toBeNull();
    // Horizontally aligned -> crisp straight line from source right edge (183) to target left edge (342)
    expect(aligned!.path).toBe("M 183.0 100.0 L 342.0 100.0");

    const offset = computeCurvedEdge({ x: 100, y: 100 }, { x: 420, y: 200 }, 80, 24, 70, 24);
    expect(offset).not.toBeNull();
    expect(offset!.path.startsWith("M 183.0 100.0 C ")).toBe(true);
    expect(offset!.path.endsWith(" 342.0 200.0")).toBe(true);
    expect(offset!.mid.x).toBeCloseTo(262.5, 1);
    expect(offset!.mid.y).toBeCloseTo(150, 1);

    // Ortho routing: aligned stays straight; horizontal & vertical offsets emit rounded Q corners
    const orthoAligned = computeCurvedEdge({ x: 100, y: 100 }, { x: 420, y: 100 }, 80, 24, 70, 24, "ortho");
    expect(orthoAligned!.path).toBe("M 183.0 100.0 L 342.0 100.0");

    const orthoHoriz = computeCurvedEdge({ x: 100, y: 100 }, { x: 420, y: 220 }, 80, 24, 70, 24, "ortho");
    expect(orthoHoriz!.path).toContain(" Q ");
    expect(orthoHoriz!.path.startsWith("M 183.0 100.0 L ")).toBe(true);
    expect(orthoHoriz!.path.endsWith(" L 342.0 220.0")).toBe(true);

    const orthoVert = computeCurvedEdge({ x: 100, y: 100 }, { x: 140, y: 320 }, 80, 24, 70, 24, "ortho");
    expect(orthoVert!.path).toContain(" Q ");
    expect(orthoVert!.path.startsWith("M 100.0 127.0 L ")).toBe(true);
    expect(orthoVert!.path.endsWith(" L 140.0 288.0")).toBe(true);
  });

  it("honors explicit port sides and wraps cleanly around cards without stabbing through them", () => {
    const wideBox = { left: 0, right: 160, top: 0, bottom: 40 };
    expect(pickNearestPortSide({ x: 80, y: -5 }, wideBox)).toBe("top");
    expect(pickNearestPortSide({ x: 80, y: 46 }, wideBox)).toBe("bottom");
    expect(pickNearestPortSide({ x: 155, y: 20 }, wideBox)).toBe("right");
    expect(pickNearestPortSide({ x: 5, y: 20 }, wideBox)).toBe("left");

    // User's exact wrap-around case: lower card ("we") connecting to upper card's ("我们的") TOP port
    const lower = { x: 100, y: 220 };
    const upper = { x: 100, y: 100 };
    const wrapRightToTop = computeCurvedEdge(lower, upper, 50, 22, 60, 24, "curve", "right", "top");
    expect(wrapRightToTop).not.toBeNull();
    // Exits lower right edge (100 + 50 + 3 = 153, 220) and lands on upper top edge (100, 100 - 24 - 8 = 68)
    expect(wrapRightToTop!.path.startsWith("M 153.0 220.0 ")).toBe(true);
    expect(wrapRightToTop!.path.endsWith(" 100.0 68.0")).toBe(true);
    // Wraps outside upper card's right border (160) so it never stabs across the card body
    expect(wrapRightToTop!.mid.x).toBeGreaterThan(160);

    const wrapTopToTopOrtho = computeCurvedEdge(lower, upper, 50, 22, 60, 24, "ortho", "top", "top");
    expect(wrapTopToTopOrtho).not.toBeNull();
    expect(wrapTopToTopOrtho!.path.startsWith("M 100.0 195.0 ")).toBe(true);
    expect(wrapTopToTopOrtho!.path.endsWith(" 100.0 68.0")).toBe(true);
    expect(wrapTopToTopOrtho!.path).toContain(" Q ");
    // Midpoint sits outside the upper card corridor rather than inside [40..160]
    expect(wrapTopToTopOrtho!.mid.x > 160 || wrapTopToTopOrtho!.mid.x < 40).toBe(true);
  });

  it("separates bidirectional cycle edges symmetrically and honors manual mid-handle bend", () => {
    const mk = (id: string, x: number, y: number) => ({
      id,
      html: `<p>${id}</p>`,
      title: id,
      x,
      y,
      weight: 0 as const,
      flow: "none" as const,
      done: false,
      children: { nodes: [], edges: [] },
    });
    const layer = {
      nodes: [mk("a", 0, 100), mk("b", 260, 100)],
      edges: [
        { id: "e-ab", from: "a", to: "b" },
        { id: "e-ba", from: "b", to: "a" },
        // Distinct-port edge should stay unaffected by the central corridor spread
        { id: "e-ab-top", from: "a", to: "b", fromSide: "top" as const, toSide: "top" as const },
      ],
    };
    const spreads = computeParallelSpreadMap(layer);
    const s1 = spreads.get("e-ab");
    const s2 = spreads.get("e-ba");
    expect(s1).toBeDefined();
    expect(s2).toBeDefined();
    expect(s1!.y).toBeCloseTo(-s2!.y, 5);
    expect(Math.abs(s1!.y)).toBeGreaterThan(10);
    expect(spreads.has("e-ab-top")).toBe(false);

    // Manual bend in curve mode passes through exact handlePt = baseMid + bend
    const bentCurve = computeCurvedEdge(
      { x: 0, y: 100 },
      { x: 260, y: 100 },
      50,
      20,
      50,
      20,
      "curve",
      undefined,
      undefined,
      { x: 0, y: -48 }
    );
    expect(bentCurve).not.toBeNull();
    expect(bentCurve!.path).toContain(" Q ");
    expect(bentCurve!.mid.y).toBeCloseTo(52, 1);

    // Manual bend in ortho mode shifts the mid-segment smoothly
    const bentOrtho = computeCurvedEdge(
      { x: 0, y: 100 },
      { x: 260, y: 100 },
      50,
      20,
      50,
      20,
      "ortho",
      "right",
      "left",
      { x: 0, y: -60 }
    );
    expect(bentOrtho).not.toBeNull();
    expect(bentOrtho!.path).toContain(" Q ");
    expect(bentOrtho!.mid.y).toBeCloseTo(40, 1);
  });

  it("centers off-screen cards and stage frames cleanly into viewport on fit", () => {
    const board = createStarterBoard("fit-test");
    board.root.nodes.forEach((n) => {
      n.x += 1200;
      n.y -= 800;
    });
    const vp = computeFitViewport(board.root.nodes, 1280, 760);
    // Center of shifted cluster should map right inside visible viewport
    const avgX = board.root.nodes.reduce((s, n) => s + n.x, 0) / board.root.nodes.length;
    const avgY = board.root.nodes.reduce((s, n) => s + n.y, 0) / board.root.nodes.length;
    const projected = worldToScreen(avgX, avgY, vp, 1280, 760);
    expect(projected.x).toBeGreaterThan(200);
    expect(projected.x).toBeLessThan(1080);
    expect(projected.y).toBeGreaterThan(120);
    expect(projected.y).toBeLessThan(640);

    // Frames-only layer should also center cleanly inside viewport
    const frameVp = computeFitViewport([], 1280, 760, false, [
      { id: "f1", title: "阶段 1", x: 900, y: 500, w: 360, h: 220 },
    ]);
    const frameCenter = worldToScreen(1080, 610, frameVp, 1280, 760);
    expect(frameCenter.x).toBeCloseTo(640, 0);
    expect(frameCenter.y).toBeGreaterThan(200);
    expect(frameCenter.y).toBeLessThan(560);
  });
});

describe("branch balancing & auto-layout", () => {
  it("balances XMind-style child branches symmetrically around parent.y without moving detached cards", () => {
    const layer = {
      nodes: [
        {
          id: "p",
          html: "<p>父节点</p>",
          title: "父节点",
          x: 0,
          y: 100,
          weight: 0 as const,
          flow: "none" as const,
          done: false,
          children: { nodes: [], edges: [] },
        },
      ],
      edges: [] as Array<{ id: string; from: string; to: string }>,
    };
    const parent = layer.nodes[0];
    const c1 = appendBalancedChild(layer, parent, "c1");
    expect(c1.y).toBe(100); // First child level with parent -> straight line!

    const c2 = appendBalancedChild(layer, parent, "c2", "c1");
    expect(c1.y).toBe(62);  // Rebalanced symmetrically up around y=100
    expect(c2.y).toBe(138);

    // Explicitly remove edge to c1 and move it far left -> subsequent sibling additions must NOT yank unlinked c1
    layer.edges = layer.edges.filter((e) => e.to !== "c1");
    c1.x = -260;
    c1.y = 40;
    const c3 = appendBalancedChild(layer, parent, "c3", "c2");
    expect(c1.x).toBe(-260);
    expect(c1.y).toBe(40);
    expect(c2.y).toBe(62);
    expect(c3.y).toBe(138);
  });

  it("prevents cousin branch overlaps and moves descendants together when expanding multi-level branches", () => {
    const layer = {
      nodes: [
        {
          id: "root",
          html: "<p>关键信息</p>",
          title: "关键信息",
          x: 0,
          y: 0,
          weight: 0 as const,
          flow: "none" as const,
          done: false,
          children: { nodes: [], edges: [] },
        },
      ],
      edges: [] as Array<{ id: string; from: string; to: string }>,
    };
    const root = layer.nodes[0];
    const wu = appendBalancedChild(layer, root, "wu");
    wu.html = "<p>吴学明</p>";
    wu.title = "吴学明";
    const yang = appendBalancedChild(layer, root, "yang", "wu");
    yang.html = "<p>杨帆</p>";
    yang.title = "杨帆";

    const highlight = appendBalancedChild(layer, wu, "highlight");
    highlight.html = "<p>解决高亮问题</p>";
    highlight.title = "解决高亮问题";
    const blocker = appendBalancedChild(layer, highlight, "blocker");
    blocker.html = "<p>阻塞点：确定高亮方案</p>";
    blocker.title = "阻塞点：确定高亮方案";

    const idt = appendBalancedChild(layer, yang, "idt");
    idt.html = "<p>IDT暂不上线</p>";
    idt.title = "IDT暂不上线";
    const solve = appendBalancedChild(layer, yang, "solve", "idt");
    solve.html = "<p>解决</p>";
    solve.title = "解决";

    // Descendant chain moved cleanly together with 吴学明
    expect(highlight.y).toBe(wu.y);
    expect(blocker.y).toBe(highlight.y);

    // Zero pairwise bounding-box overlap across all 6 cards (cousin branches pushed apart cleanly!)
    for (let i = 0; i < layer.nodes.length; i++) {
      for (let j = i + 1; j < layer.nodes.length; j++) {
        const a = layer.nodes[i];
        const b = layer.nodes[j];
        const sa = estimateCardBox(a);
        const sb = estimateCardBox(b);
        const overlapX = a.x < b.x + sb.w && a.x + sa.w > b.x;
        const overlapY = a.y < b.y + sb.h && a.y + sa.h > b.y;
        expect(overlapX && overlapY).toBe(false);
      }
    }
    expect(highlight.y + estimateCardBox(highlight).h / 2 + 24).toBeLessThan(
      idt.y - estimateCardBox(idt).h / 2
    );

    // Also verify reverse creation order (延顺 expands first, THEN 杨帆 adds a child) + wide/narrow left-aligned siblings
    const layer2 = {
      nodes: [
        {
          id: "r",
          html: "<p>人员编排分析</p>",
          title: "人员编排分析",
          x: 0,
          y: 0,
          weight: 0 as const,
          flow: "none" as const,
          done: false,
          children: { nodes: [], edges: [] },
        },
      ],
      edges: [] as Array<{ id: string; from: string; to: string }>,
    };
    const r = layer2.nodes[0];
    const n1 = appendBalancedChild(layer2, r, "n1");
    n1.html = "<p>吴学明</p>";
    const n2 = appendBalancedChild(layer2, r, "n2", "n1");
    n2.html = "<p>杨乐</p>";
    const n3 = appendBalancedChild(layer2, r, "n3", "n2");
    n3.html = "<p>杨帆</p>";
    const n4 = appendBalancedChild(layer2, r, "n4", "n3");
    n4.html = "<p>延顺</p>";
    const n5 = appendBalancedChild(layer2, r, "n5", "n4");
    n5.html = "<p>傅立</p>";

    const cWu = appendBalancedChild(layer2, n1, "cWu");
    cWu.html = "<p>暂时没时间</p>";
    const cYan1 = appendBalancedChild(layer2, n4, "cYan1");
    cYan1.html = "<p>很长的多字测试卡片标题确保宽卡左对齐不脱列</p>";
    const cYan2 = appendBalancedChild(layer2, n4, "cYan2", "cYan1");
    cYan2.html = "<p>可以</p>";
    const cYang = appendBalancedChild(layer2, n3, "cYang");
    cYang.html = "<p>IDT暂停了</p>";

    for (let i = 0; i < layer2.nodes.length; i++) {
      for (let j = i + 1; j < layer2.nodes.length; j++) {
        const a = layer2.nodes[i];
        const b = layer2.nodes[j];
        const sa = estimateCardBox(a);
        const sb = estimateCardBox(b);
        const overlapX = a.x < b.x + sb.w && a.x + sa.w > b.x;
        const overlapY = a.y < b.y + sb.h && a.y + sa.h > b.y;
        expect(overlapX && overlapY).toBe(false);
      }
    }
    expect(cYang.y + estimateCardBox(cYang).h / 2 + 24).toBeLessThan(
      cYan1.y - estimateCardBox(cYan1).h / 2
    );
  });

  it("autoLayoutLayer cleanly arranges overlapping trees, DAGs, cycles, tall cards, loose cards, and refits stage frames", async () => {
    const mk = (id: string, text: string, x: number, y: number) => ({
      id,
      html: `<p>${text}</p>`,
      title: text,
      x,
      y,
      weight: 0 as const,
      flow: "none" as const,
      done: false,
      children: { nodes: [], edges: [] },
    });

    const layer = {
      nodes: [
        mk("root", "关键信息", 0, 0),
        mk("wu", "吴学明", 200, -40),
        { ...mk("yang", "杨帆", 200, 40), frameId: "f1" },
        // Intentionally piled on top of each other like the real bug report
        { ...mk("hl", "解决高亮问题", 420, 10), frameId: "f1" },
        { ...mk("idt", "IDT暂不上线", 420, 20), frameId: "f1" },
        { ...mk("sol", "解决", 420, 30), frameId: "f1" },
        mk("blk", "阻塞点：确定高亮方案", 680, -180),
        // Converging DAG node & cycle & loose cards
        mk("merge", "汇总评审", 500, 15),
        mk("cycA", "循环A", 10, 300),
        mk("cycB", "循环B", 20, 305),
        mk("loose1", "零散想法1", 15, 310),
        mk("loose2", "零散想法2", 18, 312),
      ],
      edges: [
        { id: "e1", from: "root", to: "wu" },
        { id: "e2", from: "root", to: "yang" },
        { id: "e3", from: "wu", to: "hl", bend: { x: 40, y: -90 } },
        { id: "e4", from: "hl", to: "blk" },
        { id: "e5", from: "yang", to: "idt" },
        { id: "e6", from: "yang", to: "sol" },
        { id: "e7", from: "hl", to: "merge" },
        { id: "e8", from: "idt", to: "merge" },
        { id: "e9", from: "cycA", to: "cycB" },
        { id: "e10", from: "cycB", to: "cycA" },
      ],
      frames: [
        { id: "f1", title: "杨帆分支", x: 140, y: -10, w: 480, h: 140 },
      ],
    };

    const measured = new Map([
      ["hl", { w: 180, h: 112 }], // Tall multi-line card
      ["blk", { w: 220, h: 48 }],
    ]);

    const changed = await autoLayoutLayer(layer, measured);
    expect(changed).toBe(true);

    const byId = new Map(layer.nodes.map((n) => [n.id, n]));
    const sizeOf = (id: string) => measured.get(id) ?? estimateCardBox(byId.get(id)!);

    // Zero pairwise bounding-box overlaps across ALL 12 cards!
    for (let i = 0; i < layer.nodes.length; i++) {
      for (let j = i + 1; j < layer.nodes.length; j++) {
        const a = layer.nodes[i];
        const b = layer.nodes[j];
        const sa = sizeOf(a.id);
        const sb = sizeOf(b.id);
        const overlapX = a.x < b.x + sb.w && a.x + sa.w > b.x;
        const overlapY = a.y < b.y + sb.h && a.y + sa.h > b.y;
        expect(overlapX && overlapY).toBe(false);
      }
    }

    // Preserves left-to-right flow and original vertical reading order
    expect(byId.get("root")!.x).toBeLessThan(byId.get("wu")!.x);
    expect(byId.get("wu")!.x).toBeLessThan(byId.get("hl")!.x);
    expect(byId.get("hl")!.x).toBeLessThan(byId.get("blk")!.x);
    expect(byId.get("wu")!.y).toBeLessThan(byId.get("yang")!.y);
    expect(byId.get("idt")!.y).toBeLessThan(byId.get("sol")!.y);

    // Same-depth column left edges align crisply (Top-Left coordinates)
    const hlLeft = byId.get("hl")!.x;
    const idtLeft = byId.get("idt")!.x;
    const solLeft = byId.get("sol")!.x;
    expect(Math.abs(hlLeft - idtLeft)).toBeLessThanOrEqual(1);
    expect(Math.abs(idtLeft - solLeft)).toBeLessThanOrEqual(1);

    // Stale manual edge bend cleared
    expect(layer.edges.find((e) => e.id === "e3")?.bend).toBeUndefined();

    // Stage frame refits around its original members (yang, hl, idt, sol were inside f1)
    const f1 = layer.frames[0];
    for (const memberId of ["yang", "hl", "idt", "sol"]) {
      const n = byId.get(memberId)!;
      expect(n.x).toBeGreaterThanOrEqual(f1.x);
      expect(n.x).toBeLessThanOrEqual(f1.x + f1.w);
      expect(n.y).toBeGreaterThanOrEqual(f1.y);
      expect(n.y).toBeLessThanOrEqual(f1.y + f1.h);
    }
  });

  it("fixes root flips, column jumps, port locks, 2D side-by-side zoning, and StageFrame cohesion", async () => {
    const mk = (id: string, text: string, x: number, y: number) => ({
      id,
      html: `<p>${text}</p>`,
      title: text,
      x,
      y,
      weight: 0 as const,
      flow: "none" as const,
      done: false,
      children: { nodes: [], edges: [] },
    });

    // 1. Two roots converging on M must NOT flip upside down (A stays above B)
    const convLayer = {
      nodes: [mk("A", "上游A", 0, 0), mk("B", "上游B", 0, 180), mk("M", "汇合M", 220, 90)],
      edges: [
        { id: "e1", from: "A", to: "M", fromSide: "bottom" as const, toSide: "top" as const },
        { id: "e2", from: "B", to: "M" },
      ],
    };
    await autoLayoutLayer(convLayer);
    const byC = new Map(convLayer.nodes.map((n) => [n.id, n]));
    expect(byC.get("A")!.y).toBeLessThan(byC.get("B")!.y);
    // Consistent manual port locks preserved when relative flow orientation holds
    expect(convLayer.edges[0].fromSide).toBe("bottom");
    expect(convLayer.edges[0].toSide).toBe("top");

    // 2. Direct children of root R must stay in column 1 (never jump into grandchild column 2)
    const dagLayer = {
      nodes: [
        mk("R", "根", 0, 100),
        mk("P1", "分支一", 200, 0),
        mk("P2", "分支二", 200, 100),
        mk("P3", "分支三", 200, 200),
        mk("M", "汇聚", 400, 100),
        mk("C2", "终点", 600, 150),
      ],
      edges: [
        { id: "d1", from: "R", to: "P1" },
        { id: "d2", from: "R", to: "P2" },
        { id: "d3", from: "R", to: "P3" },
        { id: "d4", from: "P1", to: "M" },
        { id: "d5", from: "P2", to: "M" },
        { id: "d6", from: "M", to: "C2" },
        { id: "d7", from: "P3", to: "C2" },
      ],
    };
    await autoLayoutLayer(dagLayer);
    const byD = new Map(dagLayer.nodes.map((n) => [n.id, n]));
    const leftOf = (id: string) => byD.get(id)!.x;
    expect(Math.abs(leftOf("P1") - leftOf("P2"))).toBeLessThanOrEqual(1);
    expect(Math.abs(leftOf("P2") - leftOf("P3"))).toBeLessThanOrEqual(1);
    expect(leftOf("P3")).toBeLessThan(leftOf("M"));

    // 3. Side-by-side components + self-contained StageFrame (connected + loose card) preserve 2D zoning
    const zonedLayer = {
      nodes: [
        // Left tree
        mk("L0", "左侧分析", -400, 0),
        mk("L1", "左一", -220, -40),
        mk("L2", "左二", -220, 40),
        // Right StageFrame with connected pair + isolated card inside the same frame
        { ...mk("R0", "右侧事项", 260, -20), frameId: "f-right" },
        { ...mk("R1", "右子项", 440, -20), frameId: "f-right" },
        { ...mk("R_iso", "右框零散卡", 320, 70), frameId: "f-right" },
      ],
      edges: [
        { id: "el1", from: "L0", to: "L1" },
        { id: "el2", from: "L0", to: "L2" },
        { id: "er1", from: "R0", to: "R1" },
      ],
      frames: [{ id: "f-right", title: "右侧阶段", x: 180, y: -90, w: 380, h: 220 }],
    };
    await autoLayoutLayer(zonedLayer);
    const byZ = new Map(zonedLayer.nodes.map((n) => [n.id, n]));
    // Right group remains to the RIGHT of left group (not crushed underneath)
    expect(byZ.get("R0")!.x).toBeGreaterThan(byZ.get("L1")!.x);
    expect(byZ.get("R_iso")!.x).toBeGreaterThan(byZ.get("L1")!.x);
    // StageFrame stays compact around right members without swallowing left group
    const rf = zonedLayer.frames[0];
    expect(rf.x).toBeGreaterThan(byZ.get("L1")!.x);
    expect(byZ.get("R_iso")!.y).toBeLessThanOrEqual(rf.y + rf.h);
  });

  it("supports partial/local auto-layout on marquee-selected cards without moving unselected cards or edges", async () => {
    const mk = (id: string, text: string, x: number, y: number) => ({
      id,
      html: `<p>${text}</p>`,
      title: text,
      x,
      y,
      weight: 0 as const,
      flow: "none" as const,
      done: false,
      children: { nodes: [], edges: [] },
    });

    const layer = {
      nodes: [
        // Unselected group on the left (must stay 100% frozen)
        mk("keep1", "不要动A", -420, -100),
        mk("keep2", "不要动B", -220, -60),
        // Messy selected subtree on the right
        mk("selRoot", "局部根", 120, 40),
        mk("selA", "局部子A", 240, 45),
        mk("selB", "局部子B", 242, 52),
        mk("selA1", "局部孙A1", 250, 58),
      ],
      edges: [
        { id: "e-keep", from: "keep1", to: "keep2", bend: { x: 12, y: -25 }, fromSide: "right" as const },
        { id: "e-cross", from: "keep2", to: "selRoot", bend: { x: 8, y: 15 } },
        { id: "e-s1", from: "selRoot", to: "selA", bend: { x: 30, y: 30 }, fromSide: "bottom" as const },
        { id: "e-s2", from: "selRoot", to: "selB" },
        { id: "e-s3", from: "selA", to: "selA1" },
      ],
      frames: [{ id: "f-keep", title: "外部框", x: -500, y: -160, w: 360, h: 180 }],
    };

    const selected = new Set(["selRoot", "selA", "selB", "selA1"]);
    const changed = await autoLayoutLayer(layer, undefined, selected);
    expect(changed).toBe(true);

    const byId = new Map(layer.nodes.map((n) => [n.id, n]));
    // Unselected nodes, external edges, and untouched frames are 100% preserved
    expect(byId.get("keep1")!.x).toBe(-420);
    expect(byId.get("keep1")!.y).toBe(-100);
    expect(byId.get("keep2")!.x).toBe(-220);
    expect(byId.get("keep2")!.y).toBe(-60);
    expect(layer.edges.find((e) => e.id === "e-keep")?.bend).toEqual({ x: 12, y: -25 });
    expect(layer.edges.find((e) => e.id === "e-keep")?.fromSide).toBe("right");
    expect(layer.edges.find((e) => e.id === "e-cross")?.bend).toEqual({ x: 8, y: 15 });
    expect(layer.frames[0]).toEqual({ id: "f-keep", title: "外部框", x: -500, y: -160, w: 360, h: 180 });

    // Internal selected edge cleared stale bend and bottom lock invalidated by flattening dy: 5 -> 0
    const es1 = layer.edges.find((e) => e.id === "e-s1")!;
    expect(es1.bend).toBeUndefined();
    expect(es1.fromSide).toBeUndefined();

    // Selected subtree cleanly laid out with zero overlap and anchored near selRoot's original left edge
    expect(byId.get("selRoot")!.x).toBeGreaterThanOrEqual(115);
    expect(byId.get("selRoot")!.x).toBeLessThan(byId.get("selA")!.x);
    expect(byId.get("selA")!.x).toBeLessThan(byId.get("selA1")!.x);
    expect(byId.get("selA")!.y).toBeLessThan(byId.get("selB")!.y);
    // Pure tree rule: single child aligns level with its parent
    expect(byId.get("selA1")!.y).toBe(byId.get("selA")!.y);

    // Real-size alignNodesCleanly prevents tall/wide cards from overlapping
    const tallLayer = {
      nodes: [mk("t1", "高卡1", 0, 0), mk("t2", "高卡2", 4, 20)],
      edges: [],
    };
    const tallBoxes = new Map([
      ["t1", { w: 180, h: 140 }],
      ["t2", { w: 180, h: 120 }],
    ]);
    expect(alignNodesCleanly(tallLayer, ["t1", "t2"], tallBoxes)).toBe("vertical");
    expect(tallLayer.nodes[1].y - tallLayer.nodes[0].y).toBeGreaterThanOrEqual((140 + 120) / 2 + 28);
  });

  it("anchors rendered edges accurately on narrow cards even before DOM measurement and on tall trees at mobile zoom", () => {
    const mk = (id: string, text: string, x: number, y: number) => ({
      id,
      html: `<p>${text}</p>`,
      title: text,
      x,
      y,
      weight: 0 as const,
      flow: "none" as const,
      done: false,
      children: { nodes: [], edges: [] },
    });

    // Reproduce mobile zoom layout on narrow Chinese cards (Top-Left coordinates) with empty ResizeObserver cache
    const layer = {
      nodes: [
        mk("root", "人员编排分析", -85, -370),
        mk("wu", "吴学明", 130, -510),
        mk("yan", "延顺", 130, -265),
        mk("test", "测试", 287, -300),
        mk("ok", "可以", 287, -230),
      ],
      edges: [
        { id: "e1", from: "root", to: "wu" },
        { id: "e2", from: "yan", to: "test" },
        { id: "e3", from: "yan", to: "ok" },
      ],
    };
    const nodeMap = new Map(layer.nodes.map((n) => [n.id, n]));
    const vp = { x: 0, y: 200, scale: 0.65 };
    const stage = { w: 390, h: 844 };

    // Even with an EMPTY worldNodeHalfSizes map, edges must span the full card-to-card gap (never collapse to tiny stubs)
    const rendered = computeRenderedEdges({
      layer,
      nodeMap,
      viewport: vp,
      stageSize: stage,
      worldNodeHalfSizes: new Map(),
      dragPositions: null,
      frameMovePreview: null,
      bendPreview: null,
      parallelSpreadMap: new Map(),
      focusOnly: false,
      spotlightChain: null,
    });
    expect(rendered).toHaveLength(3);
    for (const item of rendered) {
      const m = item.geom.path.match(/^M ([\d.-]+) ([\d.-]+) .* ([\d.-]+) ([\d.-]+)$/);
      expect(m, `valid SVG path: ${item.geom.path}`).not.toBeNull();
      const sx = Number(m![1]);
      const tx = Number(m![3]);
      // Horizontal curve span at scale 0.65 should be generous (> 25px), never collapsed into a <10px floating twig
      expect(tx - sx).toBeGreaterThan(25);
    }

    // Tall 8-sibling tree keeps right->left horizontal fan-out even for steep outer branches
    const tallEdge = computeCurvedEdge({ x: 0, y: 0 }, { x: 180, y: -300 }, 50, 22, 44, 22);
    expect(tallEdge).not.toBeNull();
    expect(tallEdge!.path.startsWith("M 53.0 0.0 C ")).toBe(true);
    expect(tallEdge!.path.endsWith(" 128.0 -300.0")).toBe(true);
  });

  it("opens wide boards on narrow mobile screens at readable zoom anchored top-left instead of shrinking to ants", () => {
    const mk = (id: string, title: string, x: number, y: number): CardNode => ({
      id,
      html: `<p>${title}</p>`,
      title,
      x,
      y,
      weight: 0,
      flow: "none",
      done: false,
      children: { nodes: [], edges: [] },
    });
    const nodes = [
      mk("r1", "人员编排分析", -25, -346),
      mk("c1", "吴学明", 140, -560),
      mk("c2", "IDT暂停了", 296, -381),
      mk("c3", "我们", 536, -381),
      mk("r2", "工作事项分析", -25, 67),
      mk("w1", "OOM问题", 151, 260),
    ];

    const fitOverview = computeFitViewport(nodes, 390, 844, false, [], "fit");
    const readable = computeFitViewport(nodes, 390, 844, false, [], "readable");

    expect(fitOverview.scale).toBeGreaterThan(0.45);
    expect(readable.scale).toBeGreaterThanOrEqual(0.84);
    // Leftmost card ("人员编排分析") left edge sits cleanly at the left screen margin (16px pad, not clipped off-left)
    const leftScreenX = nodes[0].x * readable.scale + readable.x + 390 / 2;
    expect(leftScreenX).toBeGreaterThanOrEqual(12);
    expect(leftScreenX).toBeLessThan(60);
  });

  it("appendBalancedChild prevents Tree B's upward expansion from colliding with Tree A above it", () => {
    const mk = (id: string, title: string, x: number, y: number): CardNode => ({
      id,
      html: `<p>${title}</p>`,
      title,
      x,
      y,
      weight: 0,
      flow: "none",
      done: false,
      children: { nodes: [], edges: [] },
    });
    const layer: CanvasLayer = {
      nodes: [
        mk("treeA", "人员编排分析", -25, -240),
        mk("treeA-bot", "傅立", 133, -131),
        mk("treeB", "工作事项分析", -25, 40),
        mk("b1", "S1接口对齐", 155, -73),
        mk("b2", "资产发现", 147, 4),
        mk("b3", "高亮信息", 147, 80),
        mk("b4", "OOM问题", 151, 156),
      ],
      edges: [
        { id: "ea1", from: "treeA", to: "treeA-bot" },
        { id: "eb1", from: "treeB", to: "b1" },
        { id: "eb2", from: "treeB", to: "b2" },
        { id: "eb3", from: "treeB", to: "b3" },
        { id: "eb4", from: "treeB", to: "b4" },
      ],
    };

    const parentB = layer.nodes.find((n) => n.id === "treeB")!;
    appendBalancedChild(layer, parentB, "b5");

    const treeABot = layer.nodes.find((n) => n.id === "treeA-bot")!;
    const treeBTop = layer.nodes.find((n) => n.id === "b1")!;
    // Tree B's top child must stay cleanly below Tree A's bottom child (no vertical overlap!)
    expect(treeBTop.y - treeABot.y).toBeGreaterThanOrEqual(56);
  });

  it("computeMobileZoomToggleTarget switches symmetrically without magic-epsilon dead zones", () => {
    // Exact regression case: fitAll=0.77 vs readable=0.84 (diff=0.07 used to be trapped inside +0.08!)
    const fit77 = { x: -42, y: 12, scale: 0.77 };
    const read84 = { x: -110, y: -64, scale: 0.84 };
    expect(computeMobileZoomToggleTarget(read84, fit77, read84)).toEqual(fit77);
    expect(computeMobileZoomToggleTarget(fit77, fit77, read84)).toEqual(read84);

    // Even when scale differs by <0.02 (0.835 vs 0.84), distinct pan positions still toggle cleanly
    const fit835 = { x: -12, y: 0, scale: 0.835 };
    const read84Pan = { x: -60, y: -30, scale: 0.84 };
    expect(computeMobileZoomToggleTarget(read84Pan, fit835, read84Pan)).toEqual(fit835);
    expect(computeMobileZoomToggleTarget(fit835, fit835, read84Pan)).toEqual(read84Pan);

    // Arbitrary manual pan/zoom always returns cleanly to fitAll overview
    const panned = { x: 240, y: -180, scale: 1.25 };
    expect(computeMobileZoomToggleTarget(panned, fit77, read84)).toEqual(fit77);
  });

  it("AABB findNonOverlappingWorldPos & findNonOverlappingGroupOffset never collide with wide cards or 15+ stacked cards", () => {
    const mk = (id: string, title: string, x: number, y: number): CardNode => ({
      id,
      html: `<p>${title}</p>`,
      title,
      x,
      y,
      weight: 0,
      flow: "none",
      done: false,
      children: { nodes: [], edges: [] },
    });
    const existing: CardNode[] = [];
    for (let i = 0; i < 16; i++) {
      existing.push(mk(`w-${i}`, `这是一张超宽真实业务标题卡片测试碰撞-${i}`, 0, i * 64));
    }
    const incomingBox = estimateCardBox(mk("in", "新增宽标题卡片内容", 0, 0));
    const placed = findNonOverlappingWorldPos(existing, 0, 0, incomingBox);
    for (const ex of existing) {
      const eb = estimateCardBox(ex);
      const overlapX = Math.abs(placed.x - ex.x) < (incomingBox.w + eb.w) / 2;
      const overlapY = Math.abs(placed.y - ex.y) < (incomingBox.h + eb.h) / 2;
      expect(overlapX && overlapY).toBe(false);
    }

    const group = [mk("g1", "成组粘贴卡片一", 0, 0), mk("g2", "成组粘贴卡片二", 180, 72)];
    const off = findNonOverlappingGroupOffset(existing, group, 0, 0);
    for (const m of group) {
      const mb = estimateCardBox(m);
      for (const ex of existing) {
        const eb = estimateCardBox(ex);
        const overlapX = Math.abs(m.x + off.x - ex.x) < (mb.w + eb.w) / 2;
        const overlapY = Math.abs(m.y + off.y - ex.y) < (mb.h + eb.h) / 2;
        expect(overlapX && overlapY).toBe(false);
      }
    }
  });

  it("appendBalancedChild cascades collision clearance across 3 stacked trees while leaving side trees untouched", () => {
    const mk = (id: string, title: string, x: number, y: number): CardNode => ({
      id,
      html: `<p>${title}</p>`,
      title,
      x,
      y,
      weight: 0,
      flow: "none",
      done: false,
      children: { nodes: [], edges: [] },
    });
    const layer: CanvasLayer = {
      nodes: [
        // Tree 1 (top)
        mk("t1", "树一", 0, 0),
        mk("t1a", "一A", 180, -30),
        mk("t1b", "一B", 180, 30),
        // Tree 2 (middle, tightly below Tree 1)
        mk("t2", "树二", 0, 120),
        mk("t2a", "二A", 180, 120),
        // Tree 3 (bottom, tightly below Tree 2)
        mk("t3", "树三", 0, 200),
        mk("t3a", "三A", 180, 200),
        // Unrelated Tree 4 (far right side-by-side)
        mk("t4", "侧树", 720, 120),
      ],
      edges: [
        { id: "e1", from: "t1", to: "t1a" },
        { id: "e2", from: "t1", to: "t1b" },
        { id: "e3", from: "t2", to: "t2a" },
        { id: "e4", from: "t3", to: "t3a" },
      ],
    };

    const t1 = layer.nodes.find((n) => n.id === "t1")!;
    appendBalancedChild(layer, t1, "t1c");
    appendBalancedChild(layer, t1, "t1d");
    // Now also grow middle tree T2 so it clears T1 above AND cascades into T3 below
    const t2 = layer.nodes.find((n) => n.id === "t2")!;
    appendBalancedChild(layer, t2, "t2b");
    appendBalancedChild(layer, t2, "t2c");

    // Zero pairwise AABB overlap across ALL nodes in all 4 trees!
    for (let i = 0; i < layer.nodes.length; i++) {
      for (let j = i + 1; j < layer.nodes.length; j++) {
        const a = layer.nodes[i];
        const b = layer.nodes[j];
        const sa = estimateCardBox(a);
        const sb = estimateCardBox(b);
        const overlapX = a.x < b.x + sb.w && a.x + sa.w > b.x;
        const overlapY = a.y < b.y + sb.h && a.y + sa.h > b.y;
        expect(overlapX && overlapY, `overlap between ${a.id} and ${b.id}`).toBe(false);
      }
    }
    // Side-by-side unrelated tree T4 must remain completely untouched
    expect(layer.nodes.find((n) => n.id === "t4")!.y).toBe(120);
  });

  it("autoLayoutLayer handles >120-node cyclic DAG safely via ELK with zero overlap", async () => {
    const nodes: CardNode[] = [];
    const edges: Array<{ id: string; from: string; to: string }> = [];
    for (let i = 0; i < 135; i++) {
      nodes.push({
        id: `n-${i}`,
        html: `<p>节点${i}</p>`,
        title: `节点${i}`,
        x: (i % 5) * 20,
        y: Math.floor(i / 5) * 10,
        weight: 0,
        flow: "none",
        done: false,
        children: { nodes: [], edges: [] },
      });
      if (i > 0) {
        edges.push({ id: `e-${i}`, from: `n-${Math.floor((i - 1) / 3)}`, to: `n-${i}` });
      }
    }
    // Add diamond convergence + cycle back-edge so it routes through Dagre (>120 nodes)
    edges.push({ id: "e-conv", from: "n-1", to: "n-10" });
    edges.push({ id: "e-cyc", from: "n-10", to: "n-1" });

    const layer: CanvasLayer = { nodes, edges };
    expect(await autoLayoutLayer(layer)).toBe(true);
    for (let i = 0; i < layer.nodes.length; i++) {
      for (let j = i + 1; j < layer.nodes.length; j++) {
        const a = layer.nodes[i];
        const b = layer.nodes[j];
        const sa = estimateCardBox(a);
        const sb = estimateCardBox(b);
        const overlapX = a.x < b.x + sb.w && a.x + sa.w > b.x;
        const overlapY = a.y < b.y + sb.h && a.y + sa.h > b.y;
        expect(overlapX && overlapY).toBe(false);
      }
    }
  });

  it("supports bilateral left/right child growth, smart side inheritance, port spawn, and bilateral autoLayout", async () => {
    const mk = (id: string, title: string, x: number, y: number): CardNode => ({
      id,
      html: `<p>${title}</p>`,
      title,
      x,
      y,
      weight: 0,
      flow: "none",
      done: false,
      children: { nodes: [], edges: [] },
    });

    const layer: CanvasLayer = {
      nodes: [mk("root", "中心议题", 0, 100)],
      edges: [],
    };
    const root = layer.nodes[0];

    // 1. Add right and left children independently
    const r1 = appendBalancedChild(layer, root, "r1", undefined, undefined, "right");
    r1.html = "<p>右侧一</p>";
    r1.title = "右侧一";
    const r2 = appendBalancedChild(layer, root, "r2", "r1");
    r2.html = "<p>右侧二</p>";
    r2.title = "右侧二";

    const l1 = appendBalancedChild(layer, root, "l1", undefined, undefined, "left");
    l1.html = "<p>左侧分支一</p>";
    l1.title = "左侧分支一";
    expect(l1.x).toBeLessThan(root.x - 100);
    expect(l1.y).toBe(root.y); // First left child level with root

    // Right children remain untouched by left child creation
    const r1YBefore = r1.y;
    const r2YBefore = r2.y;

    // 2. Sibling via Enter on left child stays on LEFT and rebalances left column only
    const l2 = appendBalancedChild(layer, root, "l2", "l1");
    l2.html = "<p>很长的左侧兄弟卡片标题用于验证右缘对齐</p>";
    l2.title = "很长的左侧兄弟卡片标题用于验证右缘对齐";
    expect(l2.x).toBeLessThan(root.x - 100);
    expect(l1.y).toBeLessThan(root.y);
    expect(l2.y).toBeGreaterThan(root.y);
    expect(r1.y).toBe(r1YBefore);
    expect(r2.y).toBe(r2YBefore);

    // 3. Smart side inheritance: Tab on a left-side card continues growing further LEFT
    expect(inferNodeBranchSide(layer, l1)).toBe("left");
    expect(inferNodeBranchSide(layer, r1)).toBe("right");
    const l1a = appendBalancedChild(layer, l1, "l1a");
    l1a.html = "<p>左孙节点A</p>";
    l1a.title = "左孙节点A";
    const l1b = appendBalancedChild(layer, l1, "l1b", "l1a");
    l1b.html = "<p>左孙节点B</p>";
    l1b.title = "左孙节点B";
    expect(l1a.x).toBeLessThan(l1.x - 80);
    expect(l1b.x).toBeLessThan(l1.x - 80);

    // 4. Bilateral Alt+L auto-layout preserves BOTH left and right sides with zero overlap
    expect(await autoLayoutLayer(layer)).toBe(true);
    const byId = new Map(layer.nodes.map((n) => [n.id, n]));
    const rPos = byId.get("root")!;
    expect(byId.get("l1")!.x).toBeLessThan(rPos.x);
    expect(byId.get("l2")!.x).toBeLessThan(rPos.x);
    expect(byId.get("l1a")!.x).toBeLessThan(byId.get("l1")!.x);
    expect(byId.get("l1b")!.x).toBeLessThan(byId.get("l1")!.x);
    expect(byId.get("r1")!.x).toBeGreaterThan(rPos.x);
    expect(byId.get("r2")!.x).toBeGreaterThan(rPos.x);

    // Left column right-edges align crisply; right column left-edges align crisply (Top-Left coordinates)
    const l1Right = byId.get("l1")!.x + estimateCardBox(byId.get("l1")!).w;
    const l2Right = byId.get("l2")!.x + estimateCardBox(byId.get("l2")!).w;
    expect(Math.abs(l1Right - l2Right)).toBeLessThanOrEqual(1);
    const r1Left = byId.get("r1")!.x;
    const r2Left = byId.get("r2")!.x;
    expect(Math.abs(r1Left - r2Left)).toBeLessThanOrEqual(1);

    // Zero pairwise overlaps across the entire bilateral tree
    for (let i = 0; i < layer.nodes.length; i++) {
      for (let j = i + 1; j < layer.nodes.length; j++) {
        const a = layer.nodes[i];
        const b = layer.nodes[j];
        const sa = estimateCardBox(a);
        const sb = estimateCardBox(b);
        const overlapX = a.x < b.x + sb.w && a.x + sa.w > b.x;
        const overlapY = a.y < b.y + sb.h && a.y + sa.h > b.y;
        expect(overlapX && overlapY, `overlap ${a.id} vs ${b.id}`).toBe(false);
      }
    }

    // 5. Port click (top/bottom) & drag-to-blank clearance guard
    const portLayer: CanvasLayer = { nodes: [mk("p", "母卡", 0, 0)], edges: [] };
    const p = portLayer.nodes[0];
    const t1 = spawnChildAtPort(portLayer, p, "t1", "top");
    const t2 = spawnChildAtPort(portLayer, p, "t2", "top");
    expect(t1.y).toBeLessThan(p.y - 40);
    expect(t2.y).toBe(t1.y);
    expect(Math.abs(t2.x - t1.x)).toBeGreaterThanOrEqual(120);

    // Dragged barely 15px left of center -> nudged cleanly past parent left border
    const nearDrop = spawnChildAtPort(portLayer, p, "nd", "left", { x: -15, y: 0 });
    expect(nearDrop.x).toBeLessThan(p.x - estimateCardBox(p).w / 2 - 44);

    // Dragged far into blank space -> card centers on exact world drop point (top-left = drop - halfSize)
    const farDrop = spawnChildAtPort(portLayer, p, "fd", "left", { x: -420, y: -160 });
    expect(farDrop.x + DEFAULT_CARD_BOX.w / 2).toBe(-420);
    expect(farDrop.y + DEFAULT_CARD_BOX.h / 2).toBe(-160);

    // 6. Left-flowing general DAG preserves RL direction and vertical reading order under Alt+L
    const rlDag: CanvasLayer = {
      nodes: [mk("A", "上游A", 300, 0), mk("B", "上游B", 300, 180), mk("M", "左侧汇合M", 40, 90)],
      edges: [
        { id: "e1", from: "A", to: "M" },
        { id: "e2", from: "B", to: "M" },
      ],
    };
    expect(await autoLayoutLayer(rlDag)).toBe(true);
    const byRL = new Map(rlDag.nodes.map((n) => [n.id, n]));
    expect(byRL.get("M")!.x).toBeLessThan(byRL.get("A")!.x);
    expect(byRL.get("M")!.x).toBeLessThan(byRL.get("B")!.x);
    expect(byRL.get("A")!.y).toBeLessThan(byRL.get("B")!.y);
  });
});

describe("wheel gesture routing, zoom physics & GPU overlay invariants", () => {
  it("routes plain wheel and Shift+wheel strictly to pan and never hijacks into zoom", () => {
    // Physical mouse wheel vertical notch (Chrome deltaMode=0, deltaY=120) -> damped vertical pan
    const vMouse = classifyWheelInput({
      deltaX: 0,
      deltaY: 120,
      deltaMode: 0,
      ctrlKey: false,
      metaKey: false,
      shiftKey: false,
    });
    expect(vMouse.kind).toBe("pan");
    if (vMouse.kind === "pan") {
      expect(vMouse.dx).toBe(-0);
      expect(vMouse.dy).toBe(-120);
      expect(vMouse.discrete).toBe(true);
      expect(vMouse.tauMs).toBeGreaterThanOrEqual(40);
    }

    // Firefox line-mode vertical mouse wheel (deltaMode=1, deltaY=-3) -> pan, never zoom
    const ffMouse = classifyWheelInput({
      deltaX: 0,
      deltaY: -3,
      deltaMode: 1,
      ctrlKey: false,
      metaKey: false,
      shiftKey: false,
    });
    expect(ffMouse.kind).toBe("pan");
    if (ffMouse.kind === "pan") {
      expect(ffMouse.dy).toBe(96);
      expect(ffMouse.discrete).toBe(true);
    }

    // Shift + wheel when browser keeps delta in deltaY -> horizontal pan
    const shiftRaw = classifyWheelInput({
      deltaX: 0,
      deltaY: 120,
      deltaMode: 0,
      ctrlKey: false,
      metaKey: false,
      shiftKey: true,
    });
    expect(shiftRaw.kind).toBe("pan");
    if (shiftRaw.kind === "pan") {
      expect(shiftRaw.dx).toBe(-120);
      expect(shiftRaw.dy).toBe(0);
    }

    // Shift + wheel when browser already swapped deltaY into deltaX -> still horizontal pan
    const shiftSwapped = classifyWheelInput({
      deltaX: 120,
      deltaY: 0,
      deltaMode: 0,
      ctrlKey: false,
      metaKey: false,
      shiftKey: true,
    });
    expect(shiftSwapped.kind).toBe("pan");
    if (shiftSwapped.kind === "pan") {
      expect(shiftSwapped.dx).toBe(-120);
      expect(shiftSwapped.dy).toBe(-0);
    }

    // Continuous trackpad 2-finger pan -> 1:1 immediate (tauMs = 0)
    const trackpad = classifyWheelInput({
      deltaX: -6.5,
      deltaY: 11.2,
      deltaMode: 0,
      ctrlKey: false,
      metaKey: false,
      shiftKey: false,
    });
    expect(trackpad.kind).toBe("pan");
    if (trackpad.kind === "pan") {
      expect(trackpad.dx).toBeCloseTo(6.5, 4);
      expect(trackpad.dy).toBeCloseTo(-11.2, 4);
      expect(trackpad.tauMs).toBe(0);
    }

    // Fast vertical trackpad flick (deltaX=0, deltaY=64) -> still pan, NEVER accidental zoom
    const fastFlick = classifyWheelInput({
      deltaX: 0,
      deltaY: 64,
      deltaMode: 0,
      ctrlKey: false,
      metaKey: false,
      shiftKey: false,
    });
    expect(fastFlick.kind).toBe("pan");
  });

  it("routes desktop empty-stage left-drag & anywhere right/middle/Space-drag to pan, and Shift/Ctrl+left-drag to marquee", () => {
    const base = {
      button: 0,
      pointerType: "mouse",
      shiftKey: false,
      ctrlKey: false,
      metaKey: false,
      spaceDown: false,
      hasActiveOrb: false,
    };

    // Plain left-drag on empty canvas -> direct pan
    expect(classifyStagePointerDown(base)).toBe("pan");

    // Right-drag & middle-drag -> always pan (even when holding an orb stamp or Shift)
    expect(classifyStagePointerDown({ ...base, button: 2 })).toBe("pan");
    expect(classifyStagePointerDown({ ...base, button: 2, hasActiveOrb: true, shiftKey: true })).toBe("pan");
    expect(classifyStagePointerDown({ ...base, button: 1 })).toBe("pan");
    expect(classifyStagePointerDown({ ...base, button: 1, hasActiveOrb: true })).toBe("pan");

    // Space + left-drag -> pan even when holding an orb stamp or Shift
    expect(classifyStagePointerDown({ ...base, spaceDown: true })).toBe("pan");
    expect(classifyStagePointerDown({ ...base, spaceDown: true, hasActiveOrb: true, shiftKey: true })).toBe("pan");

    // Shift / Ctrl / Cmd + left-drag -> marquee box-select
    expect(classifyStagePointerDown({ ...base, shiftKey: true })).toBe("marquee");
    expect(classifyStagePointerDown({ ...base, ctrlKey: true })).toBe("marquee");
    expect(classifyStagePointerDown({ ...base, metaKey: true })).toBe("marquee");

    // Left-down while holding an orb stamp -> clear stamp
    expect(classifyStagePointerDown({ ...base, hasActiveOrb: true })).toBe("clear-stamp");
    expect(classifyStagePointerDown({ ...base, hasActiveOrb: true, shiftKey: true })).toBe("clear-stamp");

    // Touch single-finger -> always pan (tap / double-tap resolved on pointerup)
    expect(classifyStagePointerDown({ ...base, pointerType: "touch" })).toBe("pan");
    expect(classifyStagePointerDown({ ...base, pointerType: "touch", hasActiveOrb: true })).toBe("pan");

    // Side mouse buttons -> ignore
    expect(classifyStagePointerDown({ ...base, button: 3 })).toBe("ignore");
    expect(classifyStagePointerDown({ ...base, button: 4 })).toBe("ignore");
  });

  it("supports Shift/Ctrl/Cmd additive toggle selection without dragging remaining cards on deselect", () => {
    expect(isMultiSelectModifier({ shiftKey: false, ctrlKey: false, metaKey: false })).toBe(false);
    expect(isMultiSelectModifier({ shiftKey: true, ctrlKey: false, metaKey: false })).toBe(true);
    expect(isMultiSelectModifier({ shiftKey: false, ctrlKey: true, metaKey: false })).toBe(true);
    expect(isMultiSelectModifier({ shiftKey: false, ctrlKey: false, metaKey: true })).toBe(true);

    // Plain click on unselected card replaces selection
    const plain = resolveCardPointerSelection(new Set(["a", "b"]), "c", false);
    expect(Array.from(plain.nextSelected)).toEqual(["c"]);
    expect(plain.selectionChanged).toBe(true);
    expect(plain.startDrag).toBe(true);

    // Plain click on already-selected card keeps multi-selection so dragging moves the whole group
    const keepGroup = resolveCardPointerSelection(new Set(["a", "b"]), "b", false);
    expect(Array.from(keepGroup.nextSelected)).toEqual(["a", "b"]);
    expect(keepGroup.selectionChanged).toBe(false);
    expect(keepGroup.startDrag).toBe(true);

    // Additive toggle (Ctrl/Cmd/Shift) on unselected card adds it and permits drag
    const added = resolveCardPointerSelection(new Set(["a"]), "b", true);
    expect(Array.from(added.nextSelected)).toEqual(["a", "b"]);
    expect(added.selectionChanged).toBe(true);
    expect(added.startDrag).toBe(true);

    // Additive toggle on already-selected card removes it and blocks drag so remaining cards do not jump
    const removed = resolveCardPointerSelection(new Set(["a", "b"]), "b", true);
    expect(Array.from(removed.nextSelected)).toEqual(["a"]);
    expect(removed.selectionChanged).toBe(true);
    expect(removed.startDrag).toBe(false);
  });

  it("selects all layer cards on Ctrl/Cmd+A and respects focusOnly / spotlight visibility with empty-focus fallback", () => {
    const mk = (id: string, extra: Partial<{ weight: -1 | 0 | 1; flow: "none" | "active" | "fuzzy" | "waiting"; done: boolean }> = {}) => ({
      id,
      title: id,
      html: `<p>${id}</p>`,
      x: 0,
      y: 0,
      weight: extra.weight ?? 0,
      flow: extra.flow ?? "none",
      done: extra.done ?? false,
      children: { nodes: [], edges: [], viewport: { x: 0, y: 0, scale: 1 } },
    });

    const emptyLayer = { nodes: [], edges: [], viewport: { x: 0, y: 0, scale: 1 } };
    expect(selectAllLayerNodeIds(emptyLayer, false, null).size).toBe(0);

    const mixedLayer = {
      nodes: [
        mk("core", { weight: 1 }),
        mk("fuzzy", { flow: "fuzzy" }),
        mk("plain"),
        mk("doneCore", { weight: 1, done: true }),
      ],
      edges: [],
      viewport: { x: 0, y: 0, scale: 1 },
    };

    // Normal mode selects every card in the current layer
    expect(Array.from(selectAllLayerNodeIds(mixedLayer, false, null)).sort()).toEqual([
      "core",
      "doneCore",
      "fuzzy",
      "plain",
    ]);

    // Focus mode selects only highlighted focus cards
    expect(Array.from(selectAllLayerNodeIds(mixedLayer, true, null)).sort()).toEqual(["core", "fuzzy"]);

    // Spotlight mode selects only cards in the active causal chain
    const chain = { nodeIds: new Set(["plain", "core"]), edgeIds: new Set<string>() };
    expect(Array.from(selectAllLayerNodeIds(mixedLayer, false, chain)).sort()).toEqual(["core", "plain"]);

    // Focus mode with zero highlighted cards falls back to selecting all cards in layer
    const allPlainLayer = {
      nodes: [mk("p1"), mk("p2")],
      edges: [],
      viewport: { x: 0, y: 0, scale: 1 },
    };
    expect(Array.from(selectAllLayerNodeIds(allPlainLayer, true, null)).sort()).toEqual(["p1", "p2"]);
  });

  it("distinguishes Ctrl+mouse wheel notches from trackpad pinch without 2.6x explosions", () => {
    // Ctrl + mouse wheel notch (-120 & -100) -> controlled ~15-19% zoom with damped glide
    const notch120 = classifyWheelInput({
      deltaX: 0,
      deltaY: -120,
      deltaMode: 0,
      ctrlKey: true,
      metaKey: false,
      shiftKey: false,
    });
    expect(notch120.kind).toBe("zoom");
    if (notch120.kind === "zoom") {
      expect(notch120.discrete).toBe(true);
      expect(notch120.factor).toBeGreaterThanOrEqual(1.14);
      expect(notch120.factor).toBeLessThanOrEqual(1.22);
      expect(notch120.tauMs).toBeGreaterThanOrEqual(65);
    }

    const notchOut120 = classifyWheelInput({
      deltaX: 0,
      deltaY: 120,
      deltaMode: 0,
      ctrlKey: true,
      metaKey: false,
      shiftKey: false,
    });
    expect(notchOut120.kind).toBe("zoom");
    if (notch120.kind === "zoom" && notchOut120.kind === "zoom") {
      // Exact bidirectional symmetry in log-scale space
      expect(notch120.factor * notchOut120.factor).toBeCloseTo(1, 5);
    }

    // Firefox line-mode Ctrl + wheel (-3 lines -> -96px) -> controlled ~15% zoom
    const ffZoom = classifyWheelInput({
      deltaX: 0,
      deltaY: -3,
      deltaMode: 1,
      ctrlKey: true,
      metaKey: false,
      shiftKey: false,
    });
    expect(ffZoom.kind).toBe("zoom");
    if (ffZoom.kind === "zoom") {
      expect(ffZoom.discrete).toBe(true);
      expect(ffZoom.factor).toBeGreaterThanOrEqual(1.12);
      expect(ffZoom.factor).toBeLessThanOrEqual(1.2);
    }

    // Trackpad pinch (small micro-delta with ctrlKey=true) -> responsive low-tau zoom
    const pinch = classifyWheelInput({
      deltaX: 0,
      deltaY: -6,
      deltaMode: 0,
      ctrlKey: true,
      metaKey: false,
      shiftKey: false,
    });
    expect(pinch.kind).toBe("zoom");
    if (pinch.kind === "zoom") {
      expect(pinch.discrete).toBe(false);
      expect(pinch.factor).toBeGreaterThan(1.02);
      expect(pinch.factor).toBeLessThan(1.08);
      expect(pinch.tauMs).toBeLessThanOrEqual(24);
    }

    // Extreme continuous pinch spike stays bounded (never explodes)
    const pinchSpike = classifyWheelInput({
      deltaX: 0,
      deltaY: -38,
      deltaMode: 0,
      ctrlKey: true,
      metaKey: false,
      shiftKey: false,
    });
    expect(pinchSpike.kind).toBe("zoom");
    if (pinchSpike.kind === "zoom") {
      expect(pinchSpike.factor).toBeLessThanOrEqual(1.26);
    }
  });

  it("maps base screen overlay coordinates onto live viewport coordinates to float precision", () => {
    const base = { x: -185, y: 92, scale: 0.82 };
    const live = { x: 240, y: -135, scale: 1.73 };
    const stageW = 1440;
    const stageH = 900;
    const { tx, ty, k } = computeRelativeOverlayTransform(base, live, stageW, stageH);

    for (const pt of [
      { x: 0, y: 0 },
      { x: -420, y: 310 },
      { x: 680, y: -275 },
    ]) {
      const sBase = worldToScreen(pt.x, pt.y, base, stageW, stageH);
      const sLive = worldToScreen(pt.x, pt.y, live, stageW, stageH);
      expect(sBase.x * k + tx).toBeCloseTo(sLive.x, 6);
      expect(sBase.y * k + ty).toBeCloseTo(sLive.y, 6);
    }
  });

  it("keeps GPU dot-grid layer covering full stage and phase-aligned across all scales", () => {
    for (const scale of [MIN_SCALE, 0.72, 1, 1.5, MAX_SCALE]) {
      for (const offset of [-1375.4, -13, 0, 29.7, 2411.8]) {
        const vp = { x: offset, y: -offset * 0.6, scale };
        const { step, ox, oy } = computeGridLayerLayout(vp, 1440, 900);
        expect(ox).toBeGreaterThanOrEqual(0);
        expect(ox).toBeLessThan(step);
        expect(oy).toBeGreaterThanOrEqual(0);
        expect(oy).toBeLessThan(step);
        // Oversized layer starts at -GRID_LAYER_PAD_PX; after translate3d(ox, oy) it still covers [0..W, 0..H]
        expect(-GRID_LAYER_PAD_PX + ox).toBeLessThan(0);
        expect(-GRID_LAYER_PAD_PX + oy).toBeLessThan(0);
        // Phase alignment modulo step equals stageW/2 + vp.x
        const expectedMod = (((720 + vp.x) % step) + step) % step;
        const actualMod = (((-GRID_LAYER_PAD_PX + ox) % step) + step) % step;
        expect(Math.min(Math.abs(actualMod - expectedMod), step - Math.abs(actualMod - expectedMod))).toBeLessThan(1e-6);
      }
    }
  });

  it("keeps the visual stage center stationary on keyboard zoomAtViewportCenter", () => {
    const vp = { x: -460, y: 290, scale: 1.1 };
    const beforeCenter = screenToWorld(720, 450, vp, 1440, 900);
    const zoomed = zoomAtViewportCenter(vp, vp.scale * 1.18);
    const afterCenter = screenToWorld(720, 450, zoomed, 1440, 900);
    expect(afterCenter.x).toBeCloseTo(beforeCenter.x, 5);
    expect(afterCenter.y).toBeCloseTo(beforeCenter.y, 5);
  });

  it("snaps settled viewport offsets onto physical device pixels and formats crisp 2D resting transforms", () => {
    // Odd stage width (1365 -> halfW=682.5) at 1x DPR: fractional scroll lands on exact integer device pixel
    const odd1x = snapViewportToDevicePixels({ x: -119.37, y: 84.62, scale: 1.0008 }, 1365, 769, 1);
    expect((1365 / 2 + odd1x.x) % 1).toBeCloseTo(0, 6);
    expect((769 / 2 + odd1x.y) % 1).toBeCloseTo(0, 6);
    expect(odd1x.scale).toBe(1);
    expect(formatWorldTransform(odd1x, false)).toBe(`translate(${odd1x.x}px, ${odd1x.y}px)`);
    expect(formatWorldTransform(odd1x, true)).toContain("translate3d(");

    // 1.25x Windows scaling (default laptop DPR) & 2x Retina DPR
    for (const dpr of [1, 1.25, 1.5, 2]) {
      const snapped = snapViewportToDevicePixels({ x: 143.719, y: -211.483, scale: 1.62345 }, 1440, 900, dpr);
      const pxX = (1440 / 2 + snapped.x) * dpr;
      const pxY = (900 / 2 + snapped.y) * dpr;
      expect(Math.abs(pxX - Math.round(pxX))).toBeLessThan(1e-6);
      expect(Math.abs(pxY - Math.round(pxY))).toBeLessThan(1e-6);
      expect(snapped.scale).toBe(1.6235);
      expect(formatWorldTransform(snapped, false)).toBe(`translate(${snapped.x}px, ${snapped.y}px) scale(1.6235)`);
    }

    // Resting grid uses 2D translate (no overlap promotion); moving grid uses 3D GPU translate3d
    expect(formatGridTransform(12.34, 56.78, false)).toBe("translate(12.34px, 56.78px)");
    expect(formatGridTransform(12.34, 56.78, true)).toBe("translate3d(12.34px, 56.78px, 0)");
  });
});

describe("branchLayout gap invariants (Tab & Shift+Tab)", () => {
  const mkCard = (id: string, text: string, x: number, y: number) => ({
    id,
    html: `<p>${text}</p>`,
    title: text,
    x,
    y,
    weight: 0 as const,
    flow: "none" as const,
    done: false,
    children: { nodes: [], edges: [] },
  });

  it("uses uniform LAYOUT_COL_GAP + DEFAULT_CARD_BOX half-width for both narrow and wide parents symmetrically", () => {
    for (const side of ["right", "left"] as const) {
      const narrow = mkCard("narrow", "A", 0, 0);
      const wide = mkCard("wide", "这是一个足够宽的父卡片用来验证左右侧阈值一致性", 0, 300);
      const layer = { nodes: [narrow, wide], edges: [] as Array<{ id: string; from: string; to: string }> };

      const cNarrow = appendBalancedChild(layer, narrow, "cn", undefined, undefined, side);
      const cWide = appendBalancedChild(layer, wide, "cw", undefined, undefined, side);

      const narrowGap =
        side === "right"
          ? cNarrow.x - (narrow.x + estimateCardBox(narrow).w)
          : narrow.x - (cNarrow.x + estimateCardBox(cNarrow).w);
      const wideGap =
        side === "right"
          ? cWide.x - (wide.x + estimateCardBox(wide).w)
          : wide.x - (cWide.x + estimateCardBox(cWide).w);

      expect(narrowGap).toBe(LAYOUT_COL_GAP);
      expect(wideGap).toBe(LAYOUT_COL_GAP);
    }
  });

  it("keeps 0px near-edge alignment across 2-char, 3-char, and 30-char siblings on both right & left sides", async () => {
    for (const side of ["right", "left"] as const) {
      const parent = mkCard("p", "ASM人员规划", 0, 100);
      const layer = { nodes: [parent], edges: [] as Array<{ id: string; from: string; to: string }> };

      const c1 = appendBalancedChild(layer, parent, "c1", undefined, undefined, side);
      c1.html = "<p>吴学明</p>";
      c1.title = "吴学明";

      const c2 = appendBalancedChild(layer, parent, "c2", "c1", undefined, side);
      c2.html = "<p>杨乐</p>";
      c2.title = "杨乐";

      const c3 = appendBalancedChild(layer, parent, "c3", "c2", undefined, side);
      c3.html = "<p>这是一段很长很长的子卡片文本会向中心两侧膨胀靠近母卡</p>";
      c3.title = "这是一段很长很长的子卡片文本会向中心两侧膨胀靠近母卡";

      // Simulate real browser ResizeObserver sizes (exact pixel widths like 72px / 58px / 280px)
      const liveDomSizes = new Map([
        ["p", { w: 116, h: 45 }],
        ["c1", { w: 72, h: 45 }],
        ["c2", { w: 58, h: 45 }],
        ["c3", { w: 280, h: 90 }],
      ]);
      await autoLayoutLayer(layer, liveDomSizes);
      const resolved = resolveLayerGeometry(layer, liveDomSizes);
      const rp = resolved.rects.get("p")!;
      const r1 = resolved.rects.get("c1")!;
      const r2 = resolved.rects.get("c2")!;
      const r3 = resolved.rects.get("c3")!;

      if (side === "right") {
        // Every sibling's left edge equals parent.right + LAYOUT_COL_GAP to 0px
        const expectedLeft = rp.right + LAYOUT_COL_GAP;
        expect(r1.left).toBe(expectedLeft);
        expect(r2.left).toBe(expectedLeft);
        expect(r3.left).toBe(expectedLeft);
      } else {
        // Every sibling's right edge equals parent.left - LAYOUT_COL_GAP to 0px
        const expectedRight = rp.left - LAYOUT_COL_GAP;
        expect(r1.right).toBe(expectedRight);
        expect(r2.right).toBe(expectedRight);
        expect(r3.right).toBe(expectedRight);
      }
      // Siblings strictly non-overlapping with exact vertical spacing
      expect(r2.top - r1.bottom).toBeGreaterThanOrEqual(27);
      expect(r3.top - r2.bottom).toBeGreaterThanOrEqual(27);
    }
  });

  it("migrates v1 pure-tree boards to v2 single-track edges, aligns on autoLayout, and splices cleanly on middle delete", async () => {
    const v1Board = {
      id: "board-repro",
      name: "本周作战桌",
      archived: false,
      createdAt: "2026-12-17T00:00:00Z",
      updatedAt: "2026-12-17T00:00:00Z",
      root: {
        nodes: [
          mkCard("root", "ASM人员规划", -19, -198),
          mkCard("wu", "吴学明", 195, -236),
          mkCard("yang", "杨乐", 219, -163),
        ],
        edges: [
          { id: "e1", from: "root", to: "wu" },
          { id: "e2", from: "root", to: "yang" },
        ],
      },
    };

    const v2 = migrateBoardToV2(v1Board);
    expect(v2.schemaVersion).toBe(2);
    expect(v2.root.edges).toHaveLength(2);

    // One-click autoLayout restores 0px left-edge alignment on pure tree
    expect(await autoLayoutLayer(v2.root)).toBe(true);
    const wu = v2.root.nodes.find((n) => n.id === "wu")!;
    const yang = v2.root.nodes.find((n) => n.id === "yang")!;
    expect(wu.x).toBe(yang.x);

    // Rewire yang -> wu, then delete yang -> wu cleanly splices back to root -> wu
    v2.root.edges = [
      { id: "e2", from: "root", to: "yang" },
      { id: "e3", from: "yang", to: "wu" },
    ];
    deleteNodesPreservingTrees(v2.root, new Set(["yang"]));
    expect(v2.root.edges.some((e) => e.from === "root" && e.to === "wu")).toBe(true);
  });

  it("spawns inward opposite-side branch on a non-root tree child cleanly clear of its ancestor and continues outward", () => {
    const layer: CanvasLayer = {
      nodes: [mkCard("root", "人员编排分析", 0, 100)],
      edges: [],
    };
    const root = layer.nodes[0];
    const p3 = appendBalancedChild(layer, root, "p3", undefined, undefined, "right");
    p3.html = "<p>杨帆</p>";
    p3.title = "杨帆";

    // Explicitly branch LEFT from a RIGHT-side child -> escapes as freeform branch root clear of root
    const ml = spawnChildAtPort(layer, p3, "ml", "left");
    ml.html = "<p>手机左子</p>";
    ml.title = "手机左子";
    const mlg = appendBalancedChild(layer, ml, "mlg");
    mlg.html = "<p>手机续左孙</p>";
    mlg.title = "手机续左孙";

    const resolved = resolveLayerGeometry(layer);
    const rRoot = resolved.rects.get("root")!;
    const rP3 = resolved.rects.get("p3")!;
    const rMl = resolved.rects.get("ml")!;
    const rMlg = resolved.rects.get("mlg")!;

    expect(rMl.right).toBeLessThan(rRoot.left);
    expect(rMl.cx).toBeLessThan(rP3.cx);
    expect(rMlg.right).toBeLessThan(rMl.left);
  });

  it("reconciles hybrid managed tree + drag-dropped freeform child edge under autoLayoutLayer with 0px resolveLayerGeometry discrepancy", async () => {
    const layer: CanvasLayer = {
      nodes: [mkCard("hot", "线上报警根因排查", 40, -140)],
      edges: [],
    };
    const hot = layer.nodes[0];
    const r1 = appendBalancedChild(layer, hot, "r1", undefined, undefined, "right");
    r1.html = "<p>右侧支线一</p>";
    r1.title = "右侧支线一";
    const l1 = appendBalancedChild(layer, hot, "l1", undefined, undefined, "left");
    l1.html = "<p>左侧支线一</p>";
    l1.title = "左侧支线一";
    const l1a = appendBalancedChild(layer, l1, "l1a");
    l1a.html = "<p>继续向左深挖</p>";
    l1a.title = "继续向左深挖";
    const l2 = appendBalancedChild(layer, hot, "l2", undefined, undefined, "left");
    l2.html = "<p>左侧支线二</p>";
    l2.title = "左侧支线二";
    // Freeform drag-to-blank child on left side (explicit EdgeItem, no parentId)
    const drop = spawnChildAtPort(layer, hot, "drop", "left", { x: -240, y: -240 });
    drop.html = "<p>拖空白落卡</p>";
    drop.title = "拖空白落卡";

    expect(await autoLayoutLayer(layer)).toBe(true);
    // drop is now reconciled into hot's left semantic tree -> 0px right-edge alignment & 0 overlap!
    const resolved = resolveLayerGeometry(layer);
    const rL1 = resolved.rects.get("l1")!;
    const rL2 = resolved.rects.get("l2")!;
    const rDrop = resolved.rects.get("drop")!;
    expect(rDrop.right).toBe(rL1.right);
    expect(rL2.right).toBe(rL1.right);

    const ids = layer.nodes.map((n) => n.id);
    for (let i = 0; i < ids.length; i++) {
      for (let j = i + 1; j < ids.length; j++) {
        const a = resolved.rects.get(ids[i])!;
        const b = resolved.rects.get(ids[j])!;
        const ox = a.left < b.right && a.right > b.left;
        const oy = a.top < b.bottom && a.bottom > b.top;
        expect(ox && oy, `overlap between ${ids[i]} and ${ids[j]}`).toBe(false);
      }
    }
  });

  it("centers measured card boxes at crisp 100% max scale, detects offscreen gaps, and toggles desktop zoom reset cleanly", () => {
    const nodes: CardNode[] = [
      mkCard("a", "短", 200, 100),
      mkCard("b", "长卡片", 620, 320),
    ];
    const measured = new Map([
      ["a", { w: 180, h: 90 }],
      ["b", { w: 260, h: 140 }],
    ]);
    const insets = { top: 74, bottom: 82, left: 56, right: 56 };
    const fitted = computeFitViewport(nodes, 1440, 900, false, [], "fit", {
      measuredSizes: measured,
      insets,
    });
    // Small board caps at crisp 100% (never 105%) and dead-centers visual bounding box in safe area
    expect(fitted.scale).toBe(1);
    const tl = worldToScreen(200, 100, fitted, 1440, 900);
    const br = worldToScreen(620 + 260, 320 + 140, fitted, 1440, 900);
    expect((tl.x + br.x) / 2).toBeCloseTo(1440 / 2, 0);
    expect((tl.y + br.y) / 2).toBeCloseTo((insets.top + (900 - insets.bottom)) / 2, 0);

    // Offscreen detection catches both full pan-away and empty gap between distant clusters
    expect(isLayerContentOffscreen(nodes, [], fitted, 1440, 900, measured)).toBe(false);
    expect(
      isLayerContentOffscreen(nodes, [], { x: -4000, y: 0, scale: 1 }, 1440, 900, measured)
    ).toBe(true);
    const distant: CardNode[] = [mkCard("l", "左", -2000, 0), mkCard("r", "右", 2000, 0)];
    expect(
      isLayerContentOffscreen(distant, [], { x: 0, y: 0, scale: 1 }, 1440, 900)
    ).toBe(true);

    // Deterministic desktop zoom-readout toggle on a large board (fit=0.68 vs center100=1.0)
    const bigNodes: CardNode[] = [mkCard("n1", "起点", 0, 0), mkCard("n2", "终点", 1900, 900)];
    const fitBig = computeFitViewport(bigNodes, 1440, 900, false, [], "fit", { insets });
    const c100 = computeCenterAtScaleViewport(bigNodes, 1440, 900, 1, false, [], { insets });
    expect(fitBig.scale).toBeLessThan(0.8);
    expect(c100.scale).toBe(1);
    expect(computeDesktopZoomResetTarget(fitBig, fitBig, c100)).toEqual(c100);
    expect(computeDesktopZoomResetTarget(c100, fitBig, c100)).toEqual(fitBig);
    expect(
      computeDesktopZoomResetTarget({ x: 300, y: -200, scale: 1.45 }, fitBig, c100)
    ).toEqual(c100);
  });

  it("keeps 1-to-1 flat chains symmetrically spaced so middle branch stays dead straight, while expanding true fan-out subtrees symmetrically", async () => {
    // 1. Flat 1-to-1 chain on first child (right-expanding & left-expanding): no fake +14px gap
    for (const dir of [1, -1] as const) {
      const layer: CanvasLayer = {
        nodes: [
          mkCard("root", "关键问题思考", 0, 0),
          mkCard("c1", "如何完成一件事情?", dir * 260, -80),
          mkCard("g1", "的问题是那", dir * 520, -80),
          mkCard("c2", "赚钱的方法到底有哪些?", dir * 260, 0),
          mkCard("c3", "我最近做了一张画布,米博然", dir * 260, 80),
        ],
        edges: [
          { id: "e1", from: "root", to: "c1" },
          { id: "e2", from: "root", to: "c2" },
          { id: "e3", from: "root", to: "c3" },
          { id: "e4", from: "c1", to: "g1" },
        ],
      };
      const uniform = new Map(layer.nodes.map((n) => [n.id, { w: 160, h: 48 }]));
      expect(await autoLayoutLayer(layer, uniform)).toBe(true);

      const resolved = resolveLayerGeometry(layer, uniform);
      const rRoot = resolved.rects.get("root")!;
      const rC1 = resolved.rects.get("c1")!;
      const rC2 = resolved.rects.get("c2")!;
      const rC3 = resolved.rects.get("c3")!;
      const rG1 = resolved.rects.get("g1")!;

      expect(rC2.top - rC1.bottom).toBe(LAYOUT_ROW_GAP);
      expect(rC3.top - rC2.bottom).toBe(LAYOUT_ROW_GAP);
      expect(rRoot.cy).toBe(rC2.cy);
      expect(rC1.cy).toBe(rG1.cy);

      const midEdge = computeCurvedEdge(
        { x: rRoot.cx, y: rRoot.cy },
        { x: rC2.cx, y: rC2.cy },
        rRoot.w / 2,
        rRoot.h / 2,
        rC2.w / 2,
        rC2.h / 2
      );
      expect(midEdge).not.toBeNull();
      expect(midEdge!.path).toContain(" L ");
      expect(midEdge!.path).not.toContain(" C ");
    }

    // 2. Real multi-branch fan-out (both direct and 2-level nested) still gets +LAYOUT_SUBTREE_EXTRA_GAP,
    //    and [leaf, expanded] vs [expanded, leaf] produce identical block heights with zero slot overflow.
    const buildSymmetryCase = (expandedFirst: boolean) => {
      const layer: CanvasLayer = {
        nodes: [
          mkCard("root", "根", 0, 0),
          mkCard("groupA", "分支A", 220, -100),
          mkCard("a_first", "子1", 440, -140),
          mkCard("a_second", "子2", 440, -60),
          mkCard("fan1", "展开1", 660, expandedFirst ? -170 : -90),
          mkCard("fan2", "展开2", 660, expandedFirst ? -110 : -30),
          mkCard("groupB", "分支B", 220, 120),
        ],
        edges: [
          { id: "r-a", from: "root", to: "groupA" },
          { id: "r-b", from: "root", to: "groupB" },
          { id: "a-1", from: "groupA", to: "a_first" },
          { id: "a-2", from: "groupA", to: "a_second" },
          { id: "f-1", from: expandedFirst ? "a_first" : "a_second", to: "fan1" },
          { id: "f-2", from: expandedFirst ? "a_first" : "a_second", to: "fan2" },
        ],
      };
      const uniform = new Map(layer.nodes.map((n) => [n.id, { w: 140, h: 48 }]));
      return { layer, uniform };
    };

    const caseFirst = buildSymmetryCase(true);
    const caseSecond = buildSymmetryCase(false);
    expect(await autoLayoutLayer(caseFirst.layer, caseFirst.uniform)).toBe(true);
    expect(await autoLayoutLayer(caseSecond.layer, caseSecond.uniform)).toBe(true);

    const resFirst = resolveLayerGeometry(caseFirst.layer, caseFirst.uniform);
    const resSecond = resolveLayerGeometry(caseSecond.layer, caseSecond.uniform);

    const spanOf = (rects: ReturnType<typeof resolveLayerGeometry>["rects"]) => {
      let minTop = Infinity;
      let maxBottom = -Infinity;
      for (const r of rects.values()) {
        minTop = Math.min(minTop, r.top);
        maxBottom = Math.max(maxBottom, r.bottom);
      }
      return maxBottom - minTop;
    };

    // Exact symmetry: [expanded, leaf] and [leaf, expanded] have identical total height
    expect(spanOf(resSecond.rects)).toBe(spanOf(resFirst.rects));

    // Expanded groupA subtree stays strictly separated from groupB by ROW_GAP + SUBTREE_EXTRA_GAP (zero slot overflow)
    const maxBottomA = Math.max(
      resSecond.rects.get("a_first")!.bottom,
      resSecond.rects.get("a_second")!.bottom,
      resSecond.rects.get("fan1")!.bottom,
      resSecond.rects.get("fan2")!.bottom
    );
    expect(resSecond.rects.get("groupB")!.top - maxBottomA).toBe(
      LAYOUT_ROW_GAP + LAYOUT_SUBTREE_EXTRA_GAP
    );
  });

  it("validates stored session viewports against stage size, bounds drift, and offscreen state", () => {
    const nodes: CardNode[] = [
      mkCard("a", "第一张", -120, -40),
      mkCard("b", "第二张", 140, 20),
    ];
    const bounds = computeLayerContentBounds(nodes, [])!;
    const validVp = computeFitViewport(nodes, 1440, 900);
    const saved = { ...validVp, stageW: 1440, stageH: 900, bounds };

    expect(isStoredViewportValidForLayer(saved, nodes, [], 1440, 900)).toBe(true);
    expect(isStoredViewportValidForLayer(saved, nodes, [], 1380, 880)).toBe(true);
    expect(isStoredViewportValidForLayer({ ...validVp }, nodes, [], 1440, 900)).toBe(false);
    expect(isStoredViewportValidForLayer(saved, nodes, [], 1280, 900)).toBe(false);
    expect(isStoredViewportValidForLayer(saved, nodes, [], 1440, 760)).toBe(false);

    const shiftedNodes = nodes.map((n) => ({ ...n, x: n.x + 80 }));
    expect(isStoredViewportValidForLayer(saved, shiftedNodes, [], 1440, 900)).toBe(false);

    const expandedNodes: CardNode[] = [...nodes, mkCard("c", "远端新增", 360, 20)];
    expect(isStoredViewportValidForLayer(saved, expandedNodes, [], 1440, 900)).toBe(false);

    expect(
      isStoredViewportValidForLayer({ ...saved, x: 5000, y: 5000 }, nodes, [], 1440, 900)
    ).toBe(false);
  });

  it("includes manually enlarged StageFrame bounds when computing fit viewport (P13)", () => {
    const member = mkCard("m1", "框内卡片", 0, 0);
    member.frameId = "f1";
    const bigFrame = { id: "f1", title: "手动放大阶段框", x: -600, y: -300, w: 1400, h: 800, tint: "sky" as const };
    const compactFrame = { id: "f1", title: "紧凑阶段框", x: -40, y: -50, w: 220, h: 140, tint: "sky" as const };

    const fitCompact = computeFitViewport([member], 1000, 700, false, [compactFrame], "fit");
    const fitBig = computeFitViewport([member], 1000, 700, false, [bigFrame], "fit");
    const boundsBig = computeLayerContentBounds([member], [bigFrame])!;

    expect(boundsBig.minX).toBe(-600);
    expect(boundsBig.maxX).toBe(800);
    expect(boundsBig.minY).toBe(-300);
    expect(boundsBig.maxY).toBe(500);
    expect(fitBig.scale).toBeLessThan(fitCompact.scale);
  });

  it("preserves bilateral left/right branches under dashed back-edges, solid cycles, diamonds, root back-edges, and cross-side links (P18)", async () => {
    const assertZeroOverlap = (layer: CanvasLayer, sizes?: ReadonlyMap<string, { w: number; h: number }>) => {
      const resolved = resolveLayerGeometry(layer, sizes);
      const ids = layer.nodes.map((n) => n.id);
      for (let i = 0; i < ids.length; i++) {
        for (let j = i + 1; j < ids.length; j++) {
          const a = resolved.rects.get(ids[i])!;
          const b = resolved.rects.get(ids[j])!;
          const ox = a.left < b.right && a.right > b.left;
          const oy = a.top < b.bottom && a.bottom > b.top;
          expect(ox && oy, `overlap between ${ids[i]} and ${ids[j]}`).toBe(false);
        }
      }
      return resolved.rects;
    };

    // 1. Exact user board topology: bilateral tree + dashed back-edge (前置校验 -.-> 核心方案)
    const dashedCycleLayer: CanvasLayer = {
      nodes: [
        mkCard("hub", "本周待办事项", 0, 0),
        mkCard("l1", "人性思考", -260, -80),
        mkCard("l1a", "工作意义", -520, -120),
        mkCard("l1b", "冷气时代", -520, -40),
        mkCard("l2", "工作的未来", -260, 100),
        mkCard("l2a", "准备面试", -520, 100),
        mkCard("r1", "工具效果提升", 260, -120),
        mkCard("r1a", "deskflow提升", 520, -120),
        mkCard("r2", "核心方案", 260, 80),
        mkCard("r2a", "洗衣服", 520, 40),
        mkCard("r2b", "前置数据校验", 520, 120),
      ],
      edges: [
        { id: "e1", from: "hub", to: "l1" },
        { id: "e2", from: "l1", to: "l1a" },
        { id: "e3", from: "l1", to: "l1b" },
        { id: "e4", from: "hub", to: "l2" },
        { id: "e5", from: "l2", to: "l2a" },
        { id: "e6", from: "hub", to: "r1" },
        { id: "e7", from: "r1", to: "r1a" },
        { id: "e8", from: "hub", to: "r2" },
        { id: "e9", from: "r2", to: "r2a" },
        { id: "e10", from: "r2", to: "r2b" },
        { id: "e-dash", from: "r2b", to: "r2", dashed: true },
      ],
    };

    // Sibling path: inferNodeBranchSide must not be confused by dashed back-edge from right leaf
    expect(inferNodeBranchSide(dashedCycleLayer, dashedCycleLayer.nodes.find((n) => n.id === "r2")!)).toBe("right");
    expect(inferNodeBranchSide(dashedCycleLayer, dashedCycleLayer.nodes.find((n) => n.id === "l1")!)).toBe("left");

    expect(await autoLayoutLayer(dashedCycleLayer)).toBe(true);
    const rects1 = assertZeroOverlap(dashedCycleLayer);
    const hub1 = rects1.get("hub")!;
    for (const lid of ["l1", "l1a", "l1b", "l2", "l2a"]) {
      expect(rects1.get(lid)!.right, `${lid} stays left of hub`).toBeLessThanOrEqual(hub1.left - LAYOUT_COL_GAP + 1);
    }
    for (const rid of ["r1", "r1a", "r2", "r2a", "r2b"]) {
      expect(rects1.get(rid)!.left, `${rid} stays right of hub`).toBeGreaterThanOrEqual(hub1.right + LAYOUT_COL_GAP - 1);
    }
    // Right edges of left direct children align to 0px; left edges of right direct children align to 0px
    expect(Math.abs(rects1.get("l1")!.right - rects1.get("l2")!.right)).toBeLessThanOrEqual(1);
    expect(Math.abs(rects1.get("r1")!.left - rects1.get("r2")!.left)).toBeLessThanOrEqual(1);
    // Hub stays vertically centered between top and bottom leaves (not stuck at top like ELK)
    expect(hub1.cy).toBeGreaterThan(rects1.get("r1a")!.cy);
    expect(hub1.cy).toBeLessThan(rects1.get("r2b")!.cy);

    // Sibling path: appendBalancedChild & deleteNodesPreservingTrees still keep bilateral balance with dashed back-edge
    const extraRight = appendBalancedChild(dashedCycleLayer, dashedCycleLayer.nodes.find((n) => n.id === "r2")!, "r2c");
    expect(extraRight.x).toBeGreaterThan(dashedCycleLayer.nodes.find((n) => n.id === "r2")!.x);
    expect(dashedCycleLayer.nodes.find((n) => n.id === "l1")!.x).toBeLessThan(
      dashedCycleLayer.nodes.find((n) => n.id === "hub")!.x
    );
    deleteNodesPreservingTrees(dashedCycleLayer, new Set(["r2c"]));
    expect(dashedCycleLayer.nodes.find((n) => n.id === "l1")!.x).toBeLessThan(
      dashedCycleLayer.nodes.find((n) => n.id === "hub")!.x
    );

    // 2. Solid diamond on LEFT + solid cycle on RIGHT (with leaf.y < parent.y!) + solid cross-side link
    const bilateralDag: CanvasLayer = {
      nodes: [
        mkCard("hub", "中心主题", 0, 100),
        mkCard("l1", "左一", -260, 20),
        mkCard("l2", "左二", -260, 180),
        mkCard("lm", "左汇合", -520, 100),
        mkCard("r1", "右一", 260, 140),
        // Intentionally dragged ABOVE r1 to stress GREEDY_MODEL_ORDER cycle breaking!
        mkCard("r1a", "右子循环", 520, 10),
        mkCard("r2", "右二", 260, 220),
      ],
      edges: [
        { id: "d1", from: "hub", to: "l1" },
        { id: "d2", from: "hub", to: "l2" },
        { id: "d3", from: "l1", to: "lm" },
        { id: "d4", from: "l2", to: "lm" },
        { id: "d5", from: "hub", to: "r1" },
        { id: "d6", from: "r1", to: "r1a" },
        { id: "d7", from: "r1a", to: "r1" }, // SOLID back-edge!
        { id: "d8", from: "hub", to: "r2" },
        { id: "d9", from: "lm", to: "r1a" }, // SOLID cross-side link!
      ],
    };
    expect(await autoLayoutLayer(bilateralDag)).toBe(true);
    const rects2 = assertZeroOverlap(bilateralDag);
    const hub2 = rects2.get("hub")!;
    expect(rects2.get("l1")!.right).toBeLessThanOrEqual(hub2.left - LAYOUT_COL_GAP + 1);
    expect(rects2.get("l2")!.right).toBeLessThanOrEqual(hub2.left - LAYOUT_COL_GAP + 1);
    expect(rects2.get("lm")!.right).toBeLessThan(rects2.get("l1")!.left);
    expect(rects2.get("r1")!.left).toBeGreaterThanOrEqual(hub2.right + LAYOUT_COL_GAP - 1);
    expect(rects2.get("r2")!.left).toBeGreaterThanOrEqual(hub2.right + LAYOUT_COL_GAP - 1);
    // r1a must stay downstream (col 2) of r1 despite r1a.y < r1.y before layout
    expect(rects2.get("r1a")!.left).toBeGreaterThan(rects2.get("r1")!.right);

    // 3. Solid back-edge directly back to hub (no zero-in-degree source) still detects hub cleanly
    const rootCycleLayer: CanvasLayer = {
      nodes: [
        mkCard("hub", "核心闭环", 0, 0),
        mkCard("l1", "左分支", -240, 0),
        mkCard("l1a", "左叶回流", -480, 0),
        mkCard("r1", "右分支", 240, -40),
        mkCard("r2", "右分支二", 240, 60),
      ],
      edges: [
        { id: "c1", from: "hub", to: "l1" },
        { id: "c2", from: "l1", to: "l1a" },
        { id: "c3", from: "l1a", to: "hub" },
        { id: "c4", from: "hub", to: "r1" },
        { id: "c5", from: "hub", to: "r2" },
      ],
    };
    expect(await autoLayoutLayer(rootCycleLayer)).toBe(true);
    const rects3 = assertZeroOverlap(rootCycleLayer);
    expect(rects3.get("l1")!.right).toBeLessThan(rects3.get("hub")!.left);
    expect(rects3.get("l1a")!.right).toBeLessThan(rects3.get("l1")!.left);
    expect(rects3.get("r1")!.left).toBeGreaterThan(rects3.get("hub")!.right);
    expect(rects3.get("r2")!.left).toBeGreaterThan(rects3.get("hub")!.right);

    // 4. Wide root + narrow left child (child.x > root.x - 20 yet childCx < rootCx - 20) stays LEFT symmetrically
    const wideRootLayer: CanvasLayer = {
      nodes: [
        mkCard("hub", "这是一个很宽的中心议题卡片用于测试左右对称中心点判定", 0, 0),
        mkCard("narrowL", "短左", -10, -80),
        mkCard("narrowR", "短右", 320, 80),
      ],
      edges: [
        { id: "w1", from: "hub", to: "narrowL" },
        { id: "w2", from: "hub", to: "narrowR" },
      ],
    };
    expect(await autoLayoutLayer(wideRootLayer)).toBe(true);
    const rects4 = assertZeroOverlap(wideRootLayer);
    expect(rects4.get("narrowL")!.right).toBeLessThan(rects4.get("hub")!.left);
    expect(rects4.get("narrowR")!.left).toBeGreaterThan(rects4.get("hub")!.right);

    // 5. Centered converging diamond (H -> A(-200) -> M(0) <- B(+200) <- H) stays standard unidirectional DAG
    const centeredDiamond: CanvasLayer = {
      nodes: [
        mkCard("h", "起点", 0, 0),
        mkCard("a", "支线A", -220, 100),
        mkCard("b", "支线B", 220, 100),
        mkCard("m", "终点汇合", 0, 220),
      ],
      edges: [
        { id: "m1", from: "h", to: "a" },
        { id: "m2", from: "h", to: "b" },
        { id: "m3", from: "a", to: "m" },
        { id: "m4", from: "b", to: "m" },
      ],
    };
    expect(await autoLayoutLayer(centeredDiamond)).toBe(true);
    const rects5 = assertZeroOverlap(centeredDiamond);
    expect(rects5.get("a")!.left).toBeGreaterThan(rects5.get("h")!.right);
    expect(rects5.get("b")!.left).toBeGreaterThan(rects5.get("h")!.right);
    expect(rects5.get("m")!.left).toBeGreaterThan(rects5.get("a")!.right);

    // 6. Real board rev-371 topology: auxiliary zero-in-degree card (`前置校验 -.-> 核心方案`) attached to one branch
    //    must NEVER break bilateral split regardless of which side holds the branch, and must center root vertically!
    const buildRev371Bilateral = (familyOnLeft: boolean): CanvasLayer => ({
      nodes: [
        mkCard("hub", "本周待办事项", 0, 190),
        mkCard("t1", "工具效果提升", familyOnLeft ? 260 : 260, -790),
        mkCard("t1a", "deskflow综合能力提升", 480, -830),
        mkCard("t1b", "AI调度系统深度思考", 480, -750),
        mkCard("t2", "工作思考", 260, -640),
        mkCard("t2a", "加班安排", 480, -640),
        mkCard("fam", "核心方案", familyOnLeft ? -260 : 260, -490),
        mkCard("fam1", "洗衣服", familyOnLeft ? -480 : 480, -530),
        mkCard("fam2", "扫地机器人", familyOnLeft ? -480 : 480, -450),
        mkCard("quilt", "前置数据校验", familyOnLeft ? -60 : 30, -498),
        mkCard("h1", "人性思考", familyOnLeft ? 260 : -260, -90),
        mkCard("h1a", "工作意义", familyOnLeft ? 480 : -480, -140),
        mkCard("h1b", "冷气时代", familyOnLeft ? 480 : -480, -40),
        mkCard("f1", "工作的未来", familyOnLeft ? 260 : -260, 200),
        mkCard("f1a", "准备面试", familyOnLeft ? 480 : -480, 200),
      ],
      edges: [
        { id: "r1", from: "hub", to: "t1" },
        { id: "r2", from: "t1", to: "t1a" },
        { id: "r3", from: "t1", to: "t1b" },
        { id: "r4", from: "hub", to: "t2" },
        { id: "r5", from: "t2", to: "t2a" },
        { id: "r6", from: "hub", to: "fam" },
        { id: "r7", from: "fam", to: "fam1" },
        { id: "r8", from: "fam", to: "fam2" },
        { id: "r9", from: "hub", to: "h1" },
        { id: "r10", from: "h1", to: "h1a" },
        { id: "r11", from: "h1", to: "h1b" },
        { id: "r12", from: "hub", to: "f1" },
        { id: "r13", from: "f1", to: "f1a" },
        // Auxiliary root with inDeg === 0 pointing into `fam` (2 zero-in-degree nodes in component!)
        { id: "r-aux", from: "quilt", to: "fam", dashed: true },
      ],
    });

    // 6a. Family branch + quilt on RIGHT, human/future branches on LEFT
    const rev371Right = buildRev371Bilateral(false);
    expect(await autoLayoutLayer(rev371Right)).toBe(true);
    const rects6a = assertZeroOverlap(rev371Right);
    const hub6a = rects6a.get("hub")!;
    for (const lid of ["h1", "h1a", "h1b", "f1", "f1a"]) {
      expect(rects6a.get(lid)!.right, `6a ${lid} stays left of hub`).toBeLessThanOrEqual(hub6a.left - LAYOUT_COL_GAP + 1);
    }
    for (const rid of ["t1", "t1a", "t1b", "t2", "t2a", "fam", "fam1", "fam2", "quilt"]) {
      expect(rects6a.get(rid)!.left, `6a ${rid} stays right of hub`).toBeGreaterThanOrEqual(hub6a.right + LAYOUT_COL_GAP - 1);
    }
    // Non-wedging invariant: `fam` stays directly in col +1 aligned with `t1`/`t2`, and `quilt` sits outward in col +2 beside `fam1`/`fam2`!
    expect(Math.abs(rects6a.get("fam")!.left - rects6a.get("t1")!.left)).toBeLessThanOrEqual(1);
    expect(rects6a.get("quilt")!.left).toBeGreaterThanOrEqual(rects6a.get("fam")!.right + LAYOUT_COL_GAP - 1);
    expect(Math.abs(rects6a.get("quilt")!.left - rects6a.get("fam1")!.left)).toBeLessThanOrEqual(1);

    // 6b. Symmetric: Family branch + quilt on LEFT, other branches on RIGHT (exact rev-383 screenshot repro!)
    const rev371Left = buildRev371Bilateral(true);
    expect(await autoLayoutLayer(rev371Left)).toBe(true);
    const rects6b = assertZeroOverlap(rev371Left);
    const hub6b = rects6b.get("hub")!;
    for (const lid of ["fam", "fam1", "fam2", "quilt"]) {
      expect(rects6b.get(lid)!.right, `6b ${lid} stays left of hub`).toBeLessThanOrEqual(hub6b.left - LAYOUT_COL_GAP + 1);
    }
    for (const rid of ["t1", "t1a", "t1b", "t2", "t2a", "h1", "h1a", "h1b", "f1", "f1a"]) {
      expect(rects6b.get(rid)!.left, `6b ${rid} stays right of hub`).toBeGreaterThanOrEqual(hub6b.right + LAYOUT_COL_GAP - 1);
    }
    // Non-wedging invariant: `fam` sits directly adjacent to hub (col -1), NEVER pushed to col -2 with `quilt` wedged in between!
    expect(Math.abs(hub6b.left - rects6b.get("fam")!.right - LAYOUT_COL_GAP)).toBeLessThanOrEqual(1);
    expect(rects6b.get("quilt")!.right).toBeLessThanOrEqual(rects6b.get("fam")!.left - LAYOUT_COL_GAP + 1);
    expect(Math.abs(rects6b.get("quilt")!.right - rects6b.get("fam1")!.right)).toBeLessThanOrEqual(1);

    // 6c. Unilateral rev-371: BALANCED alignment keeps hub near vertical middle (never slammed to extreme bottom),
    //     and steep cross-column edges keep horizontal right->left S-curves at both 1x and 0.5x zoom (no card stabbing!)
    const rev371Uni: CanvasLayer = {
      nodes: buildRev371Bilateral(false).nodes.map((n) =>
        n.id === "hub" ? { ...n, x: 30, y: 191 } : n.id === "quilt" ? { ...n, x: 30, y: -498 } : { ...n, x: n.x < 0 ? Math.abs(n.x) : n.x }
      ),
      edges: buildRev371Bilateral(false).edges,
    };
    expect(await autoLayoutLayer(rev371Uni)).toBe(true);
    const rects6c = assertZeroOverlap(rev371Uni);
    const hub6c = rects6c.get("hub")!;
    const minY6c = Math.min(...Array.from(rects6c.values()).map((r) => r.top));
    const maxY6c = Math.max(...Array.from(rects6c.values()).map((r) => r.bottom));
    expect(hub6c.cy).toBeGreaterThan(minY6c + (maxY6c - minY6c) * 0.2);
    expect(hub6c.cy).toBeLessThan(maxY6c - (maxY6c - minY6c) * 0.2);

    // Steep tall-tree edge across adjacent columns (dx=226, dy=-985) must stay right->left S-curve at 1x & 0.5x zoom
    for (const scale of [1, 0.5]) {
      const steep = computeCurvedEdge(
        { x: 88 * scale, y: 215 * scale },
        { x: 314 * scale, y: -770 * scale },
        58 * scale,
        24 * scale,
        58 * scale,
        24 * scale,
        "curve",
        undefined,
        undefined,
        null,
        null,
        scale
      );
      expect(steep).not.toBeNull();
      const startM = steep!.path.match(/^M\s+(-?[\d.]+)\s+(-?[\d.]+)/)!;
      const endM = steep!.path.match(/(-?[\d.]+)\s+(-?[\d.]+)$/)!;
      expect(Number(startM[2])).toBeCloseTo(215 * scale, 1); // exits RIGHT border (same Y as center), NOT top!
      expect(Number(endM[2])).toBeCloseTo(-770 * scale, 1);  // lands on LEFT border (same Y as center), NOT bottom!
    }
  });

  it("preserves valid manual port locks and unchanged bends across autoLayoutLayer while clearing stale ones", async () => {
    const mk = (id: string, title: string, x: number, y: number): CardNode => ({
      id,
      title,
      html: `<p>${title}</p>`,
      x,
      y,
      weight: "normal",
      flow: "none",
      done: false,
      children: { nodes: [], edges: [] },
    });

    // 1. Converging graph mirroring the right-bypass case: idempotent re-layout must keep toSide='right' and bend
    const bypassLayer: CanvasLayer = {
      nodes: [
        mk("root", "人力关键事项", 0, 260),
        mk("ys", "延顺", 180, 120),
        mk("yf", "杨帆", 180, 420),
        mk("req", "资产发现需求设计", 340, 420),
        mk("design", "资产发现设计", 560, 160),
      ],
      edges: [
        { id: "e-root-ys", from: "root", to: "ys" },
        { id: "e-root-yf", from: "root", to: "yf" },
        { id: "e-ys-design", from: "ys", to: "design" },
        { id: "e-yf-req", from: "yf", to: "req" },
        { id: "e-req-design", from: "req", to: "design", fromSide: "right", toSide: "right" },
      ],
    };
    expect(await autoLayoutLayer(bypassLayer)).toBe(true);
    // Re-apply user's manual right bypass and unchanged bend, then re-run autoLayout
    const bypassEdge = bypassLayer.edges.find((e) => e.id === "e-req-design")!;
    bypassEdge.fromSide = "right";
    bypassEdge.toSide = "right";
    bypassEdge.bend = { x: 40, y: 0 };
    expect(await autoLayoutLayer(bypassLayer)).toBe(true);
    expect(bypassEdge.fromSide).toBe("right");
    expect(bypassEdge.toSide).toBe("right");
    expect(bypassEdge.bend).toEqual({ x: 40, y: 0 });

    // Half-locked toSide='right' (fromSide omitted) also survives idempotent re-layout
    delete bypassEdge.fromSide;
    expect(await autoLayoutLayer(bypassLayer)).toBe(true);
    expect(bypassEdge.fromSide).toBeUndefined();
    expect(bypassEdge.toSide).toBe("right");

    // 2. Vertical stack (bottom->top) rotated horizontally by autoLayout must clear stale vertical port locks
    const rotLayer: CanvasLayer = {
      nodes: [mk("p", "父节点", 100, 0), mk("c", "子节点", 100, 160)],
      edges: [{ id: "e-pc", from: "p", to: "c", fromSide: "bottom", toSide: "top", bend: { x: 18, y: 0 } }],
    };
    expect(await autoLayoutLayer(rotLayer)).toBe(true);
    const pNode = rotLayer.nodes.find((n) => n.id === "p")!;
    const cNode = rotLayer.nodes.find((n) => n.id === "c")!;
    expect(pNode.x).toBeLessThan(cNode.x);
    expect(rotLayer.edges[0].fromSide).toBeUndefined();
    expect(rotLayer.edges[0].toSide).toBeUndefined();
    expect(rotLayer.edges[0].bend).toBeUndefined();

    // 3. Direct reconciliation invariants: swap, vertical flip, same-side orthogonal arch jitter, rigid bend shift
    const runReconcile = (
      before: [number, number],
      after: [number, number],
      edgePatch: Partial<CanvasLayer["edges"][number]>
    ) => {
      const a = mk("a", "节点A", 0, 0);
      const bBefore = mk("b", "节点B", before[0], before[1]);
      const bAfter = mk("b", "节点B", after[0], after[1]);
      const sa = estimateCardBox(a);
      const sb = estimateCardBox(bBefore);
      const sizeOf = (id: string) => (id === "a" ? sa : sb);
      const beforeCenters = new Map([
        ["a", { cx: a.x + sa.w / 2, cy: a.y + sa.h / 2, hw: sa.w / 2, hh: sa.h / 2 }],
        ["b", { cx: bBefore.x + sb.w / 2, cy: bBefore.y + sb.h / 2, hw: sb.w / 2, hh: sb.h / 2 }],
      ]);
      const afterNodes = new Map([
        ["a", a],
        ["b", bAfter],
      ]);
      const edge: CanvasLayer["edges"][number] = { id: "e", from: "a", to: "b", ...edgePatch };
      reconcileEdgeOverridesAfterLayout([edge], new Set(["a", "b"]), beforeCenters, afterNodes, sizeOf);
      return edge;
    };

    // Rigid shift keeps bend + right bypass; non-rigid horizontal shift clears bend but keeps right bypass
    const shifted = runReconcile([220, -260], [280, -200], { fromSide: "right", toSide: "right", bend: { x: 24, y: 0 } });
    expect(shifted.fromSide).toBe("right");
    expect(shifted.toSide).toBe("right");
    expect(shifted.bend).toBeUndefined();

    const rigid = (() => {
      const a = mk("a", "节点A", 40, 80);
      const b = mk("b", "节点B", 260, -180);
      const sa = estimateCardBox(a);
      const sb = estimateCardBox(b);
      const beforeCenters = new Map([
        ["a", { cx: sa.w / 2, cy: sa.h / 2, hw: sa.w / 2, hh: sa.h / 2 }],
        ["b", { cx: 220 + sb.w / 2, cy: -260 + sb.h / 2, hw: sb.w / 2, hh: sb.h / 2 }],
      ]);
      const edge: CanvasLayer["edges"][number] = {
        id: "e",
        from: "a",
        to: "b",
        fromSide: "right",
        toSide: "right",
        bend: { x: 24, y: -12 },
      };
      reconcileEdgeOverridesAfterLayout(
        [edge],
        new Set(["a", "b"]),
        beforeCenters,
        new Map([["a", a], ["b", b]]),
        (id) => (id === "a" ? sa : sb)
      );
      return edge;
    })();
    expect(rigid.bend).toEqual({ x: 24, y: -12 });
    expect(rigid.fromSide).toBe("right");
    expect(rigid.toSide).toBe("right");

    // Horizontal swap clears right->right bypass (no orphan toSide left behind)
    const swapped = runReconcile([220, -120], [-220, -120], { fromSide: "right", toSide: "right" });
    expect(swapped.fromSide).toBeUndefined();
    expect(swapped.toSide).toBeUndefined();

    // Vertical flip on horizontal pair clears bottom->top
    const flippedVert = runReconcile([220, 90], [220, -90], { fromSide: "bottom", toSide: "top" });
    expect(flippedVert.fromSide).toBeUndefined();
    expect(flippedVert.toSide).toBeUndefined();

    // Same-side orthogonal arches tolerate small jitter orthogonal to flow axis
    const topArch = runReconcile([220, -6], [220, 6], { fromSide: "top", toSide: "top" });
    expect(topArch.fromSide).toBe("top");
    expect(topArch.toSide).toBe("top");

    const rightArch = runReconcile([-6, 160], [6, 160], { fromSide: "right", toSide: "right" });
    expect(rightArch.fromSide).toBe("right");
    expect(rightArch.toSide).toBe("right");
  });
});
