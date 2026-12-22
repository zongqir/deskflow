import { useCallback, useEffect } from "react";
import type { Board, CanvasLayer, CardNode, EdgeItem, StageFrame, ViewportState } from "../../shared/types.js";
import { boardToMarkdownMirror, extractTitleFromHtml } from "../../shared/markdown.js";
import { getLocale, t } from "../../shared/i18n/index.js";
import { escapeHtmlText } from "../../shared/sanitize.js";
import { extractDeadlineFromText } from "../../shared/deadline.js";
import { api } from "../api/client.js";
import { createId } from "../utils/id.js";
import {
  cloneSubgraphWithFreshIds,
  collectPlacementObstacles,
  estimateCardBox,
  findNonOverlappingGroupOffset,
  findNonOverlappingWorldPos,
  getFoldedSubtreeIdsForNodes,
  getFrameSubtreeFrameIds,
  getVisiblePlacementNodes,
  loadOfflineBoard,
  parsePastedLinesToTitles,
  parsePortalRefFromPastedUrl,
  resolveNodeFoldState,
  saveOfflineBoard,
  sortFramesParentFirst,
  updateLayerAtPath,
} from "../domain/index.js";
import { useWorkspaceUiStore } from "../store/useWorkspaceUiStore.js";
import type { CardPortalRef } from "../../shared/types.js";
import type { AuthState } from "./useSessionSync.js";

const CLIPBOARD_STORAGE_KEY = "deskflow-card-clipboard";

interface ClipboardPayload {
  nodes: CardNode[];
  edges: EdgeItem[];
  frames?: StageFrame[];
  plainFingerprint: string;
  copiedAt: number;
}

export interface UseCardClipboardParams {
  authState: AuthState;
  boardRef: React.MutableRefObject<Board | null>;
  isOfflineRef: React.MutableRefObject<boolean>;
  viewportRef: React.MutableRefObject<ViewportState>;
  path: string[];
  currentLayer: CanvasLayer;
  selectedIds: Set<string>;
  editingId: string | null;
  cmdOpen: boolean;
  helpOpen: boolean;
  mutateBoard: (updater: (draft: Board) => Board) => void;
  onDeleteNodes: (ids: string[], opts?: { silent?: boolean }) => void;
  onInsertPortal?: (ref: CardPortalRef) => void;
}

export function useCardClipboard({
  authState,
  boardRef,
  isOfflineRef,
  viewportRef,
  path,
  currentLayer,
  selectedIds,
  editingId,
  cmdOpen,
  helpOpen,
  mutateBoard,
  onDeleteNodes,
  onInsertPortal,
}: UseCardClipboardParams) {
  const showToast = useWorkspaceUiStore.getState().showToast;
  const copySelectedNodes = useCallback(
    (cut = false) => {
      const selectedFrameIds = useWorkspaceUiStore.getState().selectedFrameIds;
      if (selectedIds.size === 0 && selectedFrameIds.size === 0) return;

      const allFrames = currentLayer.frames ?? [];
      const copiedFrameIds = new Set<string>();
      for (const fid of selectedFrameIds) {
        for (const sid of getFrameSubtreeFrameIds(fid, allFrames)) copiedFrameIds.add(sid);
      }
      const selFrames = sortFramesParentFirst(allFrames.filter((f) => copiedFrameIds.has(f.id)));
      const expandedSelNodeIds = new Set<string>(selectedIds);
      for (const n of currentLayer.nodes) {
        if (n.frameId && copiedFrameIds.has(n.frameId)) expandedSelNodeIds.add(n.id);
      }
      for (const hiddenIds of getFoldedSubtreeIdsForNodes(currentLayer, expandedSelNodeIds).values()) {
        for (const hid of hiddenIds) expandedSelNodeIds.add(hid);
      }
      const selNodes = currentLayer.nodes.filter((n) => expandedSelNodeIds.has(n.id));
      if (selNodes.length === 0 && selFrames.length === 0) return;

      const selSet = new Set(selNodes.map((n) => n.id));
      const internalEdges = currentLayer.edges.filter((e) => selSet.has(e.from) && selSet.has(e.to));
      const plainParts: string[] = [];
      for (const f of selFrames) plainParts.push(f.title.trim() || t("common.frameTag"));
      for (const n of selNodes) plainParts.push(n.title || extractTitleFromHtml(n.html, t("common.blankCard")));
      const plainSummary = plainParts.join("\n");
      const clip: ClipboardPayload = {
        nodes: structuredClone(selNodes),
        edges: structuredClone(internalEdges),
        ...(selFrames.length > 0 ? { frames: structuredClone(selFrames) } : {}),
        plainFingerprint: plainSummary.trim(),
        copiedAt: Date.now(),
      };
      try {
        localStorage.setItem(CLIPBOARD_STORAGE_KEY, JSON.stringify(clip));
      } catch {
        // ignore storage quota errors
      }
      void navigator.clipboard?.writeText(plainSummary).catch(() => {});
      const topFrameCount = selFrames.filter((f) => !f.parentFrameId || !copiedFrameIds.has(f.parentFrameId)).length;
      if (cut) {
        onDeleteNodes(Array.from(selSet), { silent: true });
        showToast(
          topFrameCount > 0
            ? selNodes.length > 0
              ? t("toast.cutFramesWithCards", { frames: topFrameCount, cards: selNodes.length })
              : t("toast.cutFrames", { frames: topFrameCount })
            : t("toast.cutCards", { count: selNodes.length }),
          { undo: true }
        );
      } else {
        showToast(
          topFrameCount > 0
            ? selNodes.length > 0
              ? t("toast.copiedFramesWithCards", { frames: topFrameCount, cards: selNodes.length })
              : t("toast.copiedFrames", { frames: topFrameCount })
            : t("toast.copiedCards", { count: selNodes.length })
        );
      }
    },
    [currentLayer, onDeleteNodes, selectedIds, showToast]
  );

  const pasteCardsIntoCurrentLayer = useCallback(
    (rawClipboardText: string) => {
      if (!boardRef.current) return;
      const vp = viewportRef.current;
      const cx = Math.round(-vp.x / vp.scale);
      const cy = Math.round(-vp.y / vp.scale);

      let storedClip: ClipboardPayload | null = null;
      try {
        const raw = localStorage.getItem(CLIPBOARD_STORAGE_KEY);
        if (raw) storedClip = JSON.parse(raw) as ClipboardPayload;
      } catch {
        storedClip = null;
      }

      const trimmedText = rawClipboardText.trim();
      const pastedPortal =
        onInsertPortal && typeof window !== "undefined"
          ? parsePortalRefFromPastedUrl(trimmedText, window.location.origin, boardRef.current.id)
          : null;
      if (pastedPortal && onInsertPortal) {
        onInsertPortal(pastedPortal);
        return;
      }
      const useStructured =
        storedClip &&
        (storedClip.nodes.length > 0 || (storedClip.frames?.length ?? 0) > 0) &&
        (trimmedText === storedClip.plainFingerprint || trimmedText.length === 0);

      if (useStructured && storedClip) {
        const cloned = cloneSubgraphWithFreshIds(
          storedClip.nodes,
          storedClip.edges,
          createId,
          storedClip.frames
        );
        const clonedFold = resolveNodeFoldState({ nodes: cloned.nodes, edges: cloned.edges, frames: cloned.frames });
        const visibleClonedNodes = cloned.nodes.filter((n) => !clonedFold.hiddenNodeIds.has(n.id));
        const layoutClonedNodes = visibleClonedNodes.length > 0 ? visibleClonedNodes : cloned.nodes;
        const allLefts = [
          ...layoutClonedNodes.map((n) => n.x),
          ...cloned.frames.map((f) => f.x),
        ];
        const allRights = [
          ...layoutClonedNodes.map((n) => n.x + estimateCardBox(n).w),
          ...cloned.frames.map((f) => f.x + f.w),
        ];
        const allTops = [
          ...layoutClonedNodes.map((n) => n.y),
          ...cloned.frames.map((f) => f.y),
        ];
        const allBottoms = [
          ...layoutClonedNodes.map((n) => n.y + estimateCardBox(n).h),
          ...cloned.frames.map((f) => f.y + f.h),
        ];
        const groupCx = (Math.min(...allLefts) + Math.max(...allRights)) / 2;
        const groupCy = (Math.min(...allTops) + Math.max(...allBottoms)) / 2;
        const { x: offsetX, y: offsetY } = findNonOverlappingGroupOffset(
          getVisiblePlacementNodes(currentLayer),
          layoutClonedNodes,
          Math.round(cx - groupCx),
          Math.round(cy - groupCy),
          24,
          20,
          collectPlacementObstacles(currentLayer),
          cloned.frames.map((f) => ({ x: f.x, y: f.y, w: f.w, h: f.h }))
        );
        cloned.nodes.forEach((n) => {
          n.x = Math.round(n.x + offsetX);
          n.y = Math.round(n.y + offsetY);
        });
        cloned.frames.forEach((f) => {
          f.x = Math.round(f.x + offsetX);
          f.y = Math.round(f.y + offsetY);
        });
        mutateBoard((prev) =>
          updateLayerAtPath(prev, path, (layer) => {
            if (cloned.frames.length > 0) {
              if (!layer.frames) layer.frames = [];
              layer.frames.push(...cloned.frames);
            }
            layer.nodes.push(...cloned.nodes);
            layer.edges.push(...cloned.edges);
          })
        );
        const clonedFrameSet = new Set(cloned.frames.map((f) => f.id));
        const topPastedFrameIds = cloned.frames
          .filter((f) => !f.parentFrameId || !clonedFrameSet.has(f.parentFrameId))
          .map((f) => f.id);
        const freePastedNodeIds = cloned.nodes
          .filter((n) => !clonedFold.hiddenNodeIds.has(n.id) && (!n.frameId || !clonedFrameSet.has(n.frameId)))
          .map((n) => n.id);
        useWorkspaceUiStore.getState().selectHybrid(freePastedNodeIds, topPastedFrameIds);
        showToast(
          topPastedFrameIds.length > 0
            ? cloned.nodes.length > 0
              ? t("toast.pastedFramesWithCards", { frames: topPastedFrameIds.length, cards: cloned.nodes.length })
              : t("toast.pastedFrames", { frames: topPastedFrameIds.length })
            : t("toast.pastedCards", { count: cloned.nodes.length }),
          { undo: true }
        );
        return;
      }

      const lines = parsePastedLinesToTitles(rawClipboardText, 30);
      if (lines.length === 0) return;

      const createdIds: string[] = [];
      mutateBoard((prev) =>
        updateLayerAtPath(prev, path, (layer) => {
          const stepY = 74;
          const startY = Math.round(cy - ((lines.length - 1) * stepY) / 2);
          lines.forEach((line, idx) => {
            const detectedDue = extractDeadlineFromText(line);
            const id = createId("n");
            createdIds.push(id);
            const draftNode: CardNode = {
              id,
              html: `<p>${escapeHtmlText(line)}</p>`,
              title: line.length > 48 ? line.slice(0, 48) + "…" : line,
              x: cx,
              y: startY + idx * stepY,
              weight: 0,
              flow: "none",
              done: false,
              deadline: detectedDue ?? undefined,
              createdAt: new Date().toISOString(),
              children: { nodes: [], edges: [] },
            };
            const pos = findNonOverlappingWorldPos(
              getVisiblePlacementNodes(layer),
              cx,
              startY + idx * stepY,
              estimateCardBox(draftNode),
              24,
              20,
              collectPlacementObstacles(layer)
            );
            draftNode.x = pos.x;
            draftNode.y = pos.y;
            layer.nodes.push(draftNode);
          });
        })
      );
      useWorkspaceUiStore.getState().selectNodesExclusive(createdIds);
      showToast(
        createdIds.length > 1 ? t("toast.pastedSplit", { count: createdIds.length }) : t("toast.pastedOne"),
        { undo: true }
      );
    },
    [boardRef, currentLayer, mutateBoard, onInsertPortal, path, showToast, viewportRef]
  );

  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      if (authState !== "ready" || editingId || cmdOpen || helpOpen) return;
      const ae = document.activeElement;
      if (ae) {
        const tag = ae.tagName;
        if (tag === "INPUT" || tag === "TEXTAREA" || (ae as HTMLElement).isContentEditable) return;
      }
      const text = e.clipboardData?.getData("text/plain") ?? "";
      e.preventDefault();
      pasteCardsIntoCurrentLayer(text);
    };
    window.addEventListener("paste", onPaste);
    return () => window.removeEventListener("paste", onPaste);
  }, [authState, cmdOpen, editingId, helpOpen, pasteCardsIntoCurrentLayer]);

  const copyTextWithFallback = useCallback(async (text: string): Promise<boolean> => {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      try {
        const ta = document.createElement("textarea");
        ta.value = text;
        ta.style.position = "fixed";
        ta.style.opacity = "0";
        document.body.appendChild(ta);
        ta.select();
        const ok = document.execCommand("copy");
        document.body.removeChild(ta);
        return ok;
      } catch {
        return false;
      }
    }
  }, []);

  const handleCopyBoardMarkdown = useCallback(
    async (id: string) => {
      const current = boardRef.current;
      const loc = getLocale();
      if (current && current.id === id) {
        const md = boardToMarkdownMirror(current, loc);
        const ok = await copyTextWithFallback(md);
        showToast(ok ? t("toast.copiedBoardMd", { name: current.name }) : t("toast.copyFailed"));
        return;
      }

      const loadTarget = async (): Promise<Board | null> => {
        if (!isOfflineRef.current) {
          try {
            const loaded = await api.getBoard(id);
            saveOfflineBoard(loaded);
            return loaded;
          } catch {
            // fallback to offline mirror
          }
        }
        return loadOfflineBoard(id);
      };

      if (typeof ClipboardItem !== "undefined" && typeof navigator.clipboard?.write === "function") {
        let resolvedName = "";
        try {
          const textBlobPromise = loadTarget().then((loaded) => {
            if (!loaded) throw new Error("BOARD_UNAVAILABLE");
            resolvedName = loaded.name;
            return new Blob([boardToMarkdownMirror(loaded, loc)], { type: "text/plain" });
          });
          await navigator.clipboard.write([new ClipboardItem({ "text/plain": textBlobPromise })]);
          showToast(t("toast.copiedBoardMd", { name: resolvedName || t("common.board") }));
          return;
        } catch (err) {
          if (err instanceof Error && err.message === "BOARD_UNAVAILABLE") {
            showToast(t("toast.offlineNoCopyMd"));
            return;
          }
        }
      }

      const target = await loadTarget();
      if (!target) {
        showToast(t("toast.offlineNoCopyMd"));
        return;
      }
      const ok = await copyTextWithFallback(boardToMarkdownMirror(target, loc));
      showToast(ok ? t("toast.copiedBoardMd", { name: target.name }) : t("toast.copyFailed"));
    },
    [boardRef, copyTextWithFallback, isOfflineRef, showToast]
  );

  return {
    copySelectedNodes,
    handleCopyBoardMarkdown,
  };
}
