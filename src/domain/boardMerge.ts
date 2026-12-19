import type { Board, CanvasLayer, CardNode } from "../../shared/types.js";
import { migrateBoardToV2 } from "./layerGeometry.js";
import { cloneBoard } from "./layerTree.js";
import {
  cardLabel,
  dedupeBoardNodeIds,
  indexTreeNodes,
  mergeLayerEdges,
  mergeLayerFrames,
  mergeScalar,
  mergeSweptLogs,
  nodesDeepEqual,
  portalsEqual,
  posEqual,
  resolveConflictPref,
  summarizeNodePreview,
  type ConflictSideChoice,
  type MergeConflictItem,
  type MergeContext,
  type NodeLocation,
} from "./boardMergePrimitives.js";

export type { ConflictSideChoice, MergeConflictItem };

export interface BoardMergeResult {
  merged: Board;
  conflicts: MergeConflictItem[];
  remoteAppliedCount: number;
  localAppliedCount: number;
}

export interface ThreeWayMergeOptions {
  prefer?: ConflictSideChoice;
  choices?: Readonly<Record<string, ConflictSideChoice>>;
}

function resolveCrossLayerMoves(
  ctx: MergeContext,
  baseIdx: Map<string, NodeLocation>,
  localIdx: Map<string, NodeLocation>,
  remoteIdx: Map<string, NodeLocation>
): { skipAtPath: Map<string, Set<string>>; movedBaseLookup: Map<string, CardNode> } {
  const skipAtPath = new Map<string, Set<string>>();
  const movedBaseLookup = new Map<string, CardNode>();
  const markSkip = (pk: string, nodeId: string) => {
    let set = skipAtPath.get(pk);
    if (!set) {
      set = new Set();
      skipAtPath.set(pk, set);
    }
    set.add(nodeId);
  };

  for (const [id, bLoc] of baseIdx) {
    const lLoc = localIdx.get(id);
    const rLoc = remoteIdx.get(id);
    const lMoved = Boolean(lLoc && lLoc.pathKey !== bLoc.pathKey);
    const rMoved = Boolean(rLoc && rLoc.pathKey !== bLoc.pathKey);
    if (!lMoved && !rMoved) continue;

    const cKey = `node:${id}`;
    const pref = resolveConflictPref(ctx, cKey);
    if (lMoved && rMoved && lLoc && rLoc) {
      if (lLoc.pathKey === rLoc.pathKey) {
        movedBaseLookup.set(id, bLoc.node);
        continue;
      }
      ctx.conflicts.push({
        key: cKey,
        id,
        entity: "node",
        kind: "moved",
        title: cardLabel(lLoc.node),
        detail: "两端将该卡片移动到了不同的子画布",
        localPreview: summarizeNodePreview(lLoc.node),
        remotePreview: summarizeNodePreview(rLoc.node),
      });
      if (pref === "local") markSkip(rLoc.pathKey, id);
      else markSkip(lLoc.pathKey, id);
      continue;
    }

    if (lMoved && lLoc) {
      if (!rLoc) {
        ctx.conflicts.push({
          key: cKey,
          id,
          entity: "node",
          kind: "delete_edit",
          title: cardLabel(lLoc.node),
          detail: "本端移动了卡片，远端已删除该卡片",
          localPreview: summarizeNodePreview(lLoc.node),
          remotePreview: "（已删除）",
        });
        if (pref === "remote") markSkip(lLoc.pathKey, id);
      } else if (nodesDeepEqual(bLoc.node, rLoc.node)) {
        markSkip(bLoc.pathKey, id);
        ctx.localAppliedCount += 1;
      } else {
        ctx.conflicts.push({
          key: cKey,
          id,
          entity: "node",
          kind: "moved",
          title: cardLabel(lLoc.node),
          detail: "本端移动了卡片，同时远端修改了该卡片",
          localPreview: summarizeNodePreview(lLoc.node),
          remotePreview: summarizeNodePreview(rLoc.node),
        });
        if (pref === "local") markSkip(bLoc.pathKey, id);
        else markSkip(lLoc.pathKey, id);
      }
      continue;
    }

    if (rMoved && rLoc) {
      if (!lLoc) {
        ctx.conflicts.push({
          key: cKey,
          id,
          entity: "node",
          kind: "delete_edit",
          title: cardLabel(rLoc.node),
          detail: "远端移动了卡片，本端已删除该卡片",
          localPreview: "（已删除）",
          remotePreview: summarizeNodePreview(rLoc.node),
        });
        if (pref === "local") markSkip(rLoc.pathKey, id);
      } else if (nodesDeepEqual(bLoc.node, lLoc.node)) {
        markSkip(bLoc.pathKey, id);
        ctx.remoteAppliedCount += 1;
      } else {
        ctx.conflicts.push({
          key: cKey,
          id,
          entity: "node",
          kind: "moved",
          title: cardLabel(rLoc.node),
          detail: "远端移动了卡片，同时本端修改了该卡片",
          localPreview: summarizeNodePreview(lLoc.node),
          remotePreview: summarizeNodePreview(rLoc.node),
        });
        if (pref === "local") markSkip(rLoc.pathKey, id);
        else markSkip(bLoc.pathKey, id);
      }
    }
  }
  return { skipAtPath, movedBaseLookup };
}

/**
 * Recursive node/edge/frame-level 3-way merge for DeskFlow boards.
 * Disjoint edits merge cleanly with zero conflicts; concurrent edits to the same field
 * or edit-vs-delete operations are reported in `conflicts` while producing a valid candidate board.
 */
export function threeWayMergeBoard(
  baseInput: Board,
  localInput: Board,
  remoteInput: Board,
  opts: ThreeWayMergeOptions = {}
): BoardMergeResult {
  const ctx: MergeContext = {
    prefer: opts.prefer ?? "local",
    choices: opts.choices,
    conflicts: [],
    remoteAppliedCount: 0,
    localAppliedCount: 0,
  };
  const base = migrateBoardToV2(cloneBoard(baseInput));
  const local = migrateBoardToV2(cloneBoard(localInput));
  const remote = migrateBoardToV2(cloneBoard(remoteInput));

  const baseIdx = new Map<string, NodeLocation>();
  const localIdx = new Map<string, NodeLocation>();
  const remoteIdx = new Map<string, NodeLocation>();
  indexTreeNodes(base.root, [], baseIdx);
  indexTreeNodes(local.root, [], localIdx);
  indexTreeNodes(remote.root, [], remoteIdx);

  const { skipAtPath, movedBaseLookup } = resolveCrossLayerMoves(ctx, baseIdx, localIdx, remoteIdx);

  const mergeNodeFields = (b: CardNode, l: CardNode, r: CardNode, nextPath: string[]): CardNode => {
    const cKey = `node:${l.id}`;
    const pref = resolveConflictPref(ctx, cKey);
    const fieldConflicts: string[] = [];
    let touchedRemote = false;
    let touchedLocal = false;

    const content = mergeScalar(
      { html: b.html, title: b.title },
      { html: l.html, title: l.title },
      { html: r.html, title: r.title },
      pref,
      (x, y) => x.html === y.html && x.title === y.title
    );
    const pos = mergeScalar(
      { x: b.x, y: b.y },
      { x: l.x, y: l.y },
      { x: r.x, y: r.y },
      pref,
      (x, y) => posEqual(x.x, x.y, y.x, y.y)
    );
    const width = mergeScalar(
      b.w ?? 0,
      l.w ?? 0,
      r.w ?? 0,
      pref,
      (x, y) => Math.abs(x - y) <= 1
    );
    const height = mergeScalar(
      b.h ?? 0,
      l.h ?? 0,
      r.h ?? 0,
      pref,
      (x, y) => Math.abs(x - y) <= 1
    );
    const frameId = mergeScalar(b.frameId ?? "", l.frameId ?? "", r.frameId ?? "", pref);
    const weight = mergeScalar(b.weight, l.weight, r.weight, pref);
    const flow = mergeScalar(b.flow, l.flow, r.flow, pref);
    const done = mergeScalar(b.done, l.done, r.done, pref);
    const shape = mergeScalar(b.shape ?? "rect", l.shape ?? "rect", r.shape ?? "rect", pref);
    const deadline = mergeScalar(b.deadline ?? "", l.deadline ?? "", r.deadline ?? "", pref);
    const portal = mergeScalar(b.portal, l.portal, r.portal, pref, portalsEqual);

    const checks: Array<[string, { conflict: boolean; fromRemote: boolean; fromLocal: boolean }]> = [
      ["正文", content],
      ["位置", pos],
      ["宽度", width],
      ["高度", height],
      ["阶段分组", frameId],
      ["权重", weight],
      ["推进态", flow],
      ["完成态", done],
      ["形态", shape],
      ["截止日", deadline],
      ["跨盘关联", portal],
    ];
    for (const [label, res] of checks) {
      if (res.conflict) fieldConflicts.push(label);
      if (res.fromRemote) touchedRemote = true;
      if (res.fromLocal) touchedLocal = true;
    }

    if (fieldConflicts.length > 0) {
      ctx.conflicts.push({
        key: cKey,
        id: l.id,
        entity: "node",
        kind: "field",
        title: cardLabel(pref === "local" ? l : r),
        fields: fieldConflicts,
        detail: `两端同时修改了「${fieldConflicts.join("、")}」`,
        localPreview: summarizeNodePreview(l),
        remotePreview: summarizeNodePreview(r),
      });
    } else {
      if (touchedRemote) ctx.remoteAppliedCount += 1;
      if (touchedLocal) ctx.localAppliedCount += 1;
    }

    return {
      id: l.id,
      html: content.value.html,
      title: content.value.title,
      x: pos.value.x,
      y: pos.value.y,
      ...(width.value > 0 ? { w: Math.round(width.value) } : {}),
      ...(height.value > 0 ? { h: Math.round(height.value) } : {}),
      ...(frameId.value ? { frameId: frameId.value } : {}),
      weight: weight.value,
      flow: flow.value,
      done: done.value,
      ...(shape.value !== "rect" ? { shape: shape.value } : {}),
      ...(deadline.value ? { deadline: deadline.value } : {}),
      ...((l.createdAt ?? r.createdAt ?? b.createdAt)
        ? { createdAt: l.createdAt ?? r.createdAt ?? b.createdAt }
        : {}),
      ...(portal.value ? { portal: { ...portal.value } } : {}),
      children: mergeLayer(b.children, l.children, r.children, nextPath),
    };
  };

  const mergeLayer = (
    bLayer: CanvasLayer | undefined,
    lLayer: CanvasLayer | undefined,
    rLayer: CanvasLayer | undefined,
    path: string[]
  ): CanvasLayer => {
    const b: CanvasLayer = bLayer ?? { nodes: [], edges: [] };
    const l: CanvasLayer = lLayer ?? { nodes: [], edges: [] };
    const r: CanvasLayer = rLayer ?? { nodes: [], edges: [] };
    const skips = skipAtPath.get(path.join("/"));

    const bMap = new Map(b.nodes.map((n) => [n.id, n]));
    const lMap = new Map(l.nodes.map((n) => [n.id, n]));
    const rMap = new Map(r.nodes.map((n) => [n.id, n]));

    const orderedIds = [...l.nodes.map((n) => n.id)];
    for (const n of r.nodes) {
      if (!lMap.has(n.id)) orderedIds.push(n.id);
    }

    const mergedNodes: CardNode[] = [];
    for (const id of orderedIds) {
      if (skips?.has(id)) continue;
      const bn = bMap.get(id) ?? movedBaseLookup.get(id);
      const ln = lMap.get(id);
      const rn = rMap.get(id);

      const cKey = `node:${id}`;
      const pref = resolveConflictPref(ctx, cKey);
      if (ln && rn) {
        if (!bn) {
          if (!nodesDeepEqual(ln, rn)) {
            ctx.conflicts.push({
              key: cKey,
              id,
              entity: "node",
              kind: "field",
              title: cardLabel(ln),
              detail: "两端创建了同 ID 卡片",
              localPreview: summarizeNodePreview(ln),
              remotePreview: summarizeNodePreview(rn),
            });
          }
          mergedNodes.push(pref === "local" ? ln : rn);
        } else {
          mergedNodes.push(mergeNodeFields(bn, ln, rn, [...path, id]));
        }
      } else if (ln && !rn) {
        if (!bn) {
          ctx.localAppliedCount += 1;
          mergedNodes.push(ln);
        } else if (nodesDeepEqual(bn, ln)) {
          ctx.remoteAppliedCount += 1;
        } else {
          ctx.conflicts.push({
            key: cKey,
            id,
            entity: "node",
            kind: "delete_edit",
            title: cardLabel(ln),
            detail: "本端修改了卡片，远端已删除该卡片",
            localPreview: summarizeNodePreview(ln),
            remotePreview: "（已删除）",
          });
          if (pref === "local") mergedNodes.push(ln);
        }
      } else if (!ln && rn) {
        if (!bn) {
          ctx.remoteAppliedCount += 1;
          mergedNodes.push(rn);
        } else if (nodesDeepEqual(bn, rn)) {
          ctx.localAppliedCount += 1;
        } else {
          ctx.conflicts.push({
            key: cKey,
            id,
            entity: "node",
            kind: "delete_edit",
            title: cardLabel(rn),
            detail: "远端修改了卡片，本端已删除该卡片",
            localPreview: "（已删除）",
            remotePreview: summarizeNodePreview(rn),
          });
          if (pref === "remote") mergedNodes.push(rn);
        }
      }
    }

    const mergedFrames = mergeLayerFrames(ctx, b.frames, l.frames, r.frames);
    const validFrameIds = new Set((mergedFrames ?? []).map((f) => f.id));
    for (const n of mergedNodes) {
      if (n.frameId && !validFrameIds.has(n.frameId)) delete n.frameId;
    }
    const validNodeIds = new Set(mergedNodes.map((n) => n.id));
    const mergedEdges = mergeLayerEdges(ctx, b.edges, l.edges, r.edges, validNodeIds);

    return {
      nodes: mergedNodes,
      edges: mergedEdges,
      ...(mergedFrames ? { frames: mergedFrames } : {}),
      ...(l.viewport ? { viewport: l.viewport } : r.viewport ? { viewport: r.viewport } : {}),
    };
  };

  const nameKey = "board:name";
  const mergedName = mergeScalar(base.name, local.name, remote.name, resolveConflictPref(ctx, nameKey));
  if (mergedName.conflict) {
    ctx.conflicts.push({
      key: nameKey,
      id: remote.id,
      entity: "board",
      kind: "field",
      title: mergedName.value,
      fields: ["盘面名称"],
      detail: `两端同时修改了盘名（本端「${local.name}」vs 远端「${remote.name}」）`,
      localPreview: local.name,
      remotePreview: remote.name,
    });
  } else {
    if (mergedName.fromRemote) ctx.remoteAppliedCount += 1;
    if (mergedName.fromLocal) ctx.localAppliedCount += 1;
  }

  const archKey = "board:archived";
  const mergedArchived = mergeScalar(base.archived, local.archived, remote.archived, resolveConflictPref(ctx, archKey));
  if (mergedArchived.conflict) {
    ctx.conflicts.push({
      key: archKey,
      id: remote.id,
      entity: "board",
      kind: "field",
      title: mergedName.value,
      fields: ["归档状态"],
      detail: "两端同时修改了归档状态",
      localPreview: local.archived ? "已归档" : "活跃",
      remotePreview: remote.archived ? "已归档" : "活跃",
    });
  } else {
    if (mergedArchived.fromRemote) ctx.remoteAppliedCount += 1;
    if (mergedArchived.fromLocal) ctx.localAppliedCount += 1;
  }

  const mergedRoot = mergeLayer(base.root, local.root, remote.root, []);
  dedupeBoardNodeIds(mergedRoot, new Set());
  const sweptLog = mergeSweptLogs(local.sweptLog, remote.sweptLog);

  return {
    merged: {
      id: remote.id,
      name: mergedName.value,
      archived: mergedArchived.value,
      createdAt: remote.createdAt,
      updatedAt: remote.updatedAt,
      rev: remote.rev,
      schemaVersion: 2,
      ...(sweptLog ? { sweptLog } : {}),
      root: mergedRoot,
    },
    conflicts: ctx.conflicts,
    remoteAppliedCount: ctx.remoteAppliedCount,
    localAppliedCount: ctx.localAppliedCount,
  };
}
