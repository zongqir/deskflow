import { describe, expect, it } from "vitest";
import type { CanvasLayer, CardNode, StageFrame } from "../shared/types.js";
import { autoLayoutLayer } from "../src/domain/autoLayout.js";
import {
  appendBalancedChild,
  captureRootSnapshot,
  collectPlacementObstacles,
  computeStageFrameRect,
  diffRootShifts,
  estimateCardBox,
  expandStageFramesAndSeparate,
  findNonOverlappingGroupOffset,
  findNonOverlappingWorldPos,
  frameBodyId,
  LAYOUT_COMPONENT_GAP,
  LAYOUT_ROW_GAP,
  materializeImplicitFrameIds,
  resolveGrowthCollisions,
  resolveLayerGeometry,
  resolveSpatialBodyCollisions,
  revertExternalCollisionShifts,
  STAGE_FRAME_MIN_H,
  STAGE_FRAME_MIN_W,
  STAGE_FRAME_PAD_BOTTOM,
  STAGE_FRAME_PAD_TOP,
  STAGE_FRAME_PAD_X,
} from "../src/domain/index.js";

function mkCard(id: string, title: string, x = 0, y = 0, extra?: Partial<CardNode>): CardNode {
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

function assertFrameExternalClearance(layer: CanvasLayer, minGap = LAYOUT_ROW_GAP) {
  const resolved = resolveLayerGeometry(layer);
  const frames = layer.frames ?? [];
  for (const f of frames) {
    const fr = resolved.frameRects.get(f.id)!;
    for (const n of layer.nodes) {
      if (n.frameId === f.id) continue;
      const nr = resolved.rects.get(n.id)!;
      const ox = nr.left < fr.x + fr.w + minGap && nr.right + minGap > fr.x;
      const oy = nr.top < fr.y + fr.h + minGap && nr.bottom + minGap > fr.y;
      expect(
        ox && oy,
        `Non-member card "${n.id}" (${nr.left},${nr.top},${nr.right},${nr.bottom}) violates ${minGap}px clearance with frame "${f.id}" (${fr.x},${fr.y},${fr.x + fr.w},${fr.y + fr.h})`
      ).toBe(false);
    }
  }
  for (let i = 0; i < frames.length; i++) {
    const a = resolved.frameRects.get(frames[i].id)!;
    for (let j = i + 1; j < frames.length; j++) {
      const b = resolved.frameRects.get(frames[j].id)!;
      const ox = a.x < b.x + b.w + minGap && a.x + a.w + minGap > b.x;
      const oy = a.y < b.y + b.h + minGap && a.y + a.h + minGap > b.y;
      expect(ox && oy, `Frames "${frames[i].id}" and "${frames[j].id}" violate ${minGap}px clearance`).toBe(false);
    }
  }
}

describe("StageFrame first-class spatial clearance invariants", () => {
  it("keeps full vertical breathing room between an external branch and a same-tree StageFrame below on autoLayout and Tab growth", async () => {
    const layer: CanvasLayer = {
      nodes: [
        mkCard("hub", "核心规划", 400, 120),
        mkCard("tools", "工具效果提升", 160, 40),
        mkCard("c1", "doclens效果优化", -80, -30),
        mkCard("c2", "deskflow综合能力提升", -80, 40),
        mkCard("c3", "AI调度系统深度思考", -80, 110),
        mkCard("read", "我最近在看《冷气时代》觉得里面很多弯弯绕绕", -80, 200, { frameId: "f1" }),
        mkCard("right1", "右侧分支", 660, 120),
      ],
      edges: [
        { id: "e1", from: "hub", to: "tools" },
        { id: "e2", from: "tools", to: "c1", dashed: true },
        { id: "e3", from: "tools", to: "c2" },
        { id: "e4", from: "tools", to: "c3" },
        { id: "e5", from: "hub", to: "read" },
        { id: "e6", from: "hub", to: "right1" },
      ],
      frames: [{ id: "f1", title: "阶段 1", x: -120, y: 156, w: 320, h: 130, tint: "lavender" }],
    };

    expect(await autoLayoutLayer(layer)).toBe(true);
    assertFrameExternalClearance(layer, LAYOUT_ROW_GAP);

    // Left branches remain on the left of hub, right branch stays on the right
    const byId = new Map(layer.nodes.map((n) => [n.id, n]));
    expect(byId.get("tools")!.x).toBeLessThan(byId.get("hub")!.x);
    expect(byId.get("c3")!.x).toBeLessThan(byId.get("tools")!.x);
    expect(byId.get("right1")!.x).toBeGreaterThan(byId.get("hub")!.x);

    // Pressing Tab on "tools" spawns a 4th child above "阶段 1" using the SAME pure-tree shell invariant (0 clash)
    const snap = captureRootSnapshot(layer);
    const spawned = appendBalancedChild(layer, byId.get("tools")!, "c4");
    expect(spawned.x).toBeLessThan(byId.get("tools")!.x);
    assertFrameExternalClearance(layer, LAYOUT_ROW_GAP);

    // Esc cancel rollback restores exact pre-spawn positions (0px drift)
    const shifts = diffRootShifts(snap, layer, spawned.id);
    layer.nodes = layer.nodes.filter((n) => n.id !== spawned.id);
    layer.edges = layer.edges.filter((e) => e.to !== spawned.id);
    revertExternalCollisionShifts(layer, shifts);
    expect(layer.frames![0].y).toBe(snap.frames.get("f1")!.y);
    expect(byId.get("c3")!.y).toBe(snap.nodes.get("c3")!.y);
  });

  it("handles symmetric frame directions (frame above card, frame above frame, and tight internal siblings)", async () => {
    const layer: CanvasLayer = {
      nodes: [
        mkCard("root", "主干", 0, 120),
        mkCard("f1a", "阶段一·上", 220, 0, { frameId: "f1" }),
        mkCard("f1b", "阶段一·下", 220, 60, { frameId: "f1" }),
        mkCard("mid", "中间自由分支", 220, 130),
        mkCard("f2a", "阶段二·主", 220, 200, { frameId: "f2" }),
      ],
      edges: [
        { id: "e1", from: "root", to: "f1a" },
        { id: "e2", from: "root", to: "f1b" },
        { id: "e3", from: "root", to: "mid" },
        { id: "e4", from: "root", to: "f2a" },
      ],
      frames: [
        { id: "f1", title: "阶段 1", x: 180, y: -44, w: 200, h: 160 },
        { id: "f2", title: "阶段 2", x: 180, y: 156, w: 200, h: 120 },
      ],
    };

    expect(await autoLayoutLayer(layer)).toBe(true);
    assertFrameExternalClearance(layer, LAYOUT_ROW_GAP);

    // Siblings INSIDE the same frame stay at normal LAYOUT_ROW_GAP (not bloated by shell padding)
    const byId = new Map(layer.nodes.map((n) => [n.id, n]));
    const f1a = byId.get("f1a")!;
    const f1b = byId.get("f1b")!;
    const internalGap = f1b.y - (f1a.y + estimateCardBox(f1a).h);
    expect(internalGap).toBe(LAYOUT_ROW_GAP);
  });

  it("propagates nested partial-frame shells cleanly (unframed parent with framed children & vice versa)", async () => {
    const layer: CanvasLayer = {
      nodes: [
        mkCard("root", "根", 0, 100),
        mkCard("a", "上方支线", 220, 0),
        mkCard("a1", "上方子卡", 440, 0),
        mkCard("b", "未入框中继父卡", 220, 120),
        mkCard("b1", "入框子卡一", 440, 100, { frameId: "f1" }),
        mkCard("b2", "入框子卡二", 440, 160, { frameId: "f1" }),
        mkCard("c", "入框父卡", 220, 260, { frameId: "f2" }),
        mkCard("c1", "未入框子一", 440, 240),
        mkCard("c2", "未入框子二", 440, 300),
      ],
      edges: [
        { id: "e1", from: "root", to: "a" },
        { id: "e2", from: "a", to: "a1" },
        { id: "e3", from: "root", to: "b" },
        { id: "e4", from: "b", to: "b1" },
        { id: "e5", from: "b", to: "b2" },
        { id: "e6", from: "root", to: "c" },
        { id: "e7", from: "c", to: "c1" },
        { id: "e8", from: "c", to: "c2" },
      ],
      frames: [
        { id: "f1", title: "子框", x: 400, y: 60, w: 200, h: 160 },
        { id: "f2", title: "父框", x: 180, y: 210, w: 200, h: 120 },
      ],
    };

    expect(await autoLayoutLayer(layer)).toBe(true);
    assertFrameExternalClearance(layer, LAYOUT_ROW_GAP);
  });

  it("packs single-card self-contained StageFrames and stacked framed components with full shell clearance", async () => {
    const layer: CanvasLayer = {
      nodes: [
        mkCard("t1", "上方树根", 0, 0),
        mkCard("t2", "上方树叶", 220, 0),
        mkCard("solo", "单独成框卡片", 40, 110, { frameId: "f-solo" }),
      ],
      edges: [{ id: "e1", from: "t1", to: "t2" }],
      frames: [{ id: "f-solo", title: "阶段 1", x: 12, y: 66, w: 180, h: 110 }],
    };

    expect(await autoLayoutLayer(layer)).toBe(true);
    assertFrameExternalClearance(layer, LAYOUT_COMPONENT_GAP - 2);
  });

  it("glides a StageFrame rigidly when an unframed card above grows taller (even within the same connected tree)", () => {
    const layer: CanvasLayer = {
      nodes: [
        mkCard("hub", "中心", 360, 80),
        mkCard("top", "多行长正文撑高测试多行长正文撑高测试多行长正文撑高测试多行长正文撑高测试多行长正文撑高测试", 0, 20),
        mkCard("m1", "框内卡一", 0, 150, { frameId: "f1" }),
        mkCard("m2", "框内卡二", 0, 226, { frameId: "f1" }),
      ],
      edges: [
        { id: "e1", from: "hub", to: "top" },
        { id: "e2", from: "hub", to: "m1" },
      ],
      frames: [{ id: "f1", title: "阶段 1", x: -28, y: 106, w: 200, h: 192 }],
    };

    const beforeInternalGap = layer.nodes[3].y - layer.nodes[2].y;
    expect(resolveGrowthCollisions(layer, "top", estimateCardBox)).toBe(true);
    assertFrameExternalClearance(layer, LAYOUT_ROW_GAP);
    // Rigid StageFrame body preserves exact internal member spacing
    expect(layer.nodes[3].y - layer.nodes[2].y).toBe(beforeInternalGap);
  });

  it("separates non-contiguous cross-branch frames cleanly without leaving external cards trapped inside", async () => {
    const layer: CanvasLayer = {
      nodes: [
        mkCard("root", "根", 0, 100),
        mkCard("b1", "分支一", 220, 0, { frameId: "f1" }),
        mkCard("b2", "夹心未入框分支", 220, 80),
        mkCard("b3", "分支三", 220, 160, { frameId: "f1" }),
      ],
      edges: [
        { id: "e1", from: "root", to: "b1" },
        { id: "e2", from: "root", to: "b2" },
        { id: "e3", from: "root", to: "b3" },
      ],
      frames: [{ id: "f1", title: "跨支框", x: 180, y: -44, w: 200, h: 280 }],
    };

    expect(await autoLayoutLayer(layer)).toBe(true);
    assertFrameExternalClearance(layer, LAYOUT_ROW_GAP);
  });

  it("yields newly wrapped StageFrame downward cleanly (lockUpper) when 44px header would hit card above", () => {
    const upper = mkCard("u", "上方已排好外卡", 0, 0);
    const upperBottom = upper.y + estimateCardBox(upper).h;
    const s1 = mkCard("s1", "待框卡一", 0, upperBottom + LAYOUT_ROW_GAP);
    const s2 = mkCard("s2", "待框卡二", 0, s1.y + estimateCardBox(s1).h + LAYOUT_ROW_GAP);
    const lower = mkCard("low", "下方邻卡", 0, s2.y + estimateCardBox(s2).h + LAYOUT_ROW_GAP);

    s1.frameId = "f-new";
    s2.frameId = "f-new";
    const s1Box = estimateCardBox(s1);
    const s2Box = estimateCardBox(s2);
    const newFrame: StageFrame = {
      id: "f-new",
      title: "阶段 1",
      x: Math.round(Math.min(s1.x, s2.x) - STAGE_FRAME_PAD_X),
      y: Math.round(s1.y - STAGE_FRAME_PAD_TOP),
      w: Math.max(STAGE_FRAME_MIN_W, Math.round(Math.max(s1Box.w, s2Box.w) + STAGE_FRAME_PAD_X * 2)),
      h: Math.max(STAGE_FRAME_MIN_H, Math.round(s2.y + s2Box.h - s1.y + STAGE_FRAME_PAD_TOP + STAGE_FRAME_PAD_BOTTOM)),
    };
    const layer: CanvasLayer = {
      nodes: [upper, s1, s2, lower],
      edges: [],
      frames: [newFrame],
    };

    expect(resolveSpatialBodyCollisions(layer, new Set([frameBodyId("f-new")]), estimateCardBox, { lockUpper: true })).toBe(true);
    // Upper card remains anchored verbatim; new frame yields below upper + cascades lower card cleanly
    expect(upper.x).toBe(0);
    expect(upper.y).toBe(0);
    assertFrameExternalClearance(layer, LAYOUT_ROW_GAP);
    expect(lower.y).toBeGreaterThanOrEqual(newFrame.y + newFrame.h + LAYOUT_ROW_GAP);
  });

  it("never disturbs pre-existing unrelated manually overlapped StageFrames during local edits (frontier guardrail)", () => {
    const layer: CanvasLayer = {
      nodes: [
        mkCard("x", "远处编辑变高的卡片正文正文正文正文正文正文正文正文", 0, 0),
        mkCard("y", "远处下方邻卡", 0, 56),
        mkCard("m1", "手动叠放框一成员", 900, 100, { frameId: "f1" }),
        mkCard("m2", "手动叠放框二成员", 940, 110, { frameId: "f2" }),
      ],
      edges: [],
      frames: [
        { id: "f1", title: "底层框", x: 860, y: 50, w: 260, h: 160 },
        { id: "f2", title: "顶层框", x: 880, y: 50, w: 260, h: 160 },
      ],
    };

    resolveGrowthCollisions(layer, "x", estimateCardBox);
    // Unrelated manually stacked frames remain at exact original positions (0px drift)
    expect(layer.frames![0]).toMatchObject({ x: 860, y: 50, w: 260, h: 160 });
    expect(layer.frames![1]).toMatchObject({ x: 880, y: 50, w: 260, h: 160 });
  });

  it("pushes external bystanders cleanly when dragging a framed card auto-expands its StageFrame, without moving anything when manual margin absorbs it", () => {
    const layer: CanvasLayer = {
      nodes: [
        mkCard("inside", "框内卡", 100, 120, { frameId: "f1" }),
        mkCard("bystander", "框外紧邻卡", 100, -20),
      ],
      edges: [],
      frames: [{ id: "f1", title: "阶段一", x: 40, y: 56, w: 280, h: 160 }],
    };

    // Member stays inside existing bounds (120 - 56 = 64 >= 38 safe top) -> no expansion, bystander untouched
    expect(expandStageFramesAndSeparate(layer)).toBe(false);
    expect(layer.nodes[1].y).toBe(-20);

    // Drag framed member upward so StageFrame top expands above y=56 into bystander
    layer.nodes[0].y = 60;
    expect(expandStageFramesAndSeparate(layer)).toBe(true);
    const fr = computeStageFrameRect(layer.frames![0], layer.nodes, resolveLayerGeometry(layer).rects);
    const byRect = resolveLayerGeometry(layer).rects.get("bystander")!;
    const ox = byRect.left < fr.x + fr.w + LAYOUT_ROW_GAP && byRect.right + LAYOUT_ROW_GAP > fr.x;
    const oy = byRect.top < fr.y + fr.h + LAYOUT_ROW_GAP && byRect.bottom + LAYOUT_ROW_GAP > fr.y;
    expect(ox && oy).toBe(false);
  });

  it("avoids StageFrame shells in findNonOverlappingWorldPos & findNonOverlappingGroupOffset while allowing intra-frame placement", () => {
    const layer: CanvasLayer = {
      nodes: [mkCard("inside", "框内卡", 100, 100, { frameId: "f1" })],
      edges: [],
      frames: [{ id: "f1", title: "阶段 1", x: 72, y: 56, w: 200, h: 120 }],
    };

    // Unframed card aimed straight at the 44px StageFrame header must clear the entire frame shell
    const unframedObs = collectPlacementObstacles(layer);
    const placed = findNonOverlappingWorldPos(layer.nodes, 100, 60, { w: 120, h: 48 }, 24, 20, unframedObs);
    expect(placed.y).toBeGreaterThanOrEqual(56 + 120 + 20);

    // Group offset avoids StageFrame shell as well
    const incomingGroup = [mkCard("g1", "粘贴卡", 0, 0)];
    const off = findNonOverlappingGroupOffset(layer.nodes, incomingGroup, 100, 60, 24, 20, unframedObs);
    expect(off.y).toBeGreaterThanOrEqual(56 + 120 + 20);

    // Placement explicitly targeting `f1` ignores `f1`'s outer shell so it can sit inside `f1`
    const intraObs = collectPlacementObstacles(layer, { targetFrameId: "f1" });
    expect(intraObs).toHaveLength(0);
  });

  it("preserves implicit geometric StageFrame membership on legacy boards without explicit frameId and never squeezes bodies into locked ceilings", () => {
    // 1. Legacy board where cards sit inside f-1 geometrically without explicit `frameId`
    const legacy: CanvasLayer = {
      nodes: [
        mkCard("top", "上方撑大卡片上方撑大卡片上方撑大卡片上方撑大卡片上方撑大卡片", 0, -50),
        mkCard("m1", "隐式成员一", 0, 60),
        mkCard("m2", "隐式成员二", 0, 140),
      ],
      edges: [],
      frames: [{ id: "f-legacy", title: "旧盘底框", x: -30, y: 10, w: 220, h: 210 }],
    };
    const origDeltaM1 = legacy.nodes[1].y - legacy.frames![0].y;
    const origDeltaM2 = legacy.nodes[2].y - legacy.frames![0].y;
    materializeImplicitFrameIds(legacy);
    resolveGrowthCollisions(legacy, "top", estimateCardBox);
    // Implicit members must ride rigidly with f-legacy instead of detaching
    expect(legacy.nodes[1].y - legacy.frames![0].y).toBe(origDeltaM1);
    expect(legacy.nodes[2].y - legacy.frames![0].y).toBe(origDeltaM2);
    expect(legacy.frames![0].y).toBeGreaterThanOrEqual(
      legacy.nodes[0].y + estimateCardBox(legacy.nodes[0]).h + LAYOUT_ROW_GAP
    );

    // 2. Pushing an unframed body must NOT crush it upward into a locked upper body (escapes downward cleanly)
    const trapped: CanvasLayer = {
      nodes: [
        mkCard("ceil", "锁定上天花板", 0, 0),
        mkCard("mid", "中间未入框卡", 0, 82),
        mkCard("in", "框内成员", 20, 140, { frameId: "f-seed" }),
      ],
      edges: [],
      frames: [{ id: "f-seed", title: "播种框", x: -20, y: 76, w: 220, h: 140 }],
    };
    resolveSpatialBodyCollisions(
      trapped,
      new Set([frameBodyId("f-seed")]),
      estimateCardBox,
      { lockUpper: false, lockedBodyIds: new Set(["node:ceil"]) }
    );
    const ceilRect = resolveLayerGeometry(trapped).rects.get("ceil")!;
    const midRect = resolveLayerGeometry(trapped).rects.get("mid")!;
    const fr = trapped.frames![0];
    // Neither ceil-mid nor mid-frame may overlap
    const overlapCeilMid =
      midRect.left < ceilRect.right + 28 &&
      midRect.right + 28 > ceilRect.left &&
      midRect.top < ceilRect.bottom + LAYOUT_ROW_GAP &&
      midRect.bottom + LAYOUT_ROW_GAP > ceilRect.top;
    const overlapMidFrame =
      midRect.left < fr.x + fr.w + 28 &&
      midRect.right + 28 > fr.x &&
      midRect.top < fr.y + fr.h + LAYOUT_ROW_GAP &&
      midRect.bottom + LAYOUT_ROW_GAP > fr.y;
    expect(overlapCeilMid).toBe(false);
    expect(overlapMidFrame).toBe(false);

    // 3. Materializing implicit frameIds prevents creating a new frame from orphaning legacy frames
    const mixedLegacy: CanvasLayer = {
      nodes: [
        mkCard("old1", "旧框卡一", 20, 60),
        mkCard("old2", "旧框卡二", 20, 130),
        mkCard("free1", "待新建卡", 400, 60),
      ],
      edges: [],
      frames: [{ id: "f-old", title: "旧框", x: -10, y: 10, w: 220, h: 200 }],
    };
    materializeImplicitFrameIds(mixedLegacy);
    expect(mixedLegacy.nodes[0].frameId).toBe("f-old");
    expect(mixedLegacy.nodes[1].frameId).toBe("f-old");
    expect(mixedLegacy.nodes[2].frameId).toBeUndefined();
  });

  it("propagates nested depth-1 frame expansion to sibling stages, direct zone cards, and adjacent root zones", () => {
    const layer: CanvasLayer = {
      nodes: [
        mkCard("c1", "子框一长卡片内容", 60, 120, { frameId: "sub1" }),
        mkCard("c2", "子框二卡片", 60, 220, { frameId: "sub2" }),
        mkCard("d1", "外域直属卡", 60, 320, { frameId: "zoneA" }),
        mkCard("r1", "相邻外域卡", 60, 420, { frameId: "zoneB" }),
      ],
      edges: [],
      frames: [
        { id: "zoneA", title: "外域 A", x: 0, y: 0, w: 260, h: 390 },
        { id: "sub1", title: "子阶段 1", parentFrameId: "zoneA", x: 32, y: 68, w: 200, h: 120 },
        { id: "sub2", title: "子阶段 2", parentFrameId: "zoneA", x: 32, y: 170, w: 200, h: 110 },
        { id: "zoneB", title: "外域 B", x: 0, y: 370, w: 260, h: 130 },
      ],
    };

    // Grow c1 significantly downward so sub1 expands -> pushes sub2 -> pushes d1 -> expands zoneA -> pushes zoneB
    const c1 = layer.nodes.find((n) => n.id === "c1")!;
    c1.html = "<p>行一</p><p>行二</p><p>行三</p><p>行四</p><p>行五</p>";
    c1.h = 160;
    expect(resolveGrowthCollisions(layer, "c1", estimateCardBox)).toBe(true);

    const resolved = resolveLayerGeometry(layer);
    const sub1 = resolved.frameRects.get("sub1")!;
    const sub2 = resolved.frameRects.get("sub2")!;
    const d1 = resolved.rects.get("d1")!;
    const zoneA = resolved.frameRects.get("zoneA")!;
    const zoneB = resolved.frameRects.get("zoneB")!;

    expect(sub2.y).toBeGreaterThanOrEqual(sub1.y + sub1.h + LAYOUT_ROW_GAP);
    expect(d1.top).toBeGreaterThanOrEqual(sub2.y + sub2.h + LAYOUT_ROW_GAP);
    expect(zoneA.y + zoneA.h).toBeGreaterThanOrEqual(d1.bottom);
    expect(zoneB.y).toBeGreaterThanOrEqual(zoneA.y + zoneA.h + LAYOUT_ROW_GAP);
  });
});
