import { useEffect, useRef } from "react";
import type { Board } from "../../shared/types.js";
import { extractTitleFromHtml, htmlToPlainText } from "../../shared/markdown.js";
import { t } from "../../shared/i18n/index.js";
import { resolveLayerChain, updateLayerAtPath } from "../domain/index.js";
import {
  clearEditDraft,
  loadEditDraftForBoard,
  setActiveEditDraftContext,
} from "../editor/editDraftStorage.js";
import type { ToastOptions } from "./useSessionSync.js";

export interface UseEditDraftRecoveryParams {
  ready: boolean;
  board: Board | null;
  path: string[];
  editingId: string | null;
  setPath: React.Dispatch<React.SetStateAction<string[]>>;
  mutateBoard: (
    updater: (draft: Board) => Board,
    opts?: { recordHistory?: boolean; save?: boolean }
  ) => void;
  onSelectNode: (nodeId: string) => void;
  showToast: (text: string, opts?: ToastOptions) => void;
}

/**
 * Tracks the currently edited card for crash/tab-kill draft safety and offers
 * one-click recovery when reopening a board with an uncommitted card edit.
 */
export function useEditDraftRecovery({
  ready,
  board,
  path,
  editingId,
  setPath,
  mutateBoard,
  onSelectNode,
  showToast,
}: UseEditDraftRecoveryParams): void {
  const promptedBoardRef = useRef<string | null>(null);

  useEffect(() => {
    if (board && editingId) {
      setActiveEditDraftContext({ boardId: board.id, path, nodeId: editingId });
    } else {
      setActiveEditDraftContext(null);
    }
    return () => setActiveEditDraftContext(null);
  }, [board, editingId, path]);

  useEffect(() => {
    if (!ready || !board || editingId) return;
    if (promptedBoardRef.current === board.id) return;
    promptedBoardRef.current = board.id;

    const draft = loadEditDraftForBoard(board.id);
    if (!draft || draft.boardId !== board.id) return;

    let cancelled = false;
    void import("../editor/sanitizeDom.js").then(({ sanitizeHtmlInBrowser }) => {
      if (cancelled) return;
      const cleanDraftHtml = sanitizeHtmlInBrowser(draft.html);
      const plain = htmlToPlainText(cleanDraftHtml).trim();
      if (!plain) {
        clearEditDraft(draft.nodeId);
        return;
      }

      const chain = resolveLayerChain(board, draft.path);
      if (chain.length - 1 !== draft.path.length) {
        clearEditDraft(draft.nodeId);
        return;
      }
      const targetNode = chain[chain.length - 1]?.layer.nodes.find((n) => n.id === draft.nodeId);
      if (!targetNode || targetNode.html === cleanDraftHtml) {
        clearEditDraft(draft.nodeId);
        return;
      }

      const label = targetNode.title.trim() || t("common.blankCard");
      showToast(t("toast.draftFound", { label }), {
        actionLabel: t("toast.draftRecoverAction"),
        onAction: () => {
          clearEditDraft(draft.nodeId);
          setPath(draft.path);
          mutateBoard(
            (prev) => {
              if (prev.id !== draft.boardId) return prev;
              return updateLayerAtPath(prev, draft.path, (layer) => {
                const target = layer.nodes.find((n) => n.id === draft.nodeId);
                if (!target) return;
                target.html = cleanDraftHtml;
                target.title = extractTitleFromHtml(cleanDraftHtml, t("common.blankCard"));
              });
            },
            { recordHistory: true, save: true }
          );
          onSelectNode(draft.nodeId);
          showToast(t("toast.draftRecovered"), { undo: true });
        },
      });
    });
    return () => {
      cancelled = true;
    };
  }, [board, editingId, mutateBoard, onSelectNode, ready, setPath, showToast]);
}
