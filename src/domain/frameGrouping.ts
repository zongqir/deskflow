import type { CanvasLayer, CardNode, FrameTint, StageFrame } from "../../shared/types.js";
import {
  getNodeRect,
  resolveCardBox,
  STAGE_FRAME_MIN_H,
  STAGE_FRAME_MIN_W,
  STAGE_FRAME_PAD_BOTTOM,
  STAGE_FRAME_PAD_X,
  STAGE_FRAME_UNTITLED_PAD_TOP,
  type CardBoxSize,
  type NodeRect,
} from "./cardBox.js";
import {
  AUTO_STAGE_FRAME_TINTS,
  buildFrameMap,
  canNestStageFrame,
  getChildFrameIds,
  getFrameDepth,
  getFrameSubtreeNodes,
  getRootFrameId,
  pickAutoStageFrameTint,
} from "./frameTree.js";
import {
  computeAllStageFrameRects,
  expandStageFramesToFit,
  resolveLayerGeometry,
  type FrameRect,
} from "./layerGeometry.js";
import { getFoldedSubtreeIdsForNodes } from "./nodeFold.js";
import { frameBodyId, resolveSpatialBodyCollisions } from "./spatialSeparation.js";

export type GroupIntoStageFrameResult =
  | { ok: true; frameId: string; mode: "outer-wrap" | "inner-nest" | "flat" }
  | { ok: false; reason: "too-few" | "max-depth" };

function pickDistinctFrameTint(
  existingFrames: readonly StageFrame[],
  avoidTints: ReadonlyArray<FrameTint | undefined>,
  explicitTint?: FrameTint
): FrameTint | undefined {
  if (explicitTint !== undefined) {
    return explicitTint === "none" ? undefined : explicitTint;
  }
  const avoid = new Set(avoidTints.filter((t): t is Exclude<FrameTint, "none"> => Boolean(t && t !== "none")));
  const base = pickAutoStageFrameTint(existingFrames);
  if (!avoid.has(base)) return base;
  for (const candidate of AUTO_STAGE_FRAME_TINTS) {
    if (!avoid.has(candidate)) return candidate;
  }
  return base;
}

function buildBoundsFromItems(
  cards: readonly CardNode[],
  childFrameIds: ReadonlySet<string>,
  frameRects: ReadonlyMap<string, FrameRect>,
  measuredSizes?: ReadonlyMap<string, CardBoxSize>
): { x: number; y: number; w: number; h: number } {
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;

  for (const n of cards) {
    const s = resolveCardBox(n, measuredSizes);
    minX = Math.min(minX, n.x);
    maxX = Math.max(maxX, n.x + s.w);
    minY = Math.min(minY, n.y);
    maxY = Math.max(maxY, n.y + s.h);
  }
  for (const fid of childFrameIds) {
    const r = frameRects.get(fid);
    if (!r) continue;
    minX = Math.min(minX, r.x);
    maxX = Math.max(maxX, r.x + r.w);
    minY = Math.min(minY, r.y);
    maxY = Math.max(maxY, r.y + r.h);
  }

  return {
    x: Math.round(minX - STAGE_FRAME_PAD_X),
    y: Math.round(minY - STAGE_FRAME_UNTITLED_PAD_TOP),
    w: Math.max(STAGE_FRAME_MIN_W, Math.round(maxX - minX + STAGE_FRAME_PAD_X * 2)),
    h: Math.max(
      STAGE_FRAME_MIN_H,
      Math.round(maxY - minY + STAGE_FRAME_UNTITLED_PAD_TOP + STAGE_FRAME_PAD_BOTTOM)
    ),
  };
}

/**
 * Topology-aware StageFrame grouping (supports 2-layer nesting without stealing cards from existing frames):
 * - Selecting all cards of leaf frame(s) + external cards (or multiple leaf frames) creates an outer Zone
 *   wrapping those frames (`child.parentFrameId = newId`) while keeping every inner card inside its stage.
 * - Selecting a strict subset of cards inside a root frame creates a nested child Stage (`parentFrameId = rootId`).
 * - Rejects attempts that would exceed the 2-layer depth ceiling (`reason: "max-depth"`).
 */
export function groupSelectedIntoStageFrame(
  layer: CanvasLayer,
  selectedIds: ReadonlySet<string>,
  opts: {
    newFrameId: string;
    selectedFrameIds?: ReadonlySet<string>;
    tint?: FrameTint;
    measuredSizes?: ReadonlyMap<string, CardBoxSize>;
  }
): GroupIntoStageFrameResult {
  const { newFrameId, selectedFrameIds, tint, measuredSizes } = opts;
  if (!layer.frames) layer.frames = [];

  const frameById = buildFrameMap(layer.frames);
  const explicitFrameIds = new Set<string>();
  if (selectedFrameIds) {
    for (const fid of selectedFrameIds) {
      if (frameById.has(fid)) explicitFrameIds.add(fid);
    }
  }
  const visibleSelNodes = layer.nodes.filter((n) => selectedIds.has(n.id));
  if (visibleSelNodes.length + explicitFrameIds.size < 1) return { ok: false, reason: "too-few" };

  const foldedCarry = getFoldedSubtreeIdsForNodes(layer, selectedIds);
  const effectiveSelectedIds = new Set<string>(selectedIds);
  const hiddenCarriedIds = new Set<string>();
  for (const list of foldedCarry.values()) {
    for (const hid of list) {
      effectiveSelectedIds.add(hid);
      hiddenCarriedIds.add(hid);
    }
  }
  const selNodes = layer.nodes.filter((n) => effectiveSelectedIds.has(n.id));

  const { frameRects } = resolveLayerGeometry(layer, measuredSizes);

  // If any explicitly selected StageFrame already contains child frames, wrapping it would create depth 3
  for (const fid of explicitFrameIds) {
    if (getChildFrameIds(fid, layer.frames).length > 0) {
      return { ok: false, reason: "max-depth" };
    }
  }

  const freeNodes: CardNode[] = [];
  const byFrame = new Map<string, CardNode[]>();
  for (const n of selNodes) {
    if (n.frameId && frameById.has(n.frameId)) {
      const list = byFrame.get(n.frameId);
      if (list) list.push(n);
      else byFrame.set(n.frameId, [n]);
    } else {
      freeNodes.push(n);
    }
  }

  // Case 1: Only card nodes selected, and all live directly inside one existing frame
  if (explicitFrameIds.size === 0 && freeNodes.length === 0 && byFrame.size === 1) {
    const [soleId, soleSel] = Array.from(byFrame.entries())[0];
    const soleFrame = frameById.get(soleId)!;
    const allDirect = layer.nodes.filter((n) => n.frameId === soleId);
    const childCount = getChildFrameIds(soleId, layer.frames).length;
    const soleDepth = getFrameDepth(soleId, frameById);

    if (soleDepth === 0) {
      // Strict subset inside root frame (or root frame already contains child frames) -> nest inside it
      if (soleSel.length < allDirect.length || childCount > 0) {
        const visibleSoleSel = soleSel.filter((n) => !hiddenCarriedIds.has(n.id));
        const bounds = buildBoundsFromItems(visibleSoleSel.length > 0 ? visibleSoleSel : soleSel, new Set(), frameRects, measuredSizes);
        const resolvedTint = pickDistinctFrameTint(layer.frames, [soleFrame.tint], tint);
        for (const n of soleSel) n.frameId = newFrameId;
        layer.frames.push({
          id: newFrameId,
          title: "",
          parentFrameId: soleId,
          ...bounds,
          tint: resolvedTint,
        });
        expandStageFramesToFit(layer, measuredSizes);
        resolveSpatialBodyCollisions(
          layer,
          new Set([frameBodyId(soleId)]),
          (n) => resolveCardBox(n, measuredSizes),
          { lockUpper: true }
        );
        return { ok: true, frameId: newFrameId, mode: "inner-nest" };
      }

      // Entire leaf root frame selected -> wrap it in a new outer zone while preserving all inner cards
      const absorbed = new Set([soleId]);
      const bounds = buildBoundsFromItems([], absorbed, frameRects, measuredSizes);
      const resolvedTint = pickDistinctFrameTint(layer.frames, [soleFrame.tint], tint);
      soleFrame.parentFrameId = newFrameId;
      layer.frames.push({
        id: newFrameId,
        title: "",
        ...bounds,
        tint: resolvedTint,
      });
      resolveSpatialBodyCollisions(
        layer,
        new Set([frameBodyId(newFrameId)]),
        (n) => resolveCardBox(n, measuredSizes),
        { lockUpper: true }
      );
      return { ok: true, frameId: newFrameId, mode: "outer-wrap" };
    }

    // Already inside a depth-1 child frame: split strict subset into sibling child stage under same outer zone
    if (soleSel.length < allDirect.length && soleFrame.parentFrameId && frameById.has(soleFrame.parentFrameId)) {
      const outerId = soleFrame.parentFrameId;
      const outerFrame = frameById.get(outerId)!;
      const visibleSoleSel = soleSel.filter((n) => !hiddenCarriedIds.has(n.id));
      const bounds = buildBoundsFromItems(visibleSoleSel.length > 0 ? visibleSoleSel : soleSel, new Set(), frameRects, measuredSizes);
      const resolvedTint = pickDistinctFrameTint(layer.frames, [outerFrame.tint, soleFrame.tint], tint);
      for (const n of soleSel) n.frameId = newFrameId;
      layer.frames.push({
        id: newFrameId,
        title: "",
        parentFrameId: outerId,
        ...bounds,
        tint: resolvedTint,
      });
      expandStageFramesToFit(layer, measuredSizes);
      resolveSpatialBodyCollisions(
        layer,
        new Set([frameBodyId(outerId)]),
        (n) => resolveCardBox(n, measuredSizes),
        { lockUpper: true }
      );
      return { ok: true, frameId: newFrameId, mode: "inner-nest" };
    }

    return { ok: false, reason: "max-depth" };
  }

  // Case 2: Mixed / multi-frame / free selection
  // Identify explicitly selected leaf frames & wholly-selected leaf frames to wrap without stealing cards
  const absorbedChildIds = new Set<string>(explicitFrameIds);
  const touchedRootIds = new Set<string>();

  for (const fid of explicitFrameIds) {
    touchedRootIds.add(getRootFrameId(fid, frameById));
  }

  for (const fid of byFrame.keys()) {
    const f = frameById.get(fid);
    if (!f) continue;
    const rootId = getRootFrameId(fid, frameById);
    touchedRootIds.add(rootId);

    if (absorbedChildIds.has(fid)) continue;
    const subChildren = getChildFrameIds(fid, layer.frames);
    const subNodes = getFrameSubtreeNodes(layer, fid);
    const allSubSelected = subNodes.length > 0 && subNodes.every((n) => effectiveSelectedIds.has(n.id));
    if (subChildren.length > 0 && allSubSelected) {
      return { ok: false, reason: "max-depth" };
    }
    if (subChildren.length === 0 && allSubSelected) {
      absorbedChildIds.add(fid);
    }
  }

  // Also guard if an outer zone's entire subtree across direct + child frames was selected
  for (const rootId of touchedRootIds) {
    if (getChildFrameIds(rootId, layer.frames).length === 0) continue;
    const rootSubNodes = getFrameSubtreeNodes(layer, rootId);
    const allCovered =
      rootSubNodes.length > 0 &&
      rootSubNodes.every((n) => effectiveSelectedIds.has(n.id) || Boolean(n.frameId && absorbedChildIds.has(n.frameId)));
    if (allCovered) {
      return { ok: false, reason: "max-depth" };
    }
  }

  // If all selected items already sit inside ONE shared root outer zone (not the leaf frame itself):
  // - Wrapping an existing child stage + sibling inside that same outer zone would create depth 3 -> reject.
  // - Otherwise (only partial pulls / loose cards inside that outer zone) -> create a new depth-1 stage inside it.
  let parentFrameId: string | undefined;
  if (freeNodes.length === 0 && touchedRootIds.size === 1) {
    const soleRootId = Array.from(touchedRootIds)[0];
    if (absorbedChildIds.size > 0) {
      if (!absorbedChildIds.has(soleRootId)) {
        return { ok: false, reason: "max-depth" };
      }
    } else if (frameById.has(soleRootId)) {
      parentFrameId = soleRootId;
    }
  }

  const directNewNodes = selNodes.filter((n) => !n.frameId || !absorbedChildIds.has(n.frameId));
  const visibleDirectNewNodes = directNewNodes.filter((n) => !hiddenCarriedIds.has(n.id));
  const avoidTints: Array<FrameTint | undefined> = [];
  if (parentFrameId) avoidTints.push(frameById.get(parentFrameId)?.tint);
  for (const cid of absorbedChildIds) {
    avoidTints.push(frameById.get(cid)?.tint);
  }

  const bounds = buildBoundsFromItems(
    visibleDirectNewNodes.length > 0 ? visibleDirectNewNodes : directNewNodes,
    absorbedChildIds,
    frameRects,
    measuredSizes
  );
  const resolvedTint = pickDistinctFrameTint(layer.frames, avoidTints, tint);

  for (const cid of absorbedChildIds) {
    const cf = frameById.get(cid);
    if (cf) cf.parentFrameId = newFrameId;
  }
  for (const n of directNewNodes) {
    n.frameId = newFrameId;
  }

  layer.frames.push({
    id: newFrameId,
    title: "",
    ...(parentFrameId ? { parentFrameId } : {}),
    ...bounds,
    tint: resolvedTint,
  });

  if (parentFrameId) {
    expandStageFramesToFit(layer, measuredSizes);
  }
  resolveSpatialBodyCollisions(
    layer,
    new Set([frameBodyId(parentFrameId ?? newFrameId)]),
    (n) => resolveCardBox(n, measuredSizes),
    { lockUpper: true }
  );

  const mode =
    absorbedChildIds.size > 0 ? "outer-wrap" : parentFrameId ? "inner-nest" : "flat";
  return { ok: true, frameId: newFrameId, mode };
}

/**
 * Synchronize nested child StageFrame membership when resizing a root StageFrame:
 * - Enclosing another eligible root leaf frame nests it (`child.parentFrameId = frameId`).
 * - Shrinking a parent frame off an existing child frame's center detaches it back to root.
 */
export function syncNestedChildFramesForResizedParent(
  layer: CanvasLayer,
  frameId: string,
  rect: FrameRect,
  measuredSizes?: ReadonlyMap<string, CardBoxSize>
): void {
  const frames = layer.frames ?? [];
  const target = frames.find((f) => f.id === frameId);
  if (!target || target.parentFrameId || target.collapsed) return;

  const rects = new Map<string, NodeRect>();
  for (const n of layer.nodes) {
    rects.set(n.id, getNodeRect({ x: n.x, y: n.y }, resolveCardBox(n, measuredSizes)));
  }
  const allRects = computeAllStageFrameRects(layer, rects, { respectCollapsed: true });

  const rx = rect.x;
  const ry = rect.y;
  const rr = rect.x + rect.w;
  const rb = rect.y + rect.h;

  for (const other of frames) {
    if (other.id === frameId) continue;
    const or = allRects.get(other.id) ?? other;
    const cx = or.x + or.w / 2;
    const cy = or.y + or.h / 2;
    const inside = cx >= rx && cx <= rr && cy >= ry && cy <= rb;
    if (other.parentFrameId === frameId) {
      if (!inside) delete other.parentFrameId;
    } else if (!other.parentFrameId && inside && canNestStageFrame(frames, other.id, frameId)) {
      other.parentFrameId = frameId;
    }
  }
}
