import type { AILayerContext, AIPatchResult } from "../../shared/contracts.js";
import { extractTitleFromHtml, htmlToPlainText } from "../../shared/markdown.js";
import { t } from "../../shared/i18n/index.js";
import { nodeFlagsToOrbLabel } from "../../shared/orbSpecs.js";
import type { CanvasLayer, CardNode, StageFrame } from "../../shared/types.js";
import { layoutGeneratedTree } from "./aiLayout.js";
import { estimateCardBox } from "./cardBox.js";
import { findNonOverlappingWorldPos } from "./coordinates.js";
import { pruneStaleNodeCollapsed, resolveNodeFoldState } from "./nodeFold.js";
import { collectPlacementObstacles, getVisiblePlacementNodes } from "./spatialSeparation.js";

export interface AppliedAiPatchSummary {
  nextLayer: CanvasLayer;
  touchedIds: string[];
  addedIds: string[];
  updatedIds: string[];
  addedCount: number;
  updatedCount: number;
}

function truncateText(s: string, max: number): string {
  const clean = s.replace(/\s+/g, " ").trim();
  if (clean.length <= max) return clean;
  return `${clean.slice(0, max)}…`;
}

/** Builds a compact structural summary of the current canvas layer for incremental AI merge prompts. */
export function buildLayerContextForAi(
  layer: CanvasLayer,
  selectedIds: Set<string>
): AILayerContext {
  const selected = Array.from(selectedIds).filter((id) =>
    layer.nodes.some((n) => n.id === id)
  );
  return {
    nodes: layer.nodes.slice(0, 120).map((n) => ({
      id: n.id,
      title: n.title || t("common.blankCard"),
      text: truncateText(htmlToPlainText(n.html), 160),
      orb: nodeFlagsToOrbLabel(n.weight, n.flow, n.done),
      shape: n.shape || "rect",
      frameId: n.frameId,
      ...(n.collapsed ? { collapsed: true } : {}),
    })),
    edges: layer.edges.slice(0, 160).map((e) => ({
      from: e.from,
      to: e.to,
      label: e.label,
      dashed: e.dashed,
    })),
    frames: (layer.frames ?? []).map((f) => ({
      id: f.id,
      title: f.title,
      tint: f.tint,
    })),
    selectedIds: selected.length > 0 ? selected : undefined,
  };
}

function computePreferredPosForAddedNode(
  nodes: CardNode[],
  frames: StageFrame[],
  newNodeId: string,
  afterNodeId: string | undefined,
  stageId: string | undefined,
  patch: AIPatchResult
): { x: number; y: number } {
  if (afterNodeId) {
    const anchor = nodes.find((n) => n.id === afterNodeId);
    if (anchor) {
      const box = estimateCardBox(anchor);
      return { x: Math.round(anchor.x + box.w + 76), y: Math.round(anchor.y) };
    }
  }

  for (const edge of patch.addEdges) {
    if (edge.to === newNodeId) {
      const src = nodes.find((n) => n.id === edge.from);
      if (src) {
        const box = estimateCardBox(src);
        return { x: Math.round(src.x + box.w + 76), y: Math.round(src.y) };
      }
    }
  }

  if (stageId) {
    const members = nodes.filter((n) => n.frameId === stageId);
    if (members.length > 0) {
      const minX = Math.min(...members.map((n) => n.x));
      const maxBottom = Math.max(...members.map((n) => n.y + estimateCardBox(n).h));
      return { x: Math.round(minX), y: Math.round(maxBottom + 24) };
    }
    const frame = frames.find((f) => f.id === stageId);
    if (frame) {
      return { x: Math.round(frame.x + 28), y: Math.round(frame.y + 44) };
    }
  }

  if (nodes.length === 0) return { x: 0, y: 0 };
  const minX = Math.min(...nodes.map((n) => n.x));
  const maxBottom = Math.max(...nodes.map((n) => n.y + estimateCardBox(n).h));
  return { x: Math.round(minX), y: Math.round(maxBottom + 44) };
}

function expandFrameToContainNodes(frame: StageFrame, members: CardNode[]): StageFrame {
  if (members.length === 0 || frame.collapsed) return frame;
  let minX = frame.x;
  let minY = frame.y;
  let maxX = frame.x + frame.w;
  let maxY = frame.y + frame.h;
  for (const m of members) {
    const box = estimateCardBox(m);
    minX = Math.min(minX, m.x - 28);
    minY = Math.min(minY, m.y - 44);
    maxX = Math.max(maxX, m.x + box.w + 28);
    maxY = Math.max(maxY, m.y + box.h + 24);
  }
  return {
    ...frame,
    x: Math.round(minX),
    y: Math.round(minY),
    w: Math.max(180, Math.round(maxX - minX)),
    h: Math.max(110, Math.round(maxY - minY)),
  };
}

/**
 * Applies a validated backend AI incremental patch onto a canvas layer while preserving
 * all existing human card coordinates and placing added cards via exact AABB collision avoidance.
 */
export async function applyAiPatchToLayer(
  layer: CanvasLayer,
  patch: AIPatchResult
): Promise<AppliedAiPatchSummary> {
  const nextLayer = structuredClone(layer);
  if (!nextLayer.frames) nextLayer.frames = [];
  const touchedSet = new Set<string>();
  const addedIds: string[] = [];
  const updatedIds: string[] = [];
  let updatedCount = 0;

  // 1. Update existing nodes in place (coordinates untouched)
  const nodeById = new Map<string, CardNode>();
  for (const n of nextLayer.nodes) nodeById.set(n.id, n);

  for (const upd of patch.updateNodes) {
    const target = nodeById.get(upd.id);
    if (!target) continue;
    let modified = false;
    if (typeof upd.html === "string" && upd.html.trim() !== "") {
      target.html = upd.html;
      target.title = upd.title || extractTitleFromHtml(upd.html, target.title || t("common.untitled"));
      modified = true;
    } else if (typeof upd.appendHtml === "string" && upd.appendHtml.trim() !== "") {
      const base = target.html.trim();
      target.html = !base || base === "<p></p>" ? upd.appendHtml : `${base}${upd.appendHtml}`;
      target.title = extractTitleFromHtml(target.html, target.title || t("common.untitled"));
      modified = true;
    }
    if (upd.weight !== undefined) {
      target.weight = upd.weight;
      modified = true;
    }
    if (upd.flow !== undefined) {
      target.flow = upd.flow;
      modified = true;
    }
    if (upd.done !== undefined) {
      target.done = upd.done;
      modified = true;
    }
    if (upd.shape !== undefined) {
      target.shape = upd.shape || undefined;
      modified = true;
    }
    if (upd.deadline !== undefined) {
      target.deadline = upd.deadline || undefined;
      modified = true;
    }
    if (upd.collapsed !== undefined) {
      if (upd.collapsed) target.collapsed = true;
      else delete target.collapsed;
      modified = true;
    }
    if (modified) {
      updatedCount += 1;
      updatedIds.push(target.id);
      touchedSet.add(target.id);
    }
  }

  // 2. Remove edges explicitly flagged by patch
  if (patch.removeEdges.length > 0) {
    nextLayer.edges = nextLayer.edges.filter(
      (e) => !patch.removeEdges.some((rm) => rm.from === e.from && rm.to === e.to)
    );
  }

  // 3. Add new nodes sequentially using exact AABB non-overlapping placement
  const existingFrameIds = new Set(nextLayer.frames.map((f) => f.id));
  const stageMembersFromNewStages = new Map<string, string[]>();
  for (const st of patch.addStages) {
    stageMembersFromNewStages.set(st.id, st.nodes);
  }

  let addedCount = 0;
  for (const item of patch.addNodes) {
    if (nodeById.has(item.node.id)) continue;
    const node = structuredClone(item.node);
    if (node.children && (node.children.nodes.length > 0 || (node.children.frames?.length ?? 0) > 0)) {
      node.children = await layoutGeneratedTree(node.children);
    }
    if (item.stageId && (existingFrameIds.has(item.stageId) || stageMembersFromNewStages.has(item.stageId))) {
      node.frameId = item.stageId;
    }
    const pref = computePreferredPosForAddedNode(
      nextLayer.nodes,
      nextLayer.frames,
      node.id,
      item.afterNodeId,
      node.frameId,
      patch
    );
    const placed = findNonOverlappingWorldPos(
      getVisiblePlacementNodes(nextLayer),
      pref.x,
      pref.y,
      estimateCardBox(node),
      28,
      22,
      collectPlacementObstacles(nextLayer, { targetFrameId: node.frameId })
    );
    node.x = placed.x;
    node.y = placed.y;
    nextLayer.nodes.push(node);
    nodeById.set(node.id, node);
    addedIds.push(node.id);
    touchedSet.add(node.id);
    addedCount += 1;
  }

  // 4. Add edges (deduplicated)
  for (const edge of patch.addEdges) {
    if (!nodeById.has(edge.from) || !nodeById.has(edge.to) || edge.from === edge.to) continue;
    const dup = nextLayer.edges.some(
      (e) => e.from === edge.from && e.to === edge.to && (e.label ?? "") === (edge.label ?? "")
    );
    if (!dup) {
      nextLayer.edges.push(edge);
    }
  }

  // 5. Create new stage frames & expand touched existing stage frames to enclose new nodes
  const childParentIds = new Set(patch.addStages.map((s) => s.parentFrameId).filter(Boolean));
  const stageParentMap = new Map<string, string | undefined>();
  for (const f of nextLayer.frames) stageParentMap.set(f.id, f.parentFrameId);
  const newStageIds = new Set(patch.addStages.map((s) => s.id));
  for (const st of patch.addStages) {
    const members = st.nodes
      .map((id) => nodeById.get(id))
      .filter((n): n is CardNode => Boolean(n));
    if (members.length === 0 && !childParentIds.has(st.id)) continue;
    for (const m of members) {
      if (!m.frameId) m.frameId = st.id;
    }
    let parentFrameId = st.parentFrameId;
    if (parentFrameId) {
      const parentExists = existingFrameIds.has(parentFrameId) || newStageIds.has(parentFrameId);
      const parentHasParent = Boolean(stageParentMap.get(parentFrameId));
      if (!parentExists || parentFrameId === st.id || parentHasParent) {
        parentFrameId = undefined;
      }
    }
    const baseFrame = {
      id: st.id,
      title: st.title,
      tint: st.tint || ("none" as const),
      ...(parentFrameId ? { parentFrameId } : {}),
      ...(st.collapsed ? { collapsed: true } : {}),
      x: members.length > 0 ? members[0].x - 28 : 0,
      y: members.length > 0 ? members[0].y - 44 : 0,
      w: 220,
      h: 120,
    };
    const frame = members.length > 0 ? expandFrameToContainNodes(baseFrame, members) : baseFrame;
    nextLayer.frames.push(frame);
    stageParentMap.set(frame.id, frame.parentFrameId);
  }

  pruneStaleNodeCollapsed(nextLayer);
  const postFoldHidden = resolveNodeFoldState(nextLayer).hiddenNodeIds;
  nextLayer.frames = nextLayer.frames.map((frame) => {
    if (frame.collapsed) return frame;
    const members = nextLayer.nodes.filter((n) => n.frameId === frame.id && !postFoldHidden.has(n.id));
    return expandFrameToContainNodes(frame, members);
  });

  return {
    nextLayer,
    touchedIds: Array.from(touchedSet),
    addedIds,
    updatedIds,
    addedCount,
    updatedCount,
  };
}
