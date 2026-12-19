import type {
  Board,
  CanvasLayer,
  CardNode,
  FlowState,
  FrameTint,
  Weight,
} from "../../shared/types.js";
import { resolveCardDeadlineView, type DeadlineUrgency } from "../../shared/deadline.js";
import { t } from "../../shared/i18n/index.js";
import { estimateCardBox } from "./cardBox.js";
import { summarizeUntitledStageFrame } from "./frameTree.js";
import {
  buildForestForSubset,
  collectLayerDoneItems,
  countActiveInLayer,
  makeOutlineCardKey,
  MAX_OUTLINE_DEPTH,
  outlineCardLabel,
  sortFramesSpatial,
  type BoardOutlineDoneItem,
  type BoardOutlineRef,
  type ForestItem,
} from "./boardOutlineForest.js";

export { makeOutlineCardKey };
export type { BoardOutlineDoneItem, BoardOutlineRef };

export type OutlineRowKind = "stage" | "card";
export type OutlineOrigin = "stage" | "root" | "edge" | "subcanvas";
export type OutlinePresetId = "stages" | "skeleton" | "two" | "all";
export type RightPanelMode = "outline" | "board" | "workspace";

export interface BoardOutlineRow {
  id: string;
  kind: OutlineRowKind;
  origin: OutlineOrigin;
  depth: number;
  parentRowId: string | null;
  ancestorRowIds: string[];
  path: string[];
  title: string;
  hasChildren: boolean;
  descendantCardCount: number;
  frameId?: string;
  tint?: FrameTint;
  stageCardCount?: number;
  nodeId?: string;
  weight?: Weight;
  flow?: FlowState;
  done?: boolean;
  deadlineText?: string;
  deadlineUrgency?: DeadlineUrgency;
  hasSubCanvas?: boolean;
  subCanvasActiveCount?: number;
  edgeLabel?: string;
  edgeDashed?: boolean;
  extraUpstream?: BoardOutlineRef[];
}

export interface BoardOutlinePreset {
  id: OutlinePresetId;
  label: string;
  maxOpenDepth: number;
}

export interface BoardOutlineSummary {
  totalActive: number;
  totalDone: number;
  stageCount: number;
  nestedActiveCount: number;
  coreCount: number;
  fuzzyCount: number;
}

export interface BoardOutlineModel {
  rows: BoardOutlineRow[];
  doneItems: BoardOutlineDoneItem[];
  summary: BoardOutlineSummary;
  hasRootStages: boolean;
  maxDepth: number;
  presets: BoardOutlinePreset[];
  rowByCardKey: Map<string, BoardOutlineRow>;
  subCanvasOwnerByPathKey: Map<string, BoardOutlineRow>;
}

interface LayerContext {
  rows: BoardOutlineRow[];
  doneItems: BoardOutlineDoneItem[];
  summary: BoardOutlineSummary;
  now: Date;
}

function pushDoneSubtree(
  node: CardNode,
  path: string[],
  trail: string[],
  layerDepth: number,
  ctx: LayerContext
): void {
  const label = outlineCardLabel(node);
  if (node.done) {
    ctx.doneItems.push({
      id: `done:${makeOutlineCardKey(path, node.id)}`,
      nodeId: node.id,
      path: [...path],
      trail: [...trail],
      title: label,
      weight: node.weight,
    });
  }
  if (node.children.nodes.length > 0) {
    collectLayerDoneItems(
      node.children,
      [...path, node.id],
      [...trail, label],
      ctx.doneItems,
      layerDepth + 1
    );
  }
}

function emitLayer(
  layer: CanvasLayer,
  path: string[],
  trail: string[],
  depth: number,
  parentRowId: string | null,
  ancestorRowIds: string[],
  defaultOrigin: "root" | "subcanvas",
  layerDepth: number,
  ctx: LayerContext
): number {
  if (layerDepth >= MAX_OUTLINE_DEPTH) return 0;
  const pathKey = path.join("/");
  const allNodesMap = new Map(layer.nodes.map((n) => [n.id, n]));
  const subActiveMemo = new Map<string, boolean>();
  const subActiveCountMemo = new Map<string, number>();
  for (const n of layer.nodes) {
    const activeCount = n.children.nodes.length > 0 ? countActiveInLayer(n.children, layerDepth + 1) : 0;
    subActiveCountMemo.set(n.id, activeCount);
    subActiveMemo.set(n.id, activeCount > 0);
  }

  const emitForestItem = (
    item: ForestItem,
    rowDepth: number,
    curParentRowId: string | null,
    curAncestors: string[],
    origin: "root" | "edge" | "subcanvas"
  ): number => {
    const n = item.node;
    const label = outlineCardLabel(n);
    const rowId = `card:${makeOutlineCardKey(path, n.id)}`;
    const due = resolveCardDeadlineView(n.deadline, n.done, ctx.now);
    const subCount = subActiveCountMemo.get(n.id) ?? 0;

    if (!n.done) {
      ctx.summary.totalActive += 1;
      if (path.length > 0) ctx.summary.nestedActiveCount += 1;
      if (n.weight === 1) ctx.summary.coreCount += 1;
      if (n.flow === "fuzzy") ctx.summary.fuzzyCount += 1;
    }

    const row: BoardOutlineRow = {
      id: rowId,
      kind: "card",
      origin,
      depth: rowDepth,
      parentRowId: curParentRowId,
      ancestorRowIds: curAncestors,
      path: [...path],
      title: label,
      hasChildren: false,
      descendantCardCount: 0,
      nodeId: n.id,
      weight: n.weight,
      flow: n.flow,
      done: n.done,
      deadlineText: due?.text,
      deadlineUrgency: due?.urgency,
      hasSubCanvas: n.children.nodes.length > 0,
      subCanvasActiveCount: subCount,
      edgeLabel: item.primaryEdge?.label,
      edgeDashed: item.primaryEdge?.dashed,
      extraUpstream: item.extraUpstream.length > 0 ? item.extraUpstream : undefined,
    };
    ctx.rows.push(row);

    const nextAncestors = [...curAncestors, rowId];
    let descendantCards = 0;

    if (n.children.nodes.length > 0) {
      if (subCount > 0) {
        descendantCards += emitLayer(
          n.children,
          [...path, n.id],
          [...trail, label],
          rowDepth + 1,
          rowId,
          nextAncestors,
          "subcanvas",
          layerDepth + 1,
          ctx
        );
      } else {
        collectLayerDoneItems(n.children, [...path, n.id], [...trail, label], ctx.doneItems, layerDepth + 1);
      }
    }

    for (const child of item.edgeChildren) {
      descendantCards += emitForestItem(child, rowDepth + 1, rowId, nextAncestors, "edge");
    }

    row.descendantCardCount = descendantCards;
    row.hasChildren = descendantCards > 0;
    return 1 + descendantCards;
  };

  const emitSubset = (
    subset: CardNode[],
    subsetDepth: number,
    curParentRowId: string | null,
    curAncestors: string[],
    groupTrail: string[],
    rootOrigin: "root" | "subcanvas"
  ): number => {
    const { roots, fullyDone } = buildForestForSubset(subset, allNodesMap, layer.edges, subActiveMemo);
    for (const doneNode of fullyDone) {
      pushDoneSubtree(doneNode, path, groupTrail, layerDepth, ctx);
    }
    let count = 0;
    for (const rootItem of roots) {
      count += emitForestItem(rootItem, subsetDepth, curParentRowId, curAncestors, rootOrigin);
    }
    return count;
  };

  const frames = sortFramesSpatial(layer.frames ?? []);
  if (frames.length === 0) {
    return emitSubset(layer.nodes, depth, parentRowId, ancestorRowIds, trail, defaultOrigin);
  }

  const validFrameIds = new Set(frames.map((f) => f.id));
  const byFrame = new Map<string, CardNode[]>();
  for (const f of frames) byFrame.set(f.id, []);
  const hasAnyExplicitFrameId = layer.nodes.some((n) => Boolean(n.frameId && validFrameIds.has(n.frameId)));
  const unframed: CardNode[] = [];
  for (const n of layer.nodes) {
    if (n.frameId && validFrameIds.has(n.frameId)) {
      byFrame.get(n.frameId)!.push(n);
      continue;
    }
    if (!hasAnyExplicitFrameId) {
      const box = estimateCardBox(n);
      const cx = n.x + box.w / 2;
      const cy = n.y + box.h / 2;
      const spatialHit = frames.find(
        (f) => cx >= f.x && cx <= f.x + f.w && cy >= f.y && cy <= f.y + f.h
      );
      if (spatialHit) {
        byFrame.get(spatialHit.id)!.push(n);
        continue;
      }
    }
    unframed.push(n);
  }

  const childFramesByParent = new Map<string, typeof frames>();
  const rootFrames: typeof frames = [];
  for (const frame of frames) {
    if (frame.parentFrameId && validFrameIds.has(frame.parentFrameId)) {
      const list = childFramesByParent.get(frame.parentFrameId);
      if (list) list.push(frame);
      else childFramesByParent.set(frame.parentFrameId, [frame]);
    } else {
      rootFrames.push(frame);
    }
  }

  let totalEmitted = 0;
  const emitStageFrame = (
    frame: (typeof frames)[number],
    curDepth: number,
    curParentRowId: string | null,
    curAncestors: string[],
    curTrail: string[]
  ): number => {
    const members = byFrame.get(frame.id) ?? [];
    const childFrames = childFramesByParent.get(frame.id) ?? [];
    const stageTitle = summarizeUntitledStageFrame(frame, members);
    const hasActiveDirect = members.some((n) => !n.done || subActiveMemo.get(n.id));
    if (path.length > 0 && !hasActiveDirect && childFrames.length === 0) {
      for (const m of members) {
        pushDoneSubtree(m, path, [...curTrail, stageTitle], layerDepth, ctx);
      }
      return 0;
    }

    const stageRowId = `stage:${pathKey}:${frame.id}`;
    if (path.length === 0 && curDepth === depth) ctx.summary.stageCount += 1;
    const stageRow: BoardOutlineRow = {
      id: stageRowId,
      kind: "stage",
      origin: "stage",
      depth: curDepth,
      parentRowId: curParentRowId,
      ancestorRowIds: curAncestors,
      path: [...path],
      title: stageTitle,
      hasChildren: false,
      descendantCardCount: 0,
      frameId: frame.id,
      tint: frame.tint ?? "none",
      stageCardCount: 0,
    };
    ctx.rows.push(stageRow);
    const nextAncestors = [...curAncestors, stageRowId];
    const nextTrail = [...curTrail, stageTitle];
    let emitted = 0;
    for (const cf of childFrames) {
      emitted += emitStageFrame(cf, curDepth + 1, stageRowId, nextAncestors, nextTrail);
    }
    emitted += emitSubset(members, curDepth + 1, stageRowId, nextAncestors, nextTrail, defaultOrigin);
    stageRow.descendantCardCount = emitted;
    stageRow.stageCardCount = emitted;
    stageRow.hasChildren = emitted > 0 || childFrames.length > 0;
    return emitted;
  };

  for (const frame of rootFrames) {
    totalEmitted += emitStageFrame(frame, depth, parentRowId, ancestorRowIds, trail);
  }

  if (unframed.length > 0) {
    const hasActiveUnframed = unframed.some((n) => !n.done || subActiveMemo.get(n.id));
    if (hasActiveUnframed) {
      const freeRowId = `unframed:${pathKey}`;
      const freeRow: BoardOutlineRow = {
        id: freeRowId,
        kind: "stage",
        origin: "stage",
        depth,
        parentRowId,
        ancestorRowIds,
        path: [...path],
        title: t("outline.freeCanvas"),
        hasChildren: false,
        descendantCardCount: 0,
        tint: "none",
        stageCardCount: 0,
      };
      ctx.rows.push(freeRow);
      const emitted = emitSubset(
        unframed,
        depth + 1,
        freeRowId,
        [...ancestorRowIds, freeRowId],
        trail,
        defaultOrigin
      );
      freeRow.descendantCardCount = emitted;
      freeRow.stageCardCount = emitted;
      freeRow.hasChildren = emitted > 0;
      totalEmitted += emitted;
    } else {
      emitSubset(unframed, depth, parentRowId, ancestorRowIds, trail, defaultOrigin);
    }
  }

  return totalEmitted;
}

export function computeCollapsedIdsForDepth(
  rows: readonly BoardOutlineRow[],
  maxOpenDepth: number
): Set<string> {
  const collapsed = new Set<string>();
  if (!Number.isFinite(maxOpenDepth)) return collapsed;
  for (const row of rows) {
    if (row.hasChildren && row.depth >= maxOpenDepth) {
      collapsed.add(row.id);
    }
  }
  return collapsed;
}

function buildPresets(rows: readonly BoardOutlineRow[], hasRootStages: boolean): BoardOutlinePreset[] {
  const collapsible = rows.filter((r) => r.hasChildren);
  if (collapsible.length === 0) return [];
  const maxCollapsibleDepth = collapsible.reduce((m, r) => Math.max(m, r.depth), 0);

  if (hasRootStages) {
    const presets: BoardOutlinePreset[] = [{ id: "stages", label: t("outline.presetStages"), maxOpenDepth: 0 }];
    if (maxCollapsibleDepth >= 1) presets.push({ id: "skeleton", label: t("outline.presetSkeleton"), maxOpenDepth: 1 });
    presets.push({ id: "all", label: t("outline.presetAll"), maxOpenDepth: Infinity });
    return presets;
  }

  const presets: BoardOutlinePreset[] = [{ id: "skeleton", label: t("outline.presetSkeleton"), maxOpenDepth: 0 }];
  if (maxCollapsibleDepth >= 1) presets.push({ id: "two", label: t("outline.presetTwo"), maxOpenDepth: 1 });
  presets.push({ id: "all", label: t("outline.presetAll"), maxOpenDepth: Infinity });
  return presets;
}

export function buildBoardOutline(board: Board, now: Date = new Date()): BoardOutlineModel {
  const ctx: LayerContext = {
    rows: [],
    doneItems: [],
    summary: {
      totalActive: 0,
      totalDone: 0,
      stageCount: 0,
      nestedActiveCount: 0,
      coreCount: 0,
      fuzzyCount: 0,
    },
    now,
  };

  emitLayer(board.root, [], [], 0, null, [], "root", 0, ctx);

  const seenDone = new Set<string>();
  const doneItems = ctx.doneItems.filter((item) => {
    if (seenDone.has(item.id)) return false;
    seenDone.add(item.id);
    return true;
  });

  const hasRootStages = (board.root.frames?.length ?? 0) > 0;
  let maxDepth = 0;
  const rowByCardKey = new Map<string, BoardOutlineRow>();
  const subCanvasOwnerByPathKey = new Map<string, BoardOutlineRow>();

  for (const row of ctx.rows) {
    if (row.depth > maxDepth) maxDepth = row.depth;
    if (row.kind === "card" && row.nodeId) {
      rowByCardKey.set(makeOutlineCardKey(row.path, row.nodeId), row);
      if (row.hasSubCanvas) {
        subCanvasOwnerByPathKey.set([...row.path, row.nodeId].join("/"), row);
      }
    }
  }

  const presets = buildPresets(ctx.rows, hasRootStages);
  return {
    rows: ctx.rows,
    doneItems,
    summary: { ...ctx.summary, totalDone: doneItems.length },
    hasRootStages,
    maxDepth,
    presets,
    rowByCardKey,
    subCanvasOwnerByPathKey,
  };
}

export function filterVisibleOutlineRows(
  rows: readonly BoardOutlineRow[],
  collapsedIds: ReadonlySet<string>
): BoardOutlineRow[] {
  if (collapsedIds.size === 0) return [...rows];
  return rows.filter((row) => !row.ancestorRowIds.some((aid) => collapsedIds.has(aid)));
}

function sameStringSet(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  if (a.size !== b.size) return false;
  for (const item of a) {
    if (!b.has(item)) return false;
  }
  return true;
}

export function resolveActiveOutlinePreset(
  model: BoardOutlineModel,
  collapsedIds: ReadonlySet<string>
): OutlinePresetId | null {
  for (const preset of model.presets) {
    const expected = computeCollapsedIdsForDepth(model.rows, preset.maxOpenDepth);
    if (sameStringSet(collapsedIds, expected)) return preset.id;
  }
  return null;
}

export function computeInitialOutlineCollapsed(model: BoardOutlineModel): Set<string> {
  if (model.summary.totalActive <= 14) return new Set();
  const skeleton = model.presets.find((p) => p.id === "skeleton");
  if (skeleton) return computeCollapsedIdsForDepth(model.rows, skeleton.maxOpenDepth);
  return new Set();
}
