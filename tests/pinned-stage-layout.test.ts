import { describe, expect, it } from "vitest";
import type { Board, CanvasLayer, CardNode } from "../shared/types.js";
import { autoLayoutLayer } from "../src/domain/autoLayout.js";
import { threeWayMergeBoard } from "../src/domain/boardMerge.js";
import { resolveLayerGeometry } from "../src/domain/layerGeometry.js";

function mkNode(id: string, title: string, x: number, y: number, extra: Partial<CardNode> = {}): CardNode {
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

describe("StageFrame.pinned rigid layout & merge invariants", () => {
  it("freezes pinned StageFrame and its members 0px during full autoLayout while clearing unlocked cards around it", async () => {
    const layer: CanvasLayer = {
      nodes: [
        mkNode("p1", "钉住卡A", 40, 60, { frameId: "f-pin" }),
        mkNode("p2", "钉住卡B", 240, 90, { frameId: "f-pin" }),
        mkNode("u1", "未锁主卡", 80, 95),
        mkNode("u2", "未锁子卡", 320, 120),
      ],
      edges: [
        { id: "ep", from: "p1", to: "p2" },
        { id: "eu", from: "u1", to: "u2" },
      ],
      frames: [
        { id: "f-pin", title: "固定区域", x: 12, y: 16, w: 420, h: 180, tint: "sky", pinned: true },
      ],
    };

    const changed = await autoLayoutLayer(layer);
    expect(changed).toBe(true);

    // Pinned frame and its members stay at exact original coordinates
    expect(layer.frames![0]).toMatchObject({ x: 12, y: 16, w: 420, h: 180, pinned: true });
    expect(layer.nodes.find((n) => n.id === "p1")).toMatchObject({ x: 40, y: 60 });
    expect(layer.nodes.find((n) => n.id === "p2")).toMatchObject({ x: 240, y: 90 });

    // Unlocked nodes must not overlap the pinned frame shell
    const resolved = resolveLayerGeometry(layer);
    const fRect = resolved.frameRects.get("f-pin")!;
    for (const uid of ["u1", "u2"]) {
      const r = resolved.rects.get(uid)!;
      const overlaps =
        r.left < fRect.x + fRect.w &&
        r.right > fRect.x &&
        r.top < fRect.y + fRect.h &&
        r.bottom > fRect.y;
      expect(overlaps).toBe(false);
    }
  });

  it("returns false when every card on the layer belongs to pinned StageFrames", async () => {
    const layer: CanvasLayer = {
      nodes: [
        mkNode("p1", "卡1", 0, 0, { frameId: "f-pin" }),
        mkNode("p2", "卡2", 200, 0, { frameId: "f-pin" }),
      ],
      edges: [{ id: "e1", from: "p1", to: "p2" }],
      frames: [{ id: "f-pin", title: "全锁区", x: -28, y: -44, w: 400, h: 160, pinned: true }],
    };

    expect(await autoLayoutLayer(layer)).toBe(false);
  });

  it("preserves StageFrame.pinned across three-way board merge without false conflicts", () => {
    const base: Board = {
      id: "b1",
      name: "B",
      archived: false,
      createdAt: "2026-12-19T00:00:00Z",
      updatedAt: "2026-12-19T00:00:00Z",
      schemaVersion: 2,
      root: {
        nodes: [mkNode("a", "A", 0, 0, { frameId: "f1" })],
        edges: [],
        frames: [{ id: "f1", title: "区", x: -28, y: -44, w: 220, h: 140 }],
      },
    };
    const local = structuredClone(base);
    local.root.frames![0].pinned = true;

    const remote = structuredClone(base);
    remote.root.nodes[0].title = "A-远端";

    const res = threeWayMergeBoard(base, local, remote);
    expect(res.conflicts).toHaveLength(0);
    expect(res.merged.root.frames![0].pinned).toBe(true);
    expect(res.merged.root.nodes[0].title).toBe("A-远端");
  });
});
