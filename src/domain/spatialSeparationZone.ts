import type { CanvasLayer, CardNode, StageFrame } from "../../shared/types.js";
import {
  getNodeRect,
  resolveCardBox,
  type CardBoxSize,
  type NodeRect,
} from "./cardBox.js";
import {
  buildFrameMap,
  getFrameDescendantIds,
  getRootFrameId,
  isFrameHiddenByAncestor,
  isNodeHiddenByCollapsedFrame,
} from "./frameTree.js";
import { computeAllStageFrameRects, computeStageFrameRect, type FrameRect } from "./layerGeometry.js";
import { resolveNodeFoldState } from "./nodeFold.js";
import { bodiesOverlap, makeBox, type SpatialBodyBox } from "./scopedCollision.js";

export { bodiesOverlap, makeBox, type SpatialBodyBox };

export interface ObstacleBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface SpatialBody {
  id: string;
  kind: "node" | "frame";
  frame?: StageFrame;
  descendantFrames?: StageFrame[];
  nodes: CardNode[];
  box: SpatialBodyBox;
}

export function nodeBodyId(nodeId: string): string {
  return `node:${nodeId}`;
}

export function frameBodyId(frameId: string): string {
  return `frame:${frameId}`;
}

export function bodyIdForNode(
  node: CardNode,
  frameByNode?: ReadonlyMap<string, string>,
  frameById?: ReadonlyMap<string, StageFrame>
): string {
  const fid = frameByNode?.get(node.id) ?? node.frameId;
  if (!fid) return nodeBodyId(node.id);
  return frameBodyId(frameById ? getRootFrameId(fid, frameById) : fid);
}

/** Normalize an arbitrary frame/node body ID set so nested frame IDs map to their root SpatialBody ID. */
export function normalizeSeedBodyIds(
  seedBodyIds: ReadonlySet<string>,
  frameById: ReadonlyMap<string, StageFrame>
): Set<string> {
  const out = new Set<string>();
  for (const sid of seedBodyIds) {
    if (sid.startsWith("frame:")) {
      const fid = sid.slice("frame:".length);
      out.add(frameBodyId(getRootFrameId(fid, frameById)));
    } else {
      out.add(sid);
    }
  }
  return out;
}

/**
 * Return visible nodes for placement & obstacle avoidance (filtering out nodes hidden inside
 * collapsed StageFrames or collapsed card branches).
 */
export function getVisiblePlacementNodes(layer: CanvasLayer): CardNode[] {
  const frames = layer.frames ?? [];
  const hasCollapsedFrame = frames.some((f) => Boolean(f.collapsed));
  const nodeFold = resolveNodeFoldState(layer);
  if (!hasCollapsedFrame && nodeFold.hiddenNodeIds.size === 0) return layer.nodes;
  const frameById = hasCollapsedFrame ? buildFrameMap(frames) : null;
  return layer.nodes.filter(
    (n) =>
      !nodeFold.hiddenNodeIds.has(n.id) &&
      (!frameById || !isNodeHiddenByCollapsedFrame(n, frameById))
  );
}

/**
 * Collect top-level obstacle rects for placing a new card or group into `layer`:
 * - Excludes descendant frames hidden inside manually collapsed ancestor frames.
 * - Excludes `targetFrameId` and its ancestor chain when placing inside a specific frame.
 */
export function collectPlacementObstacles(
  layer: CanvasLayer,
  opts?: {
    measuredSizes?: ReadonlyMap<string, CardBoxSize>;
    targetFrameId?: string;
  }
): ObstacleBox[] {
  const frames = layer.frames ?? [];
  if (frames.length === 0) return [];
  const rects = new Map<string, NodeRect>();
  for (const n of layer.nodes) {
    rects.set(n.id, getNodeRect({ x: n.x, y: n.y }, resolveCardBox(n, opts?.measuredSizes)));
  }
  const frameById = buildFrameMap(frames);
  const skipIds = new Set<string>();
  for (let cur = opts?.targetFrameId; cur && !skipIds.has(cur); cur = frameById.get(cur)?.parentFrameId) {
    skipIds.add(cur);
  }
  const allRects = computeAllStageFrameRects(layer, rects, { respectCollapsed: true });
  const extra: ObstacleBox[] = [];
  for (const f of frames) {
    if (skipIds.has(f.id) || isFrameHiddenByAncestor(f.id, frameById)) continue;
    const r = allRects.get(f.id) ?? computeStageFrameRect(f, layer.nodes, rects);
    extra.push({ x: r.x, y: r.y, w: r.w, h: r.h });
  }
  return extra;
}

export function buildFrameMembershipMap(
  layer: CanvasLayer,
  frameMembershipOverride?: ReadonlyMap<string, string[]>
): { frameByNode: Map<string, string>; nodesByFrame: Map<string, CardNode[]> } {
  const frameByNode = new Map<string, string>();
  const nodesByFrame = new Map<string, CardNode[]>();
  const frames = layer.frames ?? [];
  const frameIds = new Set(frames.map((f) => f.id));
  const nodeById = new Map(layer.nodes.map((n) => [n.id, n]));
  const assign = (fid: string, n: CardNode) => {
    frameByNode.set(n.id, fid);
    const list = nodesByFrame.get(fid);
    if (list) list.push(n);
    else nodesByFrame.set(fid, [n]);
  };

  if (frameMembershipOverride) {
    for (const [fid, ids] of frameMembershipOverride) {
      if (!frameIds.has(fid)) continue;
      for (const nid of ids) {
        const node = nodeById.get(nid);
        if (node && !frameByNode.has(nid)) assign(fid, node);
      }
    }
  }

  for (const n of layer.nodes) {
    if (frameByNode.has(n.id)) continue;
    if (n.frameId && frameIds.has(n.frameId)) {
      assign(n.frameId, n);
    }
  }
  return { frameByNode, nodesByFrame };
}

export function buildSpatialBodies(
  layer: CanvasLayer,
  sizeOf: (n: CardNode) => CardBoxSize,
  frameMembershipOverride?: ReadonlyMap<string, string[]>
): { bodies: SpatialBody[]; byId: Map<string, SpatialBody>; frameByNode: Map<string, string> } {
  const nodeRects = new Map<string, NodeRect>();
  for (const n of layer.nodes) {
    nodeRects.set(n.id, getNodeRect({ x: n.x, y: n.y }, sizeOf(n)));
  }

  const { frameByNode, nodesByFrame } = buildFrameMembershipMap(
    layer,
    frameMembershipOverride
  );
  const frames = layer.frames ?? [];
  const frameById = buildFrameMap(frames);
  const nodeFold = resolveNodeFoldState(layer);
  const allFrameRects = computeAllStageFrameRects(layer, nodeRects, { respectCollapsed: true });
  const bodies: SpatialBody[] = [];
  const byId = new Map<string, SpatialBody>();

  for (const f of frames) {
    if (f.parentFrameId && frameById.has(f.parentFrameId)) continue;
    const descIds = getFrameDescendantIds(f.id, frames);
    const subtreeIds = new Set<string>([f.id, ...descIds]);
    const descendantFrames = descIds
      .map((did) => frameById.get(did))
      .filter((df): df is StageFrame => Boolean(df));
    const members: CardNode[] = [];
    for (const sid of subtreeIds) {
      for (const m of nodesByFrame.get(sid) ?? []) members.push(m);
    }
    let rect: FrameRect;
    if (descendantFrames.length === 0 && members.length > 0 && members.some((m) => m.frameId !== f.id)) {
      const pseudoNodes = members.map((m) => (m.frameId === f.id ? m : { ...m, frameId: f.id }));
      rect = computeStageFrameRect(f, pseudoNodes, nodeRects);
    } else {
      rect = allFrameRects.get(f.id) ?? computeStageFrameRect(f, layer.nodes, nodeRects);
    }
    const body: SpatialBody = {
      id: frameBodyId(f.id),
      kind: "frame",
      frame: f,
      descendantFrames,
      nodes: members,
      box: makeBox(rect.x, rect.y, rect.w, rect.h),
    };
    bodies.push(body);
    byId.set(body.id, body);
  }

  for (const n of layer.nodes) {
    if (
      frameByNode.has(n.id) ||
      isNodeHiddenByCollapsedFrame(n, frameById) ||
      nodeFold.hiddenNodeIds.has(n.id)
    ) {
      continue;
    }
    const r = nodeRects.get(n.id)!;
    const carriedIds = nodeFold.statsByCollapsedId.get(n.id)?.hiddenIds;
    const carriedNodes = carriedIds?.length
      ? layer.nodes.filter((item) => item.id === n.id || carriedIds.includes(item.id))
      : [n];
    const body: SpatialBody = {
      id: nodeBodyId(n.id),
      kind: "node",
      nodes: carriedNodes,
      box: makeBox(r.left, r.top, r.w, r.h),
    };
    bodies.push(body);
    byId.set(body.id, body);
  }

  return { bodies, byId, frameByNode };
}

export function translateBody(body: SpatialBody, dx: number, dy: number): void {
  if (dx === 0 && dy === 0) return;
  body.box.left += dx;
  body.box.right += dx;
  body.box.top += dy;
  body.box.bottom += dy;
  body.box.cx += dx;
  body.box.cy += dy;
  if (body.frame) {
    body.frame.x = Math.round(body.box.left);
    body.frame.y = Math.round(body.box.top);
    if (!body.frame.collapsed) {
      body.frame.w = Math.round(body.box.w);
      body.frame.h = Math.round(body.box.h);
    }
  }
  if (body.descendantFrames) {
    for (const df of body.descendantFrames) {
      df.x = Math.round(df.x + dx);
      df.y = Math.round(df.y + dy);
    }
  }
  for (const n of body.nodes) {
    n.x = Math.round(n.x + dx);
    n.y = Math.round(n.y + dy);
  }
}
