import { useCallback, useEffect, useRef, useState } from "react";
import type { Board } from "../../shared/types.js";
import { t } from "../../shared/i18n/index.js";
import { api, type BoardSourceRecord } from "../api/client.js";
import { saveOfflineBoard } from "../domain/index.js";
import { setBoardSilent } from "../store/useBoardStore.js";
import type { AiPatchReviewState } from "./aiJobApply.js";
import type { ToastOptions } from "./useSessionSync.js";

function pathKey(path: string[]): string {
  return path.join("/");
}

export interface UseAiPatchReviewParams {
  boardId: string | null;
  boardRef: React.MutableRefObject<Board | null>;
  pathRef: React.MutableRefObject<string[]>;
  mutateBoard: (
    updater: (draft: Board) => Board,
    opts?: { recordHistory?: boolean; save?: boolean }
  ) => void;
  onSelectIds: (ids: Set<string>) => void;
  onSourcesUpdated?: (boardId: string, sources: BoardSourceRecord[]) => void;
  showToast: (text: string, opts?: ToastOptions) => void;
}

export function useAiPatchReview({
  boardId,
  boardRef,
  pathRef,
  mutateBoard,
  onSelectIds,
  onSourcesUpdated,
  showToast,
}: UseAiPatchReviewParams) {
  const [patchReview, setPatchReview] = useState<AiPatchReviewState | null>(null);
  const patchReviewRef = useRef<AiPatchReviewState | null>(null);

  const startPatchReview = useCallback((review: AiPatchReviewState) => {
    patchReviewRef.current = review;
    setPatchReview(review);
  }, []);

  const acceptPatchReview = useCallback(() => {
    const rev = patchReviewRef.current;
    if (!rev) return;
    patchReviewRef.current = null;
    setPatchReview(null);
    const afterBoard = boardRef.current;
    if (afterBoard && afterBoard.id === rev.boardId) {
      boardRef.current = rev.beforeBoard;
      setBoardSilent(rev.beforeBoard);
      mutateBoard(() => afterBoard, { recordHistory: true, save: true });
      const touched = [...rev.addedIds, ...rev.updatedIds];
      if (touched.length > 0 && pathKey(pathRef.current) === pathKey(rev.targetPath)) {
        onSelectIds(new Set(touched));
      }
    }
    void api.ackAiJob(rev.job.id).catch(() => undefined);
    void import("./aiJobApply.js").then(({ archiveJobSource }) =>
      archiveJobSource(rev.boardId, rev.job, t("ai.sourceMergeTitle"), rev.summary, onSourcesUpdated)
    );
    showToast(
      t("toast.aiPatchSummary", {
        summary: rev.summary,
        added: rev.addedCount,
        updated: rev.updatedCount,
      }),
      { undo: true }
    );
  }, [boardRef, mutateBoard, onSelectIds, onSourcesUpdated, pathRef, showToast]);

  const rejectPatchReview = useCallback(() => {
    const rev = patchReviewRef.current;
    if (!rev) return;
    patchReviewRef.current = null;
    setPatchReview(null);
    const live = boardRef.current;
    if (live && live.id === rev.boardId) {
      const reconciled: Board = {
        ...rev.beforeBoard,
        rev: Math.max(rev.beforeBoard.rev ?? 0, live.rev ?? 0),
        updatedAt:
          (live.rev ?? 0) > (rev.beforeBoard.rev ?? 0) ? live.updatedAt : rev.beforeBoard.updatedAt,
      };
      boardRef.current = reconciled;
      setBoardSilent(reconciled);
      saveOfflineBoard(reconciled);
      onSelectIds(new Set());
    }
    void api.ackAiJob(rev.job.id).catch(() => undefined);
    showToast(t("toast.aiPatchDiscarded"));
  }, [boardRef, onSelectIds, showToast]);

  useEffect(() => {
    const rev = patchReviewRef.current;
    if (rev && boardId !== rev.boardId) {
      patchReviewRef.current = null;
      setPatchReview(null);
      saveOfflineBoard(rev.beforeBoard);
    }
  }, [boardId]);

  return { patchReview, patchReviewRef, startPatchReview, acceptPatchReview, rejectPatchReview };
}
