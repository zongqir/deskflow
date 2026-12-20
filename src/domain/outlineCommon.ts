import type { CanvasLayer, CardNode, StageFrame } from "../../shared/types.js";

/**
 * Canonical reading order for StageFrames across desktop and mobile outline views:
 * groups frames into horizontal 180px row bands, then orders left-to-right, top-to-bottom.
 */
export function sortFramesSpatial(frames: readonly StageFrame[]): StageFrame[] {
  return [...frames].sort((a, b) => {
    const rowBandA = Math.round(a.y / 180);
    const rowBandB = Math.round(b.y / 180);
    if (rowBandA !== rowBandB) return rowBandA - rowBandB;
    if (Math.abs(a.x - b.x) > 12) return a.x - b.x;
    return a.y !== b.y ? a.y - b.y : a.id.localeCompare(b.id);
  });
}

export interface LayerOutlineFramePartition {
  frames: StageFrame[];
  rootFrames: StageFrame[];
  childFramesByParent: Map<string, StageFrame[]>;
  nodesByFrame: Map<string, CardNode[]>;
  unframed: CardNode[];
}

/**
 * Partition a layer's nodes and StageFrames for outline projection using strict explicit
 * `node.frameId` membership (zero spatial overlap fallback).
 */
export function partitionLayerFramesForOutline(
  layer: CanvasLayer,
  nodes: readonly CardNode[] = layer.nodes
): LayerOutlineFramePartition {
  const frames = sortFramesSpatial(layer.frames ?? []);
  const validFrameIds = new Set(frames.map((f) => f.id));
  const nodesByFrame = new Map<string, CardNode[]>();
  for (const f of frames) nodesByFrame.set(f.id, []);

  const unframed: CardNode[] = [];
  for (const n of nodes) {
    if (n.frameId && validFrameIds.has(n.frameId)) {
      nodesByFrame.get(n.frameId)!.push(n);
    } else {
      unframed.push(n);
    }
  }

  const childFramesByParent = new Map<string, StageFrame[]>();
  const rootFrames: StageFrame[] = [];
  for (const frame of frames) {
    if (frame.parentFrameId && validFrameIds.has(frame.parentFrameId)) {
      const list = childFramesByParent.get(frame.parentFrameId);
      if (list) list.push(frame);
      else childFramesByParent.set(frame.parentFrameId, [frame]);
    } else {
      rootFrames.push(frame);
    }
  }

  return { frames, rootFrames, childFramesByParent, nodesByFrame, unframed };
}
