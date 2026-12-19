import type { CanvasLayer } from "../../shared/types.js";
import type { NodeRect } from "./cardBox.js";
import { resolveLayerGeometry } from "./layerGeometry.js";
import {
  findNextNodeInDirection,
  type NavDirection,
  type SpatialNavOptions,
  type SpatialNavResult,
} from "./spatialNav.js";

export interface ExtendSelectionResult {
  nextSelectedIds: Set<string>;
  nextStack: string[];
  targetRect: NodeRect;
  rememberChild?: SpatialNavResult["rememberChild"];
}

/**
 * Extend or shrink multi-selection along `direction` using an ordered anchor stack:
 * - Stepping onto an unselected neighbor appends it to the selection stack.
 * - Stepping back onto the immediate stack predecessor pops the current head (natural undo-shrink).
 */
export function extendSelectionWithStack(
  layer: CanvasLayer,
  currentSelectedIds: ReadonlySet<string>,
  stack: readonly string[],
  direction: NavDirection,
  opts: SpatialNavOptions = {}
): ExtendSelectionResult | null {
  if (layer.nodes.length === 0) return null;

  const syncedStack = stack.filter((id) => currentSelectedIds.has(id));
  for (const id of currentSelectedIds) {
    if (!syncedStack.includes(id)) syncedStack.push(id);
  }

  if (syncedStack.length === 0) {
    const initial = findNextNodeInDirection(layer, new Set(), direction, opts);
    if (!initial) return null;
    return {
      nextSelectedIds: new Set([initial.targetId]),
      nextStack: [initial.targetId],
      targetRect: initial.targetRect,
      rememberChild: initial.rememberChild,
    };
  }

  const headId = syncedStack[syncedStack.length - 1];
  const probe = findNextNodeInDirection(layer, new Set([headId]), direction, opts);
  if (probe) {
    if (syncedStack.length >= 2 && probe.targetId === syncedStack[syncedStack.length - 2]) {
      const nextStack = syncedStack.slice(0, -1);
      return {
        nextSelectedIds: new Set(nextStack),
        nextStack,
        targetRect: probe.targetRect,
        rememberChild: probe.rememberChild,
      };
    }
    if (!currentSelectedIds.has(probe.targetId)) {
      const nextStack = [...syncedStack, probe.targetId];
      return {
        nextSelectedIds: new Set(nextStack),
        nextStack,
        targetRect: probe.targetRect,
        rememberChild: probe.rememberChild,
      };
    }
  }

  const skipRes = findNextNodeInDirection(layer, currentSelectedIds, direction, opts);
  if (!skipRes || currentSelectedIds.has(skipRes.targetId)) return null;
  const nextStack = [...syncedStack, skipRes.targetId];
  return {
    nextSelectedIds: new Set(nextStack),
    nextStack,
    targetRect: skipRes.targetRect,
    rememberChild: skipRes.rememberChild,
  };
}

/**
 * Pick the best initial candidate target when entering keyboard-linking mode from `sourceId`.
 */
export function pickInitialLinkTarget(
  layer: CanvasLayer,
  sourceId: string,
  opts: SpatialNavOptions = {}
): SpatialNavResult | null {
  if (layer.nodes.length < 2) return null;
  for (const dir of ["right", "down", "left", "up"] as const) {
    const hit = findNextNodeInDirection(layer, new Set([sourceId]), dir, opts);
    if (hit && hit.targetId !== sourceId) return hit;
  }

  const { rects } = resolveLayerGeometry(layer, opts.measuredSizes);
  const srcRect = rects.get(sourceId);
  if (!srcRect) return null;
  let bestId: string | null = null;
  let bestRect: NodeRect | null = null;
  let bestDist = Infinity;
  for (const n of layer.nodes) {
    if (n.id === sourceId) continue;
    const r = rects.get(n.id);
    if (!r) continue;
    const d = Math.hypot(r.cx - srcRect.cx, r.cy - srcRect.cy);
    if (d < bestDist) {
      bestDist = d;
      bestId = n.id;
      bestRect = r;
    }
  }
  return bestId && bestRect ? { targetId: bestId, targetRect: bestRect } : null;
}

/**
 * Step the keyboard-linking candidate target along `direction` without ever landing on `sourceId`.
 */
export function stepLinkTarget(
  layer: CanvasLayer,
  sourceId: string,
  currentTargetId: string,
  direction: NavDirection,
  opts: SpatialNavOptions = {}
): SpatialNavResult | null {
  const step = findNextNodeInDirection(layer, new Set([currentTargetId]), direction, opts);
  if (step && step.targetId !== sourceId) return step;
  if (step && step.targetId === sourceId) {
    const hop = findNextNodeInDirection(layer, new Set([currentTargetId, sourceId]), direction, opts);
    if (hop && hop.targetId !== sourceId) return hop;
  }
  return null;
}
