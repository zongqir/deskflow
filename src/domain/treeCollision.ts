import type { CanvasLayer, CardNode, EdgeItem, StageFrame } from "../../shared/types.js";
import { LAYOUT_ROW_GAP, type CardBoxSize } from "./cardBox.js";
import { buildFrameMap, getFrameSubtreeFrameIds, getRootFrameId } from "./frameTree.js";
import { getFoldedSubtreeIdsForNodes, resolveNodeFoldState } from "./nodeFold.js";
import {
  makeBox,
  resolveBodyFrontierCollisions,
  type CollidableBody,
  type SpatialBodyBox,
} from "./scopedCollision.js";

const CROSS_TREE_MARGIN_X = 28;

export interface FrameBounds {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface ExternalCollisionShifts {
  nodes: Map<string, { dx: number; dy: number }>;
  frames: Map<string, { dx: number; dy: number; dw?: number; dh?: number }>;
}

interface ComponentCluster {
  id: string;
  nodes: CardNode[];
  frames: StageFrame[];
  box: SpatialBodyBox;
  boxes: SpatialBodyBox[];
  pinned: boolean;
}

function recordShift(map: Map<string, { dx: number; dy: number }>, id: string, dx: number, dy: number): void {
  const prev = map.get(id);
  if (prev) {
    prev.dx += dx;
    prev.dy += dy;
  } else {
    map.set(id, { dx, dy });
  }
}

function buildComponentCluster(
  id: string,
  nodes: CardNode[],
  frames: StageFrame[],
  sizeOf: (n: CardNode) => CardBoxSize,
  frameRects?: ReadonlyMap<string, FrameBounds>,
  hiddenNodeIds?: ReadonlySet<string>
): ComponentCluster {
  const boxes: SpatialBodyBox[] = [];
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  const addBox = (left: number, top: number, w: number, h: number) => {
    boxes.push(makeBox(left, top, w, h));
    if (left < minX) minX = left;
    if (left + w > maxX) maxX = left + w;
    if (top < minY) minY = top;
    if (top + h > maxY) maxY = top + h;
  };
  for (const n of nodes) {
    if (hiddenNodeIds?.has(n.id)) continue;
    const s = sizeOf(n);
    addBox(n.x, n.y, s.w, s.h);
  }
  for (const f of frames) {
    const r = frameRects?.get(f.id) ?? f;
    addBox(r.x, r.y, r.w, r.h);
  }
  return {
    id,
    nodes,
    frames,
    box: makeBox(minX, minY, Math.max(0, maxX - minX), Math.max(0, maxY - minY)),
    boxes,
    pinned: frames.some((f) => Boolean(f.pinned)),
  };
}

function shiftCluster(
  cluster: ComponentCluster,
  dx: number,
  dy: number,
  shifts: ExternalCollisionShifts
): void {
  if (dx === 0 && dy === 0) return;
  for (const n of cluster.nodes) {
    n.x = Math.round(n.x + dx);
    n.y = Math.round(n.y + dy);
    recordShift(shifts.nodes, n.id, dx, dy);
  }
  for (const f of cluster.frames) {
    f.x = Math.round(f.x + dx);
    f.y = Math.round(f.y + dy);
    recordShift(shifts.frames, f.id, dx, dy);
  }
  const shiftBox = (b: SpatialBodyBox) => {
    b.left += dx;
    b.right += dx;
    b.top += dy;
    b.bottom += dy;
    b.cx += dx;
    b.cy += dy;
  };
  shiftBox(cluster.box);
  for (const b of cluster.boxes) shiftBox(b);
}

/**
 * Partition `nodes` into weakly connected components over `edges` and root StageFrame membership,
 * using O(1) map lookups to avoid quadratic scans on large boards.
 */
function collectComponentClusters(
  nodes: readonly CardNode[],
  edges: readonly EdgeItem[],
  frames: readonly StageFrame[],
  sizeOf: (n: CardNode) => CardBoxSize,
  frameRects: ReadonlyMap<string, FrameBounds> | undefined,
  excludeRootFrameIds?: ReadonlySet<string>,
  idPrefix = "cluster",
  hiddenNodeIds?: ReadonlySet<string>
): ComponentCluster[] {
  const nodeMap = new Map(nodes.map((n) => [n.id, n]));
  const frameById = buildFrameMap(frames);
  const frameMembersByRoot = new Map<string, string[]>();
  for (const n of nodes) {
    if (!n.frameId) continue;
    const rootFid = getRootFrameId(n.frameId, frameById);
    const list = frameMembersByRoot.get(rootFid);
    if (list) list.push(n.id);
    else frameMembersByRoot.set(rootFid, [n.id]);
  }
  const adj = new Map<string, string[]>();
  const addLink = (a: string, b: string) => {
    let list = adj.get(a);
    if (!list) { list = []; adj.set(a, list); }
    list.push(b);
  };
  for (const e of edges) {
    if (nodeMap.has(e.from) && nodeMap.has(e.to)) {
      addLink(e.from, e.to);
      addLink(e.to, e.from);
    }
  }

  const visited = new Set<string>();
  const claimedFrameIds = new Set<string>();
  const clusters: ComponentCluster[] = [];
  let seq = 0;

  for (const seed of nodes) {
    if (visited.has(seed.id)) continue;
    const members: CardNode[] = [];
    const queue = [seed.id];
    visited.add(seed.id);
    const rootFids = new Set<string>();
    while (queue.length > 0) {
      const cur = queue.shift()!;
      const curNode = nodeMap.get(cur);
      if (!curNode) continue;
      members.push(curNode);
      for (const nb of adj.get(cur) ?? []) {
        if (!visited.has(nb)) {
          visited.add(nb);
          queue.push(nb);
        }
      }
      if (curNode.frameId) {
        const rootFid = getRootFrameId(curNode.frameId, frameById);
        rootFids.add(rootFid);
        for (const peerId of frameMembersByRoot.get(rootFid) ?? []) {
          if (nodeMap.has(peerId) && !visited.has(peerId)) {
            visited.add(peerId);
            queue.push(peerId);
          }
        }
      }
    }

    const ownedFrames: StageFrame[] = [];
    for (const rootFid of rootFids) {
      if (excludeRootFrameIds?.has(rootFid)) continue;
      for (const sid of getFrameSubtreeFrameIds(rootFid, frames)) {
        if (claimedFrameIds.has(sid)) continue;
        const sf = frameById.get(sid);
        if (sf) {
          claimedFrameIds.add(sid);
          ownedFrames.push(sf);
        }
      }
    }

    const cluster = buildComponentCluster(
      `${idPrefix}-${seq++}`,
      members,
      ownedFrames,
      sizeOf,
      frameRects,
      hiddenNodeIds
    );
    if (cluster.boxes.length > 0) {
      clusters.push(cluster);
    }
  }
  return clusters;
}

function runClusterCascade(
  ownCluster: ComponentCluster,
  clusters: ComponentCluster[],
  shifts: ExternalCollisionShifts,
  lockUpper: boolean
): void {
  const lockedIds = new Set<string>();
  const collidables: CollidableBody[] = clusters.map((cluster) => {
    if (cluster.pinned && cluster !== ownCluster) lockedIds.add(cluster.id);
    return {
      id: cluster.id,
      box: cluster.box,
      boxes: cluster.boxes,
      translate: (dx, dy) => shiftCluster(cluster, dx, dy, shifts),
    };
  });
  resolveBodyFrontierCollisions(collidables, new Set([ownCluster.id]), {
    gapX: CROSS_TREE_MARGIN_X,
    gapY: LAYOUT_ROW_GAP,
    lockUpper,
    disableUpPush: true,
    lockedIds: lockedIds.size > 0 ? lockedIds : undefined,
  });
}

/**
 * Multi-component & StageFrame cascade AABB clearance (both X and Y):
 * partitions the layer into weakly connected components (edges + frameId) and glides
 * colliding external components cleanly out of the way via `scopedCollision.ts`.
 */
export function resolveExternalTreeCollisions(
  layer: CanvasLayer,
  anchorId: string,
  sizeOf: (n: CardNode) => CardBoxSize,
  frameRects?: ReadonlyMap<string, FrameBounds>
): ExternalCollisionShifts {
  const shifts: ExternalCollisionShifts = { nodes: new Map(), frames: new Map() };
  const hiddenNodeIds = resolveNodeFoldState(layer).hiddenNodeIds;
  const clusters = collectComponentClusters(
    layer.nodes,
    layer.edges,
    layer.frames ?? [],
    sizeOf,
    frameRects,
    undefined,
    "cluster",
    hiddenNodeIds
  );
  if (clusters.length < 2) return shifts;
  const ownCluster = clusters.find((c) => c.nodes.some((n) => n.id === anchorId));
  if (!ownCluster) return shifts;
  runClusterCascade(ownCluster, clusters, shifts, true);
  return shifts;
}

/**
 * Push away unselected external cards/frames that got overlapped by a partial (local) auto-layout.
 */
export function resolveSubsetExternalCollisions(
  layer: CanvasLayer,
  movedIds: ReadonlySet<string>,
  sizeOf: (n: CardNode) => CardBoxSize,
  frameRects?: ReadonlyMap<string, FrameBounds>
): ExternalCollisionShifts {
  const shifts: ExternalCollisionShifts = { nodes: new Map(), frames: new Map() };
  const effectiveMovedIds = new Set<string>(movedIds);
  for (const hiddenList of getFoldedSubtreeIdsForNodes(layer, movedIds).values()) {
    for (const hid of hiddenList) effectiveMovedIds.add(hid);
  }
  const movedNodes = layer.nodes.filter((n) => effectiveMovedIds.has(n.id));
  const externalNodes = layer.nodes.filter((n) => !effectiveMovedIds.has(n.id));
  if (movedNodes.length === 0 || externalNodes.length === 0) return shifts;

  const frames = layer.frames ?? [];
  const frameById = buildFrameMap(frames);
  const movedRootFrameIds = new Set<string>();
  for (const m of movedNodes) {
    if (m.frameId) movedRootFrameIds.add(getRootFrameId(m.frameId, frameById));
  }

  const hiddenNodeIds = resolveNodeFoldState(layer).hiddenNodeIds;
  const ownCluster = buildComponentCluster("subset-own", movedNodes, [], sizeOf, frameRects, hiddenNodeIds);
  if (ownCluster.boxes.length === 0) return shifts;
  const extClusters = collectComponentClusters(
    externalNodes,
    layer.edges,
    frames,
    sizeOf,
    frameRects,
    movedRootFrameIds,
    "subset-ext",
    hiddenNodeIds
  );
  if (extClusters.length === 0) return shifts;
  runClusterCascade(ownCluster, [ownCluster, ...extClusters], shifts, false);
  return shifts;
}

/** Revert exact node/frame shifts recorded during an aborted empty-card spawn (Esc). */
export function revertExternalCollisionShifts(
  layer: CanvasLayer,
  shifts: ExternalCollisionShifts | undefined
): void {
  if (!shifts) return;
  for (const n of layer.nodes) {
    const d = shifts.nodes.get(n.id);
    if (d) {
      n.x = Math.round(n.x - d.dx);
      n.y = Math.round(n.y - d.dy);
    }
  }
  for (const f of layer.frames ?? []) {
    const d = shifts.frames.get(f.id);
    if (d) {
      f.x = Math.round(f.x - d.dx);
      f.y = Math.round(f.y - d.dy);
      if (d.dw) f.w = Math.round(f.w - d.dw);
      if (d.dh) f.h = Math.round(f.h - d.dh);
    }
  }
}

export interface RootPositionSnapshot {
  nodes: Map<string, { x: number; y: number }>;
  frames: Map<string, { x: number; y: number; w: number; h: number }>;
}

/** Snapshot all node/frame positions before spawning a pending empty card */
export function captureRootSnapshot(layer: CanvasLayer): RootPositionSnapshot {
  const nodes = new Map<string, { x: number; y: number }>();
  for (const n of layer.nodes) nodes.set(n.id, { x: n.x, y: n.y });
  const frames = new Map<string, { x: number; y: number; w: number; h: number }>();
  for (const f of layer.frames ?? []) frames.set(f.id, { x: f.x, y: f.y, w: f.w, h: f.h });
  return { nodes, frames };
}

/** Diff node/frame positions after a spawn to record exact rollback shifts for Esc cancel */
export function diffRootShifts(
  before: RootPositionSnapshot,
  layer: CanvasLayer,
  ignoreNodeId: string
): ExternalCollisionShifts {
  const nodes = new Map<string, { dx: number; dy: number }>();
  for (const n of layer.nodes) {
    if (n.id === ignoreNodeId) continue;
    const prev = before.nodes.get(n.id);
    if (!prev) continue;
    const dx = n.x - prev.x;
    const dy = n.y - prev.y;
    if (dx !== 0 || dy !== 0) nodes.set(n.id, { dx, dy });
  }
  const frames = new Map<string, { dx: number; dy: number; dw?: number; dh?: number }>();
  for (const f of layer.frames ?? []) {
    const prev = before.frames.get(f.id);
    if (!prev) continue;
    const dx = f.x - prev.x;
    const dy = f.y - prev.y;
    const dw = f.w - prev.w;
    const dh = f.h - prev.h;
    if (dx !== 0 || dy !== 0 || dw !== 0 || dh !== 0) {
      frames.set(f.id, { dx, dy, ...(dw ? { dw } : {}), ...(dh ? { dh } : {}) });
    }
  }
  return { nodes, frames };
}
