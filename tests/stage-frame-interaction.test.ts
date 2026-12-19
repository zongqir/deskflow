import { describe, expect, it } from "vitest";
import type { CanvasLayer, CardNode } from "../shared/types.js";
import {
  computeStageFrameRect,
  estimateCardBox,
  expandStageFramesToFit,
  findFrameContainingPoint,
  refitStageFrames,
  resolveGrowthCollisions,
  resolveLayerGeometry,
  STAGE_FRAME_PAD_TOP,
  STAGE_FRAME_SAFE_TOP,
  syncFrameMembershipForRect,
} from "../src/domain/index.js";

function mkCard(id: string, title: string, x: number, y: number, extra?: Partial<CardNode>): CardNode {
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

describe("StageFrame manual sizing, expansion, and membership invariants", () => {
  it("preserves user-expanded margins with zero snap-back while expanding only breached sides", () => {
    const layer: CanvasLayer = {
      nodes: [mkCard("a", "核心项", 100, 100, { frameId: "f1" })],
      edges: [],
      frames: [{ id: "f1", title: "阶段一", x: 20, y: 20, w: 500, h: 320 }],
    };

    // 1. User-resized whitespace must be preserved verbatim (0px snap-back)
    const r0 = resolveLayerGeometry(layer);
    expect(r0.frameRects.get("f1")).toEqual({ x: 20, y: 20, w: 500, h: 320 });

    // 2. expandStageFramesToFit must not shrink manual margins
    expandStageFramesToFit(layer);
    expect(layer.frames![0]).toMatchObject({ x: 20, y: 20, w: 500, h: 320 });

    // 3. Move member past the right boundary only -> right edge expands, left/top/bottom whitespace stays untouched
    layer.nodes[0].x = 460;
    const cardW = estimateCardBox(layer.nodes[0]).w;
    const r1 = resolveLayerGeometry(layer);
    const fr1 = r1.frameRects.get("f1")!;
    expect(fr1.x).toBe(20);
    expect(fr1.y).toBe(20);
    expect(fr1.y + fr1.h).toBe(340);
    expect(fr1.x + fr1.w).toBeGreaterThanOrEqual(460 + cardW + 28);

    // 4. Growth collision inside a manually sized frame preserves manual height & left margin
    layer.nodes[0].x = 100;
    layer.nodes[0].html = "<p>很长的卡片标题内容变长但仍在手动大框内部</p>";
    layer.nodes[0].title = "很长的卡片标题内容变长但仍在手动大框内部";
    resolveGrowthCollisions(layer, "a", estimateCardBox);
    expect(layer.frames![0]).toMatchObject({ x: 20, y: 20, w: 500, h: 320 });

    // 5. Explicit refitStageFrames tightly hugs members on demand
    refitStageFrames(layer);
    expect(layer.frames![0].x).toBe(72);
    expect(layer.frames![0].y).toBe(100 - STAGE_FRAME_PAD_TOP);
    expect(layer.frames![0].h).toBeLessThan(200);
  });

  it("allows tightening a frame close to members (down to safe clearance) without springing back", () => {
    const a = mkCard("a", "短卡", 100, 100, { frameId: "f1" });
    const box = estimateCardBox(a);
    const layer: CanvasLayer = {
      nodes: [a],
      edges: [],
      frames: [{ id: "f1", title: "紧距", x: 0, y: 0, w: 400, h: 300 }],
    };

    // Resize so margin is 12px on left/right/bottom (>= 8px safe) and STAGE_FRAME_SAFE_TOP + 2px on top
    const topClearance = STAGE_FRAME_SAFE_TOP + 2;
    const tightCustom = {
      x: 100 - 12,
      y: 100 - topClearance,
      w: Math.max(180, box.w + 24),
      h: Math.max(110, box.h + topClearance + 12),
    };
    syncFrameMembershipForRect(layer, "f1", tightCustom);
    expect(layer.frames![0]).toMatchObject(tightCustom);
    expect(resolveLayerGeometry(layer).frameRects.get("f1")).toEqual(tightCustom);
  });

  it("synchronizes frameId membership when resizing or Alt-moving a frame over/off cards", () => {
    const layer: CanvasLayer = {
      nodes: [
        mkCard("inside", "原成员", 100, 100, { frameId: "f1" }),
        mkCard("free", "外部自由卡", 340, 100),
        mkCard("other", "另一框成员", 560, 100, { frameId: "f2" }),
      ],
      edges: [],
      frames: [
        { id: "f1", title: "阶段一", x: 60, y: 50, w: 220, h: 140 },
        { id: "f2", title: "阶段二", x: 520, y: 50, w: 220, h: 140 },
      ],
    };

    // 1. Expand f1 rightward to enclose `free` and overlap `other` -> captures `free`, does NOT steal `other` from f2
    syncFrameMembershipForRect(layer, "f1", { x: 60, y: 50, w: 660, h: 140 });
    expect(layer.nodes.find((n) => n.id === "inside")!.frameId).toBe("f1");
    expect(layer.nodes.find((n) => n.id === "free")!.frameId).toBe("f1");
    expect(layer.nodes.find((n) => n.id === "other")!.frameId).toBe("f2");

    // 2. Shrink f1 right edge back past `free`'s center -> `free` detaches cleanly and frame stays shrunk
    syncFrameMembershipForRect(layer, "f1", { x: 60, y: 50, w: 220, h: 140 });
    expect(layer.nodes.find((n) => n.id === "inside")!.frameId).toBe("f1");
    expect(layer.nodes.find((n) => n.id === "free")!.frameId).toBeUndefined();
    expect(layer.frames![0]).toMatchObject({ x: 60, y: 50, w: 220, h: 140 });

    // 3. Alt-move f1 completely away from `inside` -> `inside` detaches, empty f1 keeps new coords
    syncFrameMembershipForRect(layer, "f1", { x: 60, y: 360, w: 220, h: 140 });
    expect(layer.nodes.find((n) => n.id === "inside")!.frameId).toBeUndefined();
    expect(layer.frames![0]).toMatchObject({ x: 60, y: 360, w: 220, h: 140 });
    expect(resolveLayerGeometry(layer).frameRects.get("f1")).toEqual({ x: 60, y: 360, w: 220, h: 140 });
  });

  it("transfers detached members to another enclosing frame and resolves topmost overlapping frame", () => {
    const layer: CanvasLayer = {
      nodes: [mkCard("shared", "重叠卡", 140, 110, { frameId: "f2" })],
      edges: [],
      frames: [
        { id: "f1", title: "底层框", x: 80, y: 60, w: 260, h: 160 },
        { id: "f2", title: "顶层框", x: 100, y: 60, w: 260, h: 160 },
      ],
    };

    const resolved = resolveLayerGeometry(layer);
    expect(findFrameContainingPoint({ x: 160, y: 120 }, layer, resolved.frameRects)).toBe("f2");

    // Move f2 away -> `shared` falls back into underlying f1 rather than becoming unframed
    syncFrameMembershipForRect(layer, "f2", { x: 500, y: 60, w: 260, h: 160 });
    expect(layer.nodes[0].frameId).toBe("f1");

    // Empty frame rect preserves stored dimensions when no members exist
    const emptyRect = computeStageFrameRect(layer.frames![1], layer.nodes, resolved.rects);
    expect(emptyRect).toEqual({ x: 500, y: 60, w: 260, h: 160 });
  });
});
