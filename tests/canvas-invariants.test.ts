import { describe, expect, it } from "vitest";
import type { CanvasLayer, CardNode, StageFrame } from "../shared/types.js";
import { computeProxyRenderedEdges } from "../src/canvas/macroEdgeGeometry.js";
import { computeBackdropContentBounds } from "../src/domain/backdropModel.js";
import { estimateCardBox, getNodeRect } from "../src/domain/cardBox.js";
import { findNonOverlappingGroupOffset } from "../src/domain/coordinates.js";
import { layoutCompoundStagesWithElk } from "../src/domain/elkCompoundLayout.js";
import { buildLayerExportScene } from "../src/domain/exportBounds.js";
import { placeQuickAddCardInLayer } from "../src/domain/frameFlowOps.js";
import { syncNestedFrameParentForRect } from "../src/domain/frameMembership.js";
import { resolveLayerGeometry } from "../src/domain/layerGeometry.js";
import { computeObstacleFreeOrthoWaypoints } from "../src/domain/orthoRouter.js";
import {
  collectPlacementObstacles,
  frameBodyId,
  resolveSpatialBodyCollisions,
} from "../src/domain/spatialSeparation.js";
import {
  resolveExternalTreeCollisions,
  resolveSubsetExternalCollisions,
} from "../src/domain/treeCollision.js";
import { computeLayerContentBounds } from "../src/domain/viewportFit.js";

function mkNode(id: string, title: string, x: number, y: number, extra?: Partial<CardNode>): CardNode {
  return {
    id,
    title,
    html: `<p>${title}</p>`,
    x,
    y,
    weight: 0,
    flow: "none",
    done: false,
    children: { nodes: [], edges: [] },
    ...extra,
  };
}

function mkFrame(id: string, title: string, x: number, y: number, w: number, h: number, extra?: Partial<StageFrame>): StageFrame {
  return { id, title, x, y, w, h, ...extra };
}

describe("Batch 2 canvas geometry & layout invariants", () => {
  it("detaches a nested child frame dragged outside its parent and walks up to depth-0 zone when dropped onto a sibling depth-1 frame", () => {
    const layer: CanvasLayer = {
      nodes: [
        mkNode("c1", "child card", 60, 100, { frameId: "child" }),
        mkNode("s1", "sibling card", 320, 100, { frameId: "sibling" }),
      ],
      edges: [],
      frames: [
        mkFrame("outer", "Outer", 20, 40, 520, 260),
        mkFrame("child", "Child", 40, 76, 180, 140, { parentFrameId: "outer" }),
        mkFrame("sibling", "Sibling", 280, 76, 200, 140, { parentFrameId: "outer" }),
      ],
    };

    // Move child well outside outer -> must detach cleanly (parent must NOT expand to trap it)
    const movedOut = layer.frames!.find((f) => f.id === "child")!;
    movedOut.x = 900;
    movedOut.y = 700;
    layer.nodes[0].x = 920;
    layer.nodes[0].y = 740;
    syncNestedFrameParentForRect(layer, "child", { x: 900, y: 700, w: 180, h: 140 });
    expect(movedOut.parentFrameId).toBeUndefined();

    // Drop child onto sibling (depth-1 inside outer) -> must walk up to outer (depth-0)
    movedOut.x = 300;
    movedOut.y = 90;
    layer.nodes[0].x = 320;
    layer.nodes[0].y = 120;
    const assigned = syncNestedFrameParentForRect(layer, "child", { x: 300, y: 90, w: 180, h: 140 });
    expect(assigned?.id).toBe("outer");
    expect(movedOut.parentFrameId).toBe("outer");
  });

  it("places a multi-card group past 24 staggered obstacles with zero AABB overlap using exact interval union", () => {
    const existing: CardNode[] = [];
    for (let i = 0; i < 24; i++) {
      existing.push(mkNode(`e${i}`, `E${i}`, (i % 3) * 160, i * 64));
    }
    const moving: CardNode[] = [];
    for (let i = 0; i < 6; i++) {
      moving.push(mkNode(`m${i}`, `M${i}`, (i % 3) * 160, i * 50));
    }
    const off = findNonOverlappingGroupOffset(existing, moving, 0, 0, 24, 20);
    for (const m of moving) {
      const mb = estimateCardBox(m);
      const ml = m.x + off.x;
      const mt = m.y + off.y;
      for (const ex of existing) {
        const eb = estimateCardBox(ex);
        const ox = ml < ex.x + eb.w + 24 && ml + mb.w + 24 > ex.x;
        const oy = mt < ex.y + eb.h + 20 && mt + mb.h + 20 > ex.y;
        expect(ox && oy).toBe(false);
      }
    }
  });

  it("routes bidirectional and fanout proxy macro edges without passing port offsets as bend control points", () => {
    const layer: CanvasLayer = {
      nodes: [
        mkNode("a1", "A1", 40, 80, { frameId: "fa" }),
        mkNode("a2", "A2", 40, 150, { frameId: "fa" }),
        mkNode("b1", "B1", 420, 80, { frameId: "fb" }),
        mkNode("c1", "C1", 420, 280, { frameId: "fc" }),
      ],
      edges: [
        { id: "e1", from: "a1", to: "b1" },
        { id: "e2", from: "b1", to: "a1" },
        { id: "e3", from: "a2", to: "c1" },
        { id: "e4", from: "b1", to: "c1" },
      ],
      frames: [
        mkFrame("fa", "FA", 16, 40, 220, 180, { collapsed: true }),
        mkFrame("fb", "FB", 396, 40, 220, 120, { collapsed: true }),
        mkFrame("fc", "FC", 396, 240, 220, 120, { collapsed: true }),
      ],
    };
    const resolved = resolveLayerGeometry(layer);
    const nodeMap = new Map(layer.nodes.map((n) => [n.id, n]));
    const { renderedMacroEdges } = computeProxyRenderedEdges({
      layer,
      zoomLod: "detail",
      nodeMap,
      resolvedRects: resolved.rects,
      resolvedFrameRects: resolved.frameRects,
      viewport: { x: 0, y: 0, scale: 1 },
      stageSize: { w: 1200, h: 800 },
    });
    expect(renderedMacroEdges.length).toBe(4);
    const ab = renderedMacroEdges.find((m) => m.id.includes("fa") && m.id.includes("fb") && m.geom.path.startsWith("M "));
    expect(ab).toBeTruthy();
    const bidirPaths = renderedMacroEdges.filter((m) => m.id.includes("fa") && m.id.includes("fb"));
    expect(bidirPaths.length).toBe(2);
    // Opposing edges must be cleanly separated instead of stacked
    expect(Math.abs(bidirPaths[0].geom.mid.y - bidirPaths[1].geom.mid.y)).toBeGreaterThan(8);
  });

  it("preserves pinned frames and nested child-frame attachment during treeCollision passes", () => {
    const layer: CanvasLayer = {
      nodes: [
        mkNode("m1", "Moved", 20, 60),
        mkNode("p1", "PinnedCard", 40, 80, { frameId: "f-child" }),
      ],
      edges: [],
      frames: [
        mkFrame("f-outer", "Outer", 0, 20, 260, 180, { pinned: true }),
        mkFrame("f-child", "Child", 20, 56, 180, 110, { parentFrameId: "f-outer", pinned: true }),
      ],
    };
    const origOuter = { ...layer.frames![0] };
    const origChild = { ...layer.frames![1] };
    resolveSubsetExternalCollisions(layer, new Set(["m1"]), estimateCardBox);
    expect(layer.frames![0]).toMatchObject({ x: origOuter.x, y: origOuter.y });
    expect(layer.frames![1]).toMatchObject({ x: origChild.x, y: origChild.y });

    resolveExternalTreeCollisions(layer, "m1", estimateCardBox);
    expect(layer.frames![0]).toMatchObject({ x: origOuter.x, y: origOuter.y });
    expect(layer.frames![1]).toMatchObject({ x: origChild.x, y: origChild.y });
  });

  it("preserves empty nested child frames in layoutCompoundStagesWithElk", async () => {
    const layer: CanvasLayer = {
      nodes: [mkNode("a1", "A1", 0, 0, { frameId: "outer" })],
      edges: [],
      frames: [
        mkFrame("outer", "Outer", 0, 0, 320, 240),
        mkFrame("empty-child", "EmptyChild", 40, 80, 180, 120, { parentFrameId: "outer" }),
      ],
    };
    const res = await layoutCompoundStagesWithElk(
      layer,
      layer.nodes,
      new Map([["outer", ["a1"]]]),
      [],
      () => ({ w: 160, h: 48 })
    );
    expect(res.frameRects.has("outer")).toBe(true);
    expect(res.frameRects.has("empty-child")).toBe(true);
  });

  it("excludes nodes and child frames hidden inside collapsed ancestor frames from bounds, backdrop, export, obstacles & quick-add", () => {
    const layer: CanvasLayer = {
      nodes: [
        mkNode("vis", "Visible", 0, 0),
        mkNode("hid", "HiddenFar", 9000, 9000, { frameId: "sub" }),
      ],
      edges: [{ id: "e-hid", from: "vis", to: "hid" }],
      frames: [
        mkFrame("root", "Root", 200, 0, 224, 66, { collapsed: true }),
        mkFrame("sub", "SubFar", 8900, 8900, 240, 200, { parentFrameId: "root" }),
      ],
    };

    const contentBounds = computeLayerContentBounds(layer.nodes, layer.frames);
    expect(contentBounds!.maxX).toBeLessThan(1000);
    expect(contentBounds!.maxY).toBeLessThan(1000);

    const backdropBounds = computeBackdropContentBounds(layer.nodes, layer.frames);
    expect(backdropBounds.maxX).toBeLessThan(1000);

    const scene = buildLayerExportScene({ layer, targetDpr: 1 });
    expect(scene).not.toBeNull();
    expect(scene!.nodes.map((x) => x.node.id)).toEqual(["vis"]);
    expect(scene!.frames.map((x) => x.frame.id)).toEqual(["root"]);
    expect(scene!.bounds.right).toBeLessThan(1000);
    expect(scene!.bounds.bottom).toBeLessThan(1000);
    expect(scene!.edges).toHaveLength(1);
    expect(scene!.edges[0].isMacro).toBe(true);
    expect(scene!.edges[0].edge.from).toBe("vis");
    expect(scene!.edges[0].edge.to).toBe("root");

    const obs = collectPlacementObstacles(layer);
    expect(obs).toHaveLength(1);
    expect(obs[0].x).toBe(200);

    const added = placeQuickAddCardInLayer(layer, { id: "qa", html: "<p>QA</p>", title: "QA" });
    expect(added.y).toBeLessThan(500);
  });

  it("avoids routing the final ortho segment through boxA and normalizes nested child frame seeds in resolveSpatialBodyCollisions", () => {
    const boxA = { left: 100, top: 100, right: 220, bottom: 160 };
    const boxB = { left: 100, top: 220, right: 220, bottom: 280 };
    const pts = computeObstacleFreeOrthoWaypoints(
      { x: 100, y: 130 },
      { x: 220, y: 250 },
      "left",
      "right",
      boxA,
      boxB
    );
    expect(pts.length).toBeGreaterThanOrEqual(4);
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1];
      const b = pts[i];
      if (i > 1 && Math.abs(a.y - b.y) < 0.01 && a.y > boxA.top && a.y < boxA.bottom) {
        const minX = Math.min(a.x, b.x);
        const maxX = Math.max(a.x, b.x);
        expect(minX < boxA.right && maxX > boxA.left).toBe(false);
      }
    }

    const layer: CanvasLayer = {
      nodes: [
        mkNode("in", "InChild", 40, 100, { frameId: "child" }),
        mkNode("ext", "OverlapExt", 140, 100),
      ],
      edges: [],
      frames: [
        mkFrame("outer", "Outer", 0, 20, 260, 200),
        mkFrame("child", "Child", 20, 60, 180, 120, { parentFrameId: "outer" }),
      ],
    };
    const moved = resolveSpatialBodyCollisions(
      layer,
      new Set([frameBodyId("child")]),
      estimateCardBox,
      { lockUpper: false }
    );
    expect(moved).toBe(true);
    const extRect = getNodeRect(layer.nodes[1], estimateCardBox(layer.nodes[1]));
    const outer = layer.frames![0];
    const overlaps =
      extRect.left < outer.x + outer.w &&
      extRect.right > outer.x &&
      extRect.top < outer.y + outer.h &&
      extRect.bottom > outer.y;
    expect(overlaps).toBe(false);
  });
});
