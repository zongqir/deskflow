import type { CanvasLayer, CardNode, EdgeItem, StageFrame } from "../../shared/types.js";

/** Parse pasted external plain text / markdown list into clean card lines */
export function parsePastedLinesToTitles(rawText: string, maxItems = 30): string[] {
  if (!rawText) return [];
  const lines = rawText
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((line) =>
      line
        .trim()
        .replace(/^([-*•·]\s+\[[ xX]\]\s+|[-*•·]\s+|\d+[.)、]\s+)/, "")
        .trim()
    )
    .filter((line) => line.length > 0);
  return lines.slice(0, maxItems);
}

function remapLayerIds(layer: CanvasLayer, idGen: (prefix: string) => string, createdAt: string): CanvasLayer {
  const idMap = new Map<string, string>();
  const frameIdMap = new Map<string, string>();
  const frames = layer.frames?.map((f) => {
    const freshFid = idGen("f");
    frameIdMap.set(f.id, freshFid);
    return {
      ...structuredClone(f),
      id: freshFid,
    };
  });
  if (frames) {
    for (const f of frames) {
      if (f.parentFrameId) {
        const remappedParent = frameIdMap.get(f.parentFrameId);
        if (remappedParent) f.parentFrameId = remappedParent;
        else delete f.parentFrameId;
      }
    }
  }
  const nodes = layer.nodes.map((n) => {
    const freshId = idGen("n");
    idMap.set(n.id, freshId);
    return {
      ...structuredClone(n),
      id: freshId,
      createdAt,
      children: n.children ? remapLayerIds(n.children, idGen, createdAt) : { nodes: [], edges: [] },
    };
  });
  for (const n of nodes) {
    if (n.frameId) {
      const remappedFrame = frameIdMap.get(n.frameId);
      if (remappedFrame) n.frameId = remappedFrame;
      else delete n.frameId;
    }
  }
  const edges = layer.edges
    .filter((e) => idMap.has(e.from) && idMap.has(e.to))
    .map((e) => ({
      ...structuredClone(e),
      id: idGen("e"),
      from: idMap.get(e.from)!,
      to: idMap.get(e.to)!,
    }));
  return {
    nodes,
    edges,
    ...(frames && frames.length > 0 ? { frames } : {}),
  };
}

/** Deep-clone a selection of nodes & StageFrames (plus nested sub-canvases & internal edges) with fresh IDs */
export function cloneSubgraphWithFreshIds(
  nodes: CardNode[],
  edges: EdgeItem[],
  idGen: (prefix: string) => string,
  frames?: StageFrame[]
): { nodes: CardNode[]; edges: EdgeItem[]; frames: StageFrame[] } {
  const selIds = new Set(nodes.map((n) => n.id));
  const internalEdges = edges.filter((e) => selIds.has(e.from) && selIds.has(e.to));
  const remapped = remapLayerIds(
    { nodes, edges: internalEdges, ...(frames && frames.length > 0 ? { frames } : {}) },
    idGen,
    new Date().toISOString()
  );
  return { nodes: remapped.nodes, edges: remapped.edges, frames: remapped.frames ?? [] };
}
