import type { MutableRefObject } from "react";
import type { Board, ViewportState } from "../../shared/types.js";
import type { AIJobSnapshot } from "../../shared/contracts.js";
import { t } from "../../shared/i18n/index.js";
import { api, type BoardSourceRecord } from "../api/client.js";
import { applyAiPatchToLayer } from "../domain/aiPatchApply.js";
import { isUntitledBoardName, layoutGeneratedTree } from "../domain/aiLayout.js";
import {
  cloneBoard,
  collectPlacementObstacles,
  computeFitViewport,
  findNonOverlappingGroupOffset,
  resolveLayerChain,
  updateLayerAtPath,
} from "../domain/index.js";
import type { ToastOptions } from "./useSessionSync.js";

export interface AiPatchReviewState {
  boardId: string;
  targetPath: string[];
  beforeBoard: Board;
  job: AIJobSnapshot;
  summary: string;
  addedIds: string[];
  updatedIds: string[];
  addedCount: number;
  updatedCount: number;
}

export interface ApplyAiJobDeps {
  isMobile: boolean;
  boardRef: MutableRefObject<Board | null>;
  pathRef: MutableRefObject<string[]>;
  stageRef: React.RefObject<HTMLDivElement | null>;
  unmountedRef: MutableRefObject<boolean>;
  mutateBoard: (
    updater: (draft: Board) => Board,
    opts?: { recordHistory?: boolean; save?: boolean }
  ) => void;
  onStartPatchReview?: (review: AiPatchReviewState) => void;
  onSelectIds: (ids: Set<string>) => void;
  onViewportChange: (vp: ViewportState) => void;
  onSourcesUpdated?: (boardId: string, sources: BoardSourceRecord[]) => void;
  showToast: (text: string, opts?: ToastOptions) => void;
}

export function pathKey(path: string[]): string {
  return path.join("/");
}

export async function archiveJobSource(
  targetBoardId: string,
  job: AIJobSnapshot,
  title: string,
  summary: string | undefined,
  onSourcesUpdated?: (boardId: string, sources: BoardSourceRecord[]) => void
) {
  const content = job.sourcePrompt?.trim();
  if (!content) return;
  try {
    const res = await api.addBoardSource(targetBoardId, {
      mode: job.mode,
      title,
      content,
      summary,
      model: job.result?.model || job.model,
    });
    onSourcesUpdated?.(targetBoardId, res.sources ?? []);
  } catch {
    // Non-blocking: source archival failure must not fail canvas hydration
  }
}

export async function applyCompletedAiJob(
  job: AIJobSnapshot,
  deps: ApplyAiJobDeps
): Promise<"applied" | "mismatch" | "invalid"> {
  if (!job.result) return "invalid";
  const currentBoard = deps.boardRef.current;
  const targetBoardId = job.targetBoardId || currentBoard?.id || "";
  if (!currentBoard || !targetBoardId || currentBoard.id !== targetBoardId) {
    return "mismatch";
  }

  const targetPath = job.targetPath ?? [];
  const chain = resolveLayerChain(currentBoard, targetPath);
  if (chain.length - 1 !== targetPath.length) return "invalid";
  const targetLayer = chain[chain.length - 1]?.layer;
  if (!targetLayer) return "invalid";

  if (job.mode === "patch_layer" && job.result.patch) {
    const beforeBoard = cloneBoard(currentBoard);
    const applied = await applyAiPatchToLayer(targetLayer, job.result.patch);
    if (deps.unmountedRef.current || deps.boardRef.current?.id !== targetBoardId) {
      return "mismatch";
    }
    if (deps.onStartPatchReview) {
      deps.mutateBoard(
        (prev) =>
          updateLayerAtPath(prev, targetPath, (layer) => {
            layer.nodes = applied.nextLayer.nodes;
            layer.edges = applied.nextLayer.edges;
            layer.frames = applied.nextLayer.frames;
          }),
        { recordHistory: false, save: false }
      );
      deps.onSelectIds(new Set());
      deps.onStartPatchReview({
        boardId: targetBoardId,
        targetPath,
        beforeBoard,
        job,
        summary: job.result.patch.summary,
        addedIds: applied.addedIds,
        updatedIds: applied.updatedIds,
        addedCount: applied.addedCount,
        updatedCount: applied.updatedCount,
      });
      return "applied";
    }
    deps.mutateBoard((prev) =>
      updateLayerAtPath(prev, targetPath, (layer) => {
        layer.nodes = applied.nextLayer.nodes;
        layer.edges = applied.nextLayer.edges;
        layer.frames = applied.nextLayer.frames;
      })
    );
    if (applied.touchedIds.length > 0 && pathKey(deps.pathRef.current) === pathKey(targetPath)) {
      deps.onSelectIds(new Set(applied.touchedIds));
    }
    void api.ackAiJob(job.id).catch(() => undefined);
    void archiveJobSource(
      targetBoardId,
      job,
      t("ai.sourceMergeTitle"),
      job.result.patch.summary,
      deps.onSourcesUpdated
    );
    deps.showToast(
      t("toast.aiPatchSummary", {
        summary: job.result.patch.summary,
        added: applied.addedCount,
        updated: applied.updatedCount,
      }),
      { undo: true }
    );
    return "applied";
  }

  const laidOut = await layoutGeneratedTree(job.result.layer, job.result.stageMembers);
  if (deps.unmountedRef.current || deps.boardRef.current?.id !== targetBoardId) {
    return "mismatch";
  }

  const latestChain = resolveLayerChain(deps.boardRef.current, targetPath);
  const latestLayer = latestChain[latestChain.length - 1]?.layer;
  if (!latestLayer) return "invalid";

  let finalNodes = laidOut.nodes;
  let finalEdges = laidOut.edges;
  let finalFrames = laidOut.frames ?? [];
  const hadExisting = latestLayer.nodes.length > 0 || (latestLayer.frames?.length ?? 0) > 0;
  if (hadExisting) {
    const offset = findNonOverlappingGroupOffset(
      latestLayer.nodes,
      laidOut.nodes,
      0,
      0,
      28,
      24,
      collectPlacementObstacles(latestLayer),
      (laidOut.frames ?? []).map((f) => ({ x: f.x, y: f.y, w: f.w, h: f.h }))
    );
    finalNodes = [
      ...latestLayer.nodes,
      ...laidOut.nodes.map((n) => ({ ...n, x: n.x + offset.x, y: n.y + offset.y })),
    ];
    finalEdges = [...latestLayer.edges, ...laidOut.edges];
    finalFrames = [
      ...(latestLayer.frames ?? []),
      ...(laidOut.frames ?? []).map((f) => ({ ...f, x: f.x + offset.x, y: f.y + offset.y })),
    ];
  }

  const suggestedName = job.result.name?.trim() || "";
  deps.mutateBoard((prev) => {
    const next = updateLayerAtPath(prev, targetPath, (layer) => {
      layer.nodes = finalNodes;
      layer.edges = finalEdges;
      layer.frames = finalFrames;
    });
    if (job.mode === "board" && targetPath.length === 0 && suggestedName && isUntitledBoardName(next.name)) {
      next.name = suggestedName;
    }
    return next;
  });

  if (pathKey(deps.pathRef.current) === pathKey(targetPath)) {
    const rect = deps.stageRef.current?.getBoundingClientRect();
    const w = rect && rect.width > 0 ? rect.width : window.visualViewport?.width ?? window.innerWidth;
    const h = rect && rect.height > 0 ? rect.height : window.visualViewport?.height ?? window.innerHeight;
    deps.onViewportChange(
      computeFitViewport(
        finalNodes,
        w,
        h,
        targetPath.length > 0,
        finalFrames,
        deps.isMobile ? "readable" : "fit"
      )
    );
  }

  void api.ackAiJob(job.id).catch(() => undefined);
  const srcTitle =
    job.mode === "expand_node"
      ? t("ai.sourceExpandTitle")
      : suggestedName || t("ai.sourceBoardTitle");
  void archiveJobSource(
    targetBoardId,
    job,
    srcTitle,
    t("toast.aiGeneratedCards", { count: laidOut.nodes.length }),
    deps.onSourcesUpdated
  );
  deps.showToast(
    hadExisting
      ? t("toast.aiAppendedCards", { count: laidOut.nodes.length })
      : t("toast.aiGeneratedCards", { count: laidOut.nodes.length }),
    { undo: true }
  );
  return "applied";
}
