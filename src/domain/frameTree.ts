import type { CanvasLayer, CardNode, FrameTint, StageFrame } from "../../shared/types.js";
import { resolveCardDeadlineView } from "../../shared/deadline.js";
import { htmlToPlainText } from "../../shared/markdown.js";
import { t } from "../../shared/i18n/index.js";
import { computeNestedRadar } from "./layerTree.js";
import type { CardBoxSize } from "./cardBox.js";

/** Hard ceiling for same-layer StageFrame nesting (depth 0 = outer zone, depth 1 = child stage). */
export const MAX_STAGE_FRAME_DEPTH = 2;

/** Low-saturation engineering tint rotation for newly created StageFrames (avoids drab gray default). */
export const AUTO_STAGE_FRAME_TINTS: readonly Exclude<FrameTint, "none">[] = [
  "sky",
  "mint",
  "lavender",
  "amber",
];

/** Pick a low-saturation engineering tint for a new StageFrame, avoiding repeating the previous frame's tint. */
export function pickAutoStageFrameTint(existingFrames: readonly StageFrame[] | undefined): Exclude<FrameTint, "none"> {
  const list = existingFrames ?? [];
  const lastTint = list.length > 0 ? list[list.length - 1].tint : undefined;
  const baseIdx = list.length % AUTO_STAGE_FRAME_TINTS.length;
  const candidate = AUTO_STAGE_FRAME_TINTS[baseIdx];
  if (candidate !== lastTint) return candidate;
  return AUTO_STAGE_FRAME_TINTS[(baseIdx + 1) % AUTO_STAGE_FRAME_TINTS.length];
}

/** Generate a neutral fallback title ("区域 N") without imposing sequential stage chronology. */
export function buildDefaultStageFrameTitle(existingFrames: readonly StageFrame[] | undefined): string {
  const existing = new Set((existingFrames ?? []).map((f) => f.title.trim()));
  let idx = (existingFrames?.length ?? 0) + 1;
  while (existing.has(t("common.zoneNumber", { n: idx }))) idx += 1;
  return t("common.zoneNumber", { n: idx });
}

/** Folded dossier dimensions (top-left anchored so chevron stays under cursor). */
export const FOLDED_FRAME_W = 224;
export const FOLDED_FRAME_H_COMPACT = 40;
export const FOLDED_FRAME_H_FULL = 66;

/** World-space threshold below which a StageFrame poster switches to compact floating pill at low zoom. */
export const COMPACT_POSTER_MIN_W = 240;
export const COMPACT_POSTER_MIN_H = 150;

export interface StageFrameRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface StageFrameStats {
  frameId: string;
  depth: number;
  childFrameCount: number;
  total: number;
  done: number;
  active: number;
  waiting: number;
  fuzzy: number;
  core: number;
  urgent: number;
  overdue: number;
  nestedSubCount: number;
  hasOptics: boolean;
  allDone: boolean;
  isEmpty: boolean;
  /** Up to 3 concise root/top undone card titles for plain-normal folded preview (Scheme A1) */
  previewTitles: string[];
  /** Up to 2 concise card titles across all members (including done) for untitled fallback labels */
  fallbackTitles: string[];
}

export function buildFrameMap(frames: readonly StageFrame[] | undefined): Map<string, StageFrame> {
  const map = new Map<string, StageFrame>();
  if (!frames) return map;
  for (const f of frames) map.set(f.id, f);
  return map;
}

/** 0-based nesting depth of `frameId` (0 = root frame, 1 = child frame). Cycle-safe. */
export function getFrameDepth(frameId: string, frameById: ReadonlyMap<string, StageFrame>): number {
  let depth = 0;
  let cur = frameById.get(frameId);
  const seen = new Set<string>([frameId]);
  while (cur?.parentFrameId) {
    if (seen.has(cur.parentFrameId)) break;
    const parent = frameById.get(cur.parentFrameId);
    if (!parent) break;
    seen.add(parent.id);
    depth += 1;
    cur = parent;
    if (depth >= MAX_STAGE_FRAME_DEPTH + 2) break;
  }
  return depth;
}

/** Ancestor frame IDs ordered from immediate parent up to root frame. */
export function getFrameAncestors(frameId: string, frameById: ReadonlyMap<string, StageFrame>): string[] {
  const out: string[] = [];
  let cur = frameById.get(frameId);
  const seen = new Set<string>([frameId]);
  while (cur?.parentFrameId) {
    if (seen.has(cur.parentFrameId)) break;
    const parent = frameById.get(cur.parentFrameId);
    if (!parent) break;
    seen.add(parent.id);
    out.push(parent.id);
    cur = parent;
  }
  return out;
}

export function getRootFrameId(frameId: string, frameById: ReadonlyMap<string, StageFrame>): string {
  const ancestors = getFrameAncestors(frameId, frameById);
  return ancestors.length > 0 ? ancestors[ancestors.length - 1] : frameId;
}

export function getChildFrameIds(parentId: string, frames: readonly StageFrame[] | undefined): string[] {
  if (!frames || frames.length === 0) return [];
  const out: string[] = [];
  for (const f of frames) {
    if (f.parentFrameId === parentId) out.push(f.id);
  }
  return out;
}

/** All descendant frame IDs under `frameId` (excluding `frameId` itself). */
export function getFrameDescendantIds(frameId: string, frames: readonly StageFrame[] | undefined): string[] {
  if (!frames || frames.length === 0) return [];
  const out: string[] = [];
  const queue = [frameId];
  const seen = new Set<string>([frameId]);
  while (queue.length > 0) {
    const cur = queue.shift()!;
    for (const f of frames) {
      if (f.parentFrameId === cur && !seen.has(f.id)) {
        seen.add(f.id);
        out.push(f.id);
        queue.push(f.id);
      }
    }
  }
  return out;
}

export function getFrameSubtreeFrameIds(frameId: string, frames: readonly StageFrame[] | undefined): Set<string> {
  return new Set([frameId, ...getFrameDescendantIds(frameId, frames)]);
}

/** Collect every card node belonging directly to `frameId` or any of its descendant frames. */
export function getFrameSubtreeNodes(layer: CanvasLayer, frameId: string): CardNode[] {
  const subtree = getFrameSubtreeFrameIds(frameId, layer.frames);
  return layer.nodes.filter((n) => Boolean(n.frameId && subtree.has(n.frameId)));
}

/** Subtree height below `frameId` (0 = leaf frame with no child frames, 1 = has direct child frames). */
export function getFrameSubtreeHeight(frameId: string, frames: readonly StageFrame[] | undefined): number {
  const children = getChildFrameIds(frameId, frames);
  if (children.length === 0) return 0;
  let maxH = 0;
  for (const cid of children) {
    const h = 1 + getFrameSubtreeHeight(cid, frames);
    if (h > maxH) maxH = h;
  }
  return maxH;
}

/** Validate whether `childId` can be nested under `nextParentId` without cycles or exceeding MAX_STAGE_FRAME_DEPTH. */
export function canNestStageFrame(
  frames: readonly StageFrame[] | undefined,
  childId: string,
  nextParentId: string | undefined
): boolean {
  if (!nextParentId) return true;
  if (childId === nextParentId) return false;
  const frameById = buildFrameMap(frames);
  if (!frameById.has(childId) || !frameById.has(nextParentId)) return false;
  // Prevent cycles: nextParentId cannot be inside childId's subtree
  const childDesc = new Set(getFrameDescendantIds(childId, frames));
  if (childDesc.has(nextParentId)) return false;
  const parentDepth = getFrameDepth(nextParentId, frameById);
  const childHeight = getFrameSubtreeHeight(childId, frames);
  return parentDepth + 1 + childHeight < MAX_STAGE_FRAME_DEPTH;
}

/** Repair dangling, cyclic, or over-depth `parentFrameId` links in-place (mirrors Go model.sanitizeStageFrameHierarchy). */
export function sanitizeStageFrameHierarchy(frames: StageFrame[] | undefined): void {
  if (!frames || frames.length === 0) return;
  const frameById = buildFrameMap(frames);
  for (const f of frames) {
    if (!f.parentFrameId) continue;
    if (f.parentFrameId === f.id || !frameById.has(f.parentFrameId)) {
      delete f.parentFrameId;
      continue;
    }
    const seen = new Set<string>([f.id]);
    let cur: string | undefined = f.parentFrameId;
    let levels = 1;
    let valid = true;
    while (cur) {
      if (seen.has(cur)) {
        valid = false;
        break;
      }
      seen.add(cur);
      levels += 1;
      if (levels > MAX_STAGE_FRAME_DEPTH) {
        valid = false;
        break;
      }
      cur = frameById.get(cur)?.parentFrameId;
    }
    if (!valid) delete f.parentFrameId;
  }
}

/** Sort frames parent-before-child (ascending depth) so z-order & hit-testing always stack inner stages above outer zones. */
export function sortFramesParentFirst(frames: readonly StageFrame[] | undefined): StageFrame[] {
  if (!frames || frames.length <= 1) return frames ? [...frames] : [];
  const frameById = buildFrameMap(frames);
  return frames
    .map((f, idx) => ({ f, idx, depth: getFrameDepth(f.id, frameById) }))
    .sort((a, b) => a.depth - b.depth || a.idx - b.idx)
    .map((item) => item.f);
}

/** Return the outermost collapsed frame in `[frameId, ...ancestors]` or null if none collapsed. */
export function getOutermostCollapsedFrameId(
  frameId: string | undefined,
  frameById: ReadonlyMap<string, StageFrame>
): string | null {
  if (!frameId) return null;
  const self = frameById.get(frameId);
  if (!self) return null;
  const chain = [frameId, ...getFrameAncestors(frameId, frameById)];
  let hit: string | null = null;
  for (const id of chain) {
    if (frameById.get(id)?.collapsed) hit = id;
  }
  return hit;
}

/** True if any strict ancestor of `frameId` is manually collapsed. */
export function isFrameHiddenByAncestor(
  frameId: string,
  frameById: ReadonlyMap<string, StageFrame>
): boolean {
  for (const aid of getFrameAncestors(frameId, frameById)) {
    if (frameById.get(aid)?.collapsed) return true;
  }
  return false;
}

/** True if `node` is hidden inside any manually collapsed frame (its own frame or any ancestor frame). */
export function isNodeHiddenByCollapsedFrame(
  node: CardNode,
  frameById: ReadonlyMap<string, StageFrame>
): boolean {
  return getOutermostCollapsedFrameId(node.frameId, frameById) !== null;
}

/** Return frame IDs (from outermost to innermost) that must be unfolded to reveal `nodeId`. */
export function getCollapsedAncestorsForNode(layer: CanvasLayer, nodeId: string): string[] {
  const node = layer.nodes.find((n) => n.id === nodeId);
  if (!node?.frameId) return [];
  const frameById = buildFrameMap(layer.frames);
  const chain = [node.frameId, ...getFrameAncestors(node.frameId, frameById)].reverse();
  return chain.filter((id) => Boolean(frameById.get(id)?.collapsed));
}

function conciseNodeTitle(node: CardNode): string {
  const raw = (node.title || htmlToPlainText(node.html) || "").trim();
  if (!raw) return "";
  const firstLine = raw.split("\n")[0]?.trim() ?? "";
  return firstLine.length > 20 ? `${firstLine.slice(0, 20)}…` : firstLine;
}

/** Compute recursive optical & preview summary for a StageFrame (including descendant frames & nested sub-canvas counts). */
export function computeStageFrameStats(
  layer: CanvasLayer,
  frameId: string,
  todayDate: Date = new Date()
): StageFrameStats {
  const frameById = buildFrameMap(layer.frames);
  const depth = getFrameDepth(frameId, frameById);
  const childFrameCount = getChildFrameIds(frameId, layer.frames).length;
  const members = getFrameSubtreeNodes(layer, frameId);

  let done = 0;
  let active = 0;
  let waiting = 0;
  let fuzzy = 0;
  let core = 0;
  let urgent = 0;
  let overdue = 0;
  let nestedSubCount = 0;

  for (const n of members) {
    if (n.done) {
      done += 1;
    } else if (!n.portal) {
      if (n.weight === 1) core += 1;
      if (n.flow === "active") active += 1;
      if (n.flow === "waiting") waiting += 1;
      if (n.flow === "fuzzy") fuzzy += 1;
      const due = resolveCardDeadlineView(n.deadline, false, todayDate);
      if (due?.urgency === "overdue") overdue += 1;
      else if (due?.urgency === "urgent") urgent += 1;
    }
    if (n.children && n.children.nodes.length > 0) {
      const sub = computeNestedRadar(n.children);
      nestedSubCount += sub.active;
      if (!n.done) {
        if (sub.waiting > 0) waiting += sub.waiting;
        if (sub.urgent > 0) urgent += sub.urgent;
      }
    }
  }

  const total = members.length;
  const hasOptics = waiting > 0 || active > 0 || fuzzy > 0 || core > 0 || urgent > 0 || overdue > 0;
  const allDone = total > 0 && done === total;
  const isEmpty = total === 0 && childFrameCount === 0;

  // Scheme A1 fallback preview: prefer root/upstream undone cards in subtree, ordered top-left
  const memberIds = new Set(members.map((m) => m.id));
  const inDeg = new Map<string, number>();
  for (const e of layer.edges) {
    if (memberIds.has(e.from) && memberIds.has(e.to)) {
      inDeg.set(e.to, (inDeg.get(e.to) ?? 0) + 1);
    }
  }
  const previewCandidates = members
    .filter((m) => !m.done)
    .sort((a, b) => (inDeg.get(a.id) ?? 0) - (inDeg.get(b.id) ?? 0) || a.y - b.y || a.x - b.x);
  const previewTitles: string[] = [];
  for (const c of previewCandidates) {
    const t = conciseNodeTitle(c);
    if (t) previewTitles.push(t);
    if (previewTitles.length >= 3) break;
  }
  const fallbackTitles = previewTitles.slice(0, 2);
  if (fallbackTitles.length === 0 && members.length > 0) {
    const allSorted = [...members].sort(
      (a, b) => (inDeg.get(a.id) ?? 0) - (inDeg.get(b.id) ?? 0) || a.y - b.y || a.x - b.x
    );
    for (const c of allSorted) {
      const t = conciseNodeTitle(c);
      if (t) fallbackTitles.push(t);
      if (fallbackTitles.length >= 2) break;
    }
  }

  return {
    frameId,
    depth,
    childFrameCount,
    total,
    done,
    active,
    waiting,
    fuzzy,
    core,
    urgent,
    overdue,
    nestedSubCount,
    hasOptics,
    allDone,
    isEmpty,
    previewTitles,
    fallbackTitles,
  };
}

/** Resolve display label for a StageFrame: explicit title, or concise first-card summary when untitled. */
export function resolveStageFrameDisplayTitle(
  frame: { title?: string },
  stats: Pick<StageFrameStats, "previewTitles" | "fallbackTitles" | "childFrameCount">
): { text: string; isFallback: boolean } {
  const explicit = frame.title?.trim();
  if (explicit) return { text: explicit, isFallback: false };
  const sample = stats.previewTitles.length > 0 ? stats.previewTitles.slice(0, 2) : stats.fallbackTitles.slice(0, 2);
  if (sample.length > 0) return { text: sample.join(" · "), isFallback: true };
  if (stats.childFrameCount > 0) return { text: t("common.subZonesCount", { count: stats.childFrameCount }), isFallback: true };
  return { text: t("common.emptyGroup"), isFallback: true };
}

/** Concise fallback label from direct member cards for outlines/lists when a StageFrame is untitled. */
export function summarizeUntitledStageFrame(
  frame: { title?: string },
  members: readonly CardNode[]
): string {
  const explicit = frame.title?.trim();
  if (explicit) return explicit;
  const active = members.filter((m) => !m.done);
  const pool = active.length > 0 ? active : members;
  const titles: string[] = [];
  for (const n of pool) {
    const t = conciseNodeTitle(n);
    if (t) titles.push(t);
    if (titles.length >= 2) break;
  }
  return titles.length > 0 ? titles.join(" · ") : t("common.unnamedGroup");
}

/** Compute deterministic top-left anchored size for a manually folded StageFrame (Scheme A1). */
export function computeFoldedFrameSize(stats: StageFrameStats, untitled = false): CardBoxSize {
  if (stats.isEmpty || stats.allDone) {
    return { w: FOLDED_FRAME_W, h: FOLDED_FRAME_H_COMPACT };
  }
  if (stats.hasOptics || stats.childFrameCount > 0) {
    return { w: FOLDED_FRAME_W, h: FOLDED_FRAME_H_FULL };
  }
  if (!untitled && stats.previewTitles.length > 0) {
    return { w: FOLDED_FRAME_W, h: FOLDED_FRAME_H_FULL };
  }
  return { w: FOLDED_FRAME_W, h: FOLDED_FRAME_H_COMPACT };
}
