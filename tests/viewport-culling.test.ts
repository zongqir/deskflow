import { describe, expect, it } from "vitest";
import type { CardNode, EdgeItem } from "../shared/types.js";
import {
  selectVisibleCanvasEdges,
  selectVisibleCanvasNodes,
  shouldRebaseViewportForCulling,
} from "../src/canvas/viewportCulling.js";

function makeGridNodes(count: number): CardNode[] {
  const nodes: CardNode[] = [];
  for (let i = 0; i < count; i += 1) {
    const col = i % 20;
    const row = Math.floor(i / 20);
    nodes.push({
      id: `n-${i}`,
      title: `Card ${i}`,
      html: `<p>Card ${i}</p>`,
      x: col * 360,
      y: row * 220,
      weight: 0,
      flow: "none",
      done: false,
      children: { nodes: [], edges: [] },
    });
  }
  return nodes;
}

describe("selectVisibleCanvasNodes", () => {
  const stageSize = { w: 1200, h: 800 };
  const rects = new Map();

  it("does not cull layers at or below the 140-node threshold", () => {
    const nodes = makeGridNodes(120);
    const visible = selectVisibleCanvasNodes({
      nodes,
      rects,
      viewport: { x: 0, y: 0, scale: 1 },
      stageSize,
      pinnedIds: new Set(),
    });
    expect(visible).toHaveLength(120);
  });

  it("culls far off-screen nodes above 140 cards while always keeping pinned nodes", () => {
    const nodes = makeGridNodes(240);
    const farNode = nodes[nodes.length - 1];
    const visible = selectVisibleCanvasNodes({
      nodes,
      rects,
      viewport: { x: 0, y: 0, scale: 1 },
      stageSize,
      pinnedIds: new Set([farNode.id]),
    });
    expect(visible.length).toBeLessThan(80);
    expect(visible.some((n) => n.id === "n-0")).toBe(true);
    expect(visible.some((n) => n.id === farNode.id)).toBe(true);
  });

  it("bypasses culling completely when disabled (e.g., PNG export)", () => {
    const nodes = makeGridNodes(200);
    const visible = selectVisibleCanvasNodes({
      nodes,
      rects,
      viewport: { x: 0, y: 0, scale: 1 },
      stageSize,
      pinnedIds: new Set(),
      disabled: true,
    });
    expect(visible).toHaveLength(200);
  });
});

describe("selectVisibleCanvasEdges & shouldRebaseViewportForCulling", () => {
  const stageSize = { w: 1200, h: 800 };
  const rects = new Map();

  it("keeps cross-viewport edges, drops off-screen edges, and always preserves pinned edges", () => {
    const nodes = makeGridNodes(160);
    const nodeMap = new Map(nodes.map((n) => [n.id, n]));
    const leftEdgeNode = { ...nodes[0], x: -1800, y: 0 };
    const rightEdgeNode = { ...nodes[1], x: 2400, y: 0 };
    const offA = { ...nodes[2], x: 5000, y: 5000 };
    const offB = { ...nodes[3], x: 5300, y: 5000 };
    const bendNodeA = { ...nodes[4], x: 0, y: 1800 };
    const bendNodeB = { ...nodes[5], x: 400, y: 1800 };
    nodeMap.set(leftEdgeNode.id, leftEdgeNode);
    nodeMap.set(rightEdgeNode.id, rightEdgeNode);
    nodeMap.set(offA.id, offA);
    nodeMap.set(offB.id, offB);
    nodeMap.set(bendNodeA.id, bendNodeA);
    nodeMap.set(bendNodeB.id, bendNodeB);

    const edges: EdgeItem[] = [
      { id: "e-cross", from: leftEdgeNode.id, to: rightEdgeNode.id },
      { id: "e-off", from: offA.id, to: offB.id },
      { id: "e-pinned", from: offA.id, to: offB.id },
      { id: "e-bend", from: bendNodeA.id, to: bendNodeB.id, bend: { x: 0, y: -1600 } },
    ];

    const visible = selectVisibleCanvasEdges({
      edges,
      nodeCount: nodes.length,
      nodeMap,
      rects,
      viewport: { x: 0, y: 0, scale: 1 },
      stageSize,
      pinnedNodeIds: new Set(),
      pinnedEdgeIds: new Set(["e-pinned"]),
    });
    expect(visible.map((e) => e.id)).toEqual(["e-cross", "e-pinned", "e-bend"]);
  });

  it("only rebases viewport culling once pan distance crosses threshold", () => {
    const base = { x: 0, y: 0, scale: 1 };
    expect(shouldRebaseViewportForCulling({ x: 180, y: 120, scale: 1 }, base, 320)).toBe(false);
    expect(shouldRebaseViewportForCulling({ x: 320, y: 0, scale: 1 }, base, 320)).toBe(true);
    expect(shouldRebaseViewportForCulling({ x: 240, y: 240, scale: 1 }, base, 320)).toBe(true);
  });
});
