import type { CanvasLayer, CardNode, StageFrame } from "../../shared/types.js";
import { LAYOUT_ROW_GAP, type CardBoxSize } from "./cardBox.js";
import { buildFrameMap, getFrameSubtreeFrameIds, getRootFrameId } from "./frameTree.js";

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

interface Box2D {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

function collectConnectedComponent(
  layer: CanvasLayer,
  seedId: string,
  frameMembersByFrame: ReadonlyMap<string, string[]>
): Set<string> {
  const nodeMap = new Map(layer.nodes.map((n) => [n.id, n]));
  const ids = new Set<string>([seedId]);
  const queue = [seedId];
  while (queue.length > 0) {
    const cur = queue.shift()!;
    for (const e of layer.edges) {
      if (e.from === cur && nodeMap.has(e.to) && !ids.has(e.to)) {
        ids.add(e.to);
        queue.push(e.to);
      } else if (e.to === cur && nodeMap.has(e.from) && !ids.has(e.from)) {
        ids.add(e.from);
        queue.push(e.from);
      }
    }
    const curNode = nodeMap.get(cur);
    if (curNode?.frameId) {
      for (const peerId of frameMembersByFrame.get(curNode.frameId) ?? []) {
        if (nodeMap.has(peerId) && !ids.has(peerId)) {
          ids.add(peerId);
          queue.push(peerId);
        }
      }
    }
  }
  return ids;
}

interface ComponentCluster {
  nodes: CardNode[];
  frames: StageFrame[];
  boxes: Box2D[];
  pinned: boolean;
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  width: number;
  height: number;
  centerX: number;
  centerY: number;
}

function buildComponentCluster(
  nodes: CardNode[],
  frames: StageFrame[],
  sizeOf: (n: CardNode) => CardBoxSize,
  frameRects?: ReadonlyMap<string, FrameBounds>
): ComponentCluster {
  const boxes: Box2D[] = [];
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;

  const addBox = (left: number, top: number, right: number, bottom: number) => {
    boxes.push({ left, top, right, bottom });
    if (left < minX) minX = left;
    if (right > maxX) maxX = right;
    if (top < minY) minY = top;
    if (bottom > maxY) maxY = bottom;
  };

  for (const n of nodes) {
    const s = sizeOf(n);
    addBox(n.x, n.y, n.x + s.w, n.y + s.h);
  }
  for (const f of frames) {
    const r = frameRects?.get(f.id) ?? f;
    addBox(r.x, r.y, r.x + r.w, r.y + r.h);
  }

  return {
    nodes,
    frames,
    boxes,
    pinned: frames.some((f) => Boolean(f.pinned)),
    minX,
    maxX,
    minY,
    maxY,
    width: Math.max(0, maxX - minX),
    height: Math.max(0, maxY - minY),
    centerX: (minX + maxX) / 2,
    centerY: (minY + maxY) / 2,
  };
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
  for (const b of cluster.boxes) {
    b.left += dx;
    b.right += dx;
    b.top += dy;
    b.bottom += dy;
  }
  cluster.minX += dx;
  cluster.maxX += dx;
  cluster.minY += dy;
  cluster.maxY += dy;
  cluster.centerX += dx;
  cluster.centerY += dy;
}

/** Exact pairwise AABB clearances between all boxes (cards + owned frames) of `src` and `target` */
function computePairwiseClearances(
  src: ComponentCluster,
  target: ComponentCluster
): { overlaps: boolean; needDown: number; needRight: number; needLeft: number } {
  let overlaps = false;
  let needDown = 0;
  let needRight = 0;
  let needLeft = 0;

  for (const a of src.boxes) {
    for (const b of target.boxes) {
      const ox = a.left < b.right + CROSS_TREE_MARGIN_X && a.right + CROSS_TREE_MARGIN_X > b.left;
      const oy = a.top < b.bottom + LAYOUT_ROW_GAP && a.bottom + LAYOUT_ROW_GAP > b.top;
      if (!ox || !oy) continue;
      overlaps = true;
      const down = Math.ceil(a.bottom + LAYOUT_ROW_GAP - b.top);
      if (down > needDown) needDown = down;
      const right = Math.ceil(a.right + CROSS_TREE_MARGIN_X - b.left);
      if (right > needRight) needRight = right;
      const left = Math.ceil(b.right + CROSS_TREE_MARGIN_X - a.left);
      if (left > needLeft) needLeft = left;
    }
  }
  return { overlaps, needDown, needRight, needLeft };
}

function runClusterFrontierCascade(
  ownCluster: ComponentCluster,
  clusters: ComponentCluster[],
  shifts: ExternalCollisionShifts,
  lockUpper: boolean
): void {
  const upperLocked = new Set<ComponentCluster>();
  if (lockUpper) {
    let pushOwnDown = 0;
    for (const ext of clusters) {
      if (ext === ownCluster) continue;
      const isVerticallyAbove =
        ext.centerY < ownCluster.centerY - 20 &&
        ext.minX < ownCluster.maxX &&
        ext.maxX > ownCluster.minX &&
        Math.abs(ext.centerX - ownCluster.centerX) <= Math.max(ext.width, ownCluster.width) * 0.7;
      if (isVerticallyAbove) {
        upperLocked.add(ext);
        const clr = computePairwiseClearances(ext, ownCluster);
        if (clr.overlaps && clr.needDown > pushOwnDown) {
          pushOwnDown = clr.needDown;
        }
      }
    }
    if (pushOwnDown > 0) {
      shiftCluster(ownCluster, 0, pushOwnDown, shifts);
    }
  }

  const frontier: ComponentCluster[] = [ownCluster];
  const inFrontier = new Set<ComponentCluster>([ownCluster]);
  let guard = clusters.length * clusters.length + 6;

  while (frontier.length > 0 && guard-- > 0) {
    frontier.sort((a, b) => (a.minY !== b.minY ? a.minY - b.minY : a.minX - b.minX));
    const src = frontier.shift()!;
    inFrontier.delete(src);

    for (const target of clusters) {
      if (target === src || target === ownCluster || upperLocked.has(target) || target.pinned) continue;
      const clr = computePairwiseClearances(src, target);
      if (!clr.overlaps) continue;

      const yBandTol = Math.max(src.height, target.height) * 0.55;
      const sameHorizontalBand = Math.abs(target.centerY - src.centerY) <= yBandTol;
      const isRightSide = sameHorizontalBand && target.minX > src.minX + 36;
      const isLeftSide = sameHorizontalBand && target.maxX < src.maxX - 36;

      if (isRightSide && clr.needRight > 0 && clr.needRight <= clr.needDown * 1.6) {
        shiftCluster(target, clr.needRight, 0, shifts);
      } else if (isLeftSide && clr.needLeft > 0 && clr.needLeft <= clr.needDown * 1.6) {
        shiftCluster(target, -clr.needLeft, 0, shifts);
      } else if (clr.needDown > 0) {
        shiftCluster(target, 0, clr.needDown, shifts);
      } else {
        continue;
      }

      if (!inFrontier.has(target)) {
        frontier.push(target);
        inFrontier.add(target);
      }
    }
  }
}

/**
 * Multi-component & StageFrame cascade AABB clearance (both X and Y):
 * partitions the layer into weakly connected components (edges + frameId) and glides
 * colliding external components cleanly out of the way.
 */
export function resolveExternalTreeCollisions(
  layer: CanvasLayer,
  anchorId: string,
  sizeOf: (n: CardNode) => CardBoxSize,
  frameRects?: ReadonlyMap<string, FrameBounds>
): ExternalCollisionShifts {
  const shifts: ExternalCollisionShifts = { nodes: new Map(), frames: new Map() };

  const frames = layer.frames ?? [];
  const frameById = buildFrameMap(frames);
  const frameMembersByFrame = new Map<string, string[]>();
  for (const n of layer.nodes) {
    if (!n.frameId) continue;
    const rootFid = getRootFrameId(n.frameId, frameById);
    const list = frameMembersByFrame.get(rootFid);
    if (list) list.push(n.id);
    else frameMembersByFrame.set(rootFid, [n.id]);
  }

  const visited = new Set<string>();
  const claimedFrameIds = new Set<string>();
  const clusters: ComponentCluster[] = [];
  let ownCluster: ComponentCluster | null = null;

  for (const n of layer.nodes) {
    if (visited.has(n.id)) continue;
    const ids = collectConnectedComponent(layer, n.id, frameMembersByFrame);
    ids.forEach((id) => visited.add(id));
    const members = layer.nodes.filter((item) => ids.has(item.id));
    const ownedFrames: StageFrame[] = [];
    for (const f of frames) {
      if (claimedFrameIds.has(f.id)) continue;
      if (members.some((m) => m.frameId && getRootFrameId(m.frameId, frameById) === getRootFrameId(f.id, frameById))) {
        const rootFid = getRootFrameId(f.id, frameById);
        for (const sid of getFrameSubtreeFrameIds(rootFid, frames)) {
          if (claimedFrameIds.has(sid)) continue;
          const sf = frameById.get(sid);
          if (sf) {
            claimedFrameIds.add(sid);
            ownedFrames.push(sf);
          }
        }
      }
    }
    const cluster = buildComponentCluster(members, ownedFrames, sizeOf, frameRects);
    clusters.push(cluster);
    if (ids.has(anchorId)) ownCluster = cluster;
  }

  if (!ownCluster || clusters.length < 2) return shifts;
  runClusterFrontierCascade(ownCluster, clusters, shifts, true);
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
  const movedNodes = layer.nodes.filter((n) => movedIds.has(n.id));
  const externalNodes = layer.nodes.filter((n) => !movedIds.has(n.id));
  if (movedNodes.length === 0 || externalNodes.length === 0) return shifts;

  const ownCluster = buildComponentCluster(movedNodes, [], sizeOf, frameRects);
  const clusters: ComponentCluster[] = [ownCluster];

  const frames = layer.frames ?? [];
  const frameById = buildFrameMap(frames);
  const frameMembersByFrame = new Map<string, string[]>();
  for (const n of externalNodes) {
    if (!n.frameId) continue;
    const rootFid = getRootFrameId(n.frameId, frameById);
    const list = frameMembersByFrame.get(rootFid);
    if (list) list.push(n.id);
    else frameMembersByFrame.set(rootFid, [n.id]);
  }

  const movedRootFrameIds = new Set<string>();
  for (const m of movedNodes) {
    if (m.frameId) movedRootFrameIds.add(getRootFrameId(m.frameId, frameById));
  }

  const extIdSet = new Set(externalNodes.map((n) => n.id));
  const visited = new Set<string>();
  const claimedFrames = new Set<string>();
  for (const n of externalNodes) {
    if (visited.has(n.id)) continue;
    const ids = new Set<string>([n.id]);
    const queue = [n.id];
    visited.add(n.id);
    while (queue.length > 0) {
      const cur = queue.shift()!;
      for (const e of layer.edges) {
        if (e.from === cur && extIdSet.has(e.to) && !visited.has(e.to)) {
          visited.add(e.to);
          ids.add(e.to);
          queue.push(e.to);
        } else if (e.to === cur && extIdSet.has(e.from) && !visited.has(e.from)) {
          visited.add(e.from);
          ids.add(e.from);
          queue.push(e.from);
        }
      }
      const cn = externalNodes.find((x) => x.id === cur);
      if (cn?.frameId) {
        for (const pid of frameMembersByFrame.get(getRootFrameId(cn.frameId, frameById)) ?? []) {
          if (extIdSet.has(pid) && !visited.has(pid)) {
            visited.add(pid);
            ids.add(pid);
            queue.push(pid);
          }
        }
      }
    }
    const members = externalNodes.filter((item) => ids.has(item.id));
    const ownedFrames: StageFrame[] = [];
    for (const f of frames) {
      if (claimedFrames.has(f.id)) continue;
      const rootFid = getRootFrameId(f.id, frameById);
      if (movedRootFrameIds.has(rootFid)) continue;
      if (members.some((m) => m.frameId && getRootFrameId(m.frameId, frameById) === rootFid)) {
        for (const sid of getFrameSubtreeFrameIds(rootFid, frames)) {
          if (claimedFrames.has(sid)) continue;
          const sf = frameById.get(sid);
          if (sf) {
            claimedFrames.add(sid);
            ownedFrames.push(sf);
          }
        }
      }
    }
    clusters.push(buildComponentCluster(members, ownedFrames, sizeOf, frameRects));
  }

  runClusterFrontierCascade(ownCluster, clusters, shifts, false);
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
  for (const n of layer.nodes) {
    nodes.set(n.id, { x: n.x, y: n.y });
  }
  const frames = new Map<string, { x: number; y: number; w: number; h: number }>();
  for (const f of layer.frames ?? []) {
    frames.set(f.id, { x: f.x, y: f.y, w: f.w, h: f.h });
  }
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
