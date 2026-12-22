import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { Board, SearchHit, ViewportState } from "../../shared/types.js";
import { t } from "../../shared/i18n/index.js";
import { api } from "../api/client.js";
import type { RightPanelMode } from "../domain/boardOutline.js";
import type { BoardExecutionPlan, ExecutionItem } from "../domain/boardExecution.js";
import {
  computeStageFocusViewport,
  estimateCardBox,
  getCollapsedAncestorsForNode,
  loadAllOfflineBoards,
  resolveCardFocusScale,
  resolveLayerChain,
  resolveLayerGeometry,
  resolveNodeFoldState,
  revealHiddenNodeInLayer,
  updateLayerAtPath,
  type SmoothPanToFn,
} from "../domain/index.js";
import type { ToastOptions } from "./useSessionSync.js";

type BoardExecutionModule = typeof import("../domain/boardExecution.js");

/** Right-side overlay width (356px) + gutter (14px) when desktop ExecutionPanel is open */
export const EXEC_PANEL_RIGHT_FOOTPRINT = 370;

const EMPTY_PLAN: BoardExecutionPlan = {
  clarify: [],
  urgent: [],
  actionable: [],
  blocked: [],
  totalActive: 0,
  nestedCount: 0,
  hasDependencyFlow: false,
  boardCount: 0,
  omittedLowSignalCount: 0,
};

export interface UseExecutionPanelParams {
  board: Board | null;
  boardRef: React.MutableRefObject<Board | null>;
  isMobile: boolean;
  isOffline: boolean;
  pathRef: React.MutableRefObject<string[]>;
  viewportRef: React.MutableRefObject<ViewportState>;
  setPath: React.Dispatch<React.SetStateAction<string[]>>;
  pendingFocusNodeIdRef: React.MutableRefObject<string | null>;
  smoothPanToRef: React.MutableRefObject<SmoothPanToFn | null>;
  rightInsetPxRef?: React.MutableRefObject<number>;
  stageRef: React.RefObject<HTMLDivElement | null>;
  flushSave: () => Promise<unknown>;
  mutateBoard: (updater: (draft: Board) => Board) => void;
  onJumpCrossBoard: (hit: SearchHit) => Promise<void>;
  onQuickToggleDoneRemote: (hit: SearchHit) => Promise<void>;
  onViewportChange: (vp: ViewportState) => void;
  onPrepareJump: () => void;
  onSelectNode: (nodeId: string) => void;
  triggerPop: (id: string) => void;
  triggerLayerAnim: (dir: "in" | "out") => void;
  showToast: (text: string, opts?: ToastOptions) => void;
}

function samePath(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function toSearchHit(item: ExecutionItem): SearchHit {
  return {
    boardId: item.boardId,
    boardName: item.boardName,
    archived: false,
    nodeId: item.nodeId,
    path: item.path,
    trail: item.trail,
    title: item.title,
    snippet: "",
    weight: item.weight,
    flow: item.flow,
    done: false,
    deadline: item.deadline,
    urgent: item.deadlineUrgency === "urgent" || item.deadlineUrgency === "overdue",
    overdue: item.deadlineUrgency === "overdue",
  };
}

function buildOfflineWorkspaceWithLiveBoard(
  mod: BoardExecutionModule,
  liveBoard: Board | null
): BoardExecutionPlan {
  const cached = loadAllOfflineBoards();
  if (!liveBoard) return mod.buildWorkspaceExecutionPlan(cached);
  const replaced = cached.some((b) => b.id === liveBoard.id)
    ? cached.map((b) => (b.id === liveBoard.id ? liveBoard : b))
    : [liveBoard, ...cached];
  return mod.buildWorkspaceExecutionPlan(replaced);
}

const PANEL_MODE_STORAGE_KEY = "deskflow:right-panel-mode";

function loadSavedPanelMode(): RightPanelMode {
  try {
    const raw = window.localStorage.getItem(PANEL_MODE_STORAGE_KEY);
    if (raw === "outline" || raw === "board" || raw === "workspace") return raw;
  } catch {
    // ignore storage failures
  }
  return "board";
}

export function useExecutionPanel({
  board,
  boardRef,
  isMobile,
  isOffline,
  pathRef,
  viewportRef,
  setPath,
  pendingFocusNodeIdRef,
  smoothPanToRef,
  rightInsetPxRef: externalRightInsetRef,
  stageRef,
  flushSave,
  mutateBoard,
  onJumpCrossBoard,
  onQuickToggleDoneRemote,
  onViewportChange,
  onPrepareJump,
  onSelectNode,
  triggerPop,
  triggerLayerAnim,
  showToast,
}: UseExecutionPanelParams) {
  const [execOpen, setExecOpen] = useState(false);
  const [execScope, setExecScopeRaw] = useState<RightPanelMode>(loadSavedPanelMode);
  const [execMod, setExecMod] = useState<BoardExecutionModule | null>(null);
  const [workspacePlan, setWorkspacePlan] = useState<BoardExecutionPlan | null>(null);
  const [workspaceLoading, setWorkspaceLoading] = useState(false);
  const fallbackRightInsetRef = useRef<number>(0);
  const rightInsetPxRef = externalRightInsetRef ?? fallbackRightInsetRef;
  const reqSeqRef = useRef(0);

  useEffect(() => {
    if (!execOpen || isMobile || execMod) return;
    let cancelled = false;
    void import("../domain/boardExecution.js").then((mod) => {
      if (!cancelled) setExecMod(mod);
    });
    return () => {
      cancelled = true;
    };
  }, [execMod, execOpen, isMobile]);

  const setExecScope = useCallback((next: RightPanelMode) => {
    setExecScopeRaw(next);
    try {
      window.localStorage.setItem(PANEL_MODE_STORAGE_KEY, next);
    } catch {
      // ignore storage failures
    }
  }, []);

  useEffect(() => {
    if (isMobile && execOpen) setExecOpen(false);
  }, [execOpen, isMobile]);

  useLayoutEffect(() => {
    rightInsetPxRef.current = !isMobile && execOpen ? EXEC_PANEL_RIGHT_FOOTPRINT : 0;
  }, [execOpen, isMobile, rightInsetPxRef]);

  const refreshWorkspaceTriage = useCallback(
    async (opts?: { flushFirst?: boolean }) => {
      const seq = ++reqSeqRef.current;
      setWorkspaceLoading(true);
      try {
        const mod = execMod ?? (await import("../domain/boardExecution.js"));
        if (!execMod) setExecMod(mod);
        if (isOffline) {
          if (seq === reqSeqRef.current) {
            setWorkspacePlan(buildOfflineWorkspaceWithLiveBoard(mod, boardRef.current));
          }
          return;
        }
        if (opts?.flushFirst) {
          await flushSave();
        }
        const res = await api.triage();
        if (seq !== reqSeqRef.current) return;
        setWorkspacePlan(mod.hydrateWorkspaceTriage(res));
      } catch {
        if (seq !== reqSeqRef.current) return;
        const mod = execMod ?? (await import("../domain/boardExecution.js"));
        setWorkspacePlan(buildOfflineWorkspaceWithLiveBoard(mod, boardRef.current));
      } finally {
        if (seq === reqSeqRef.current) setWorkspaceLoading(false);
      }
    },
    [boardRef, execMod, flushSave, isOffline]
  );

  // Refresh workspace triage when opening in workspace mode, switching scope/board, or when a server save bumps rev
  const boardId = board?.id ?? "";
  const boardRev = board?.rev ?? 0;
  useEffect(() => {
    if (!execOpen || isMobile || execScope !== "workspace") return;
    void refreshWorkspaceTriage({ flushFirst: true });
  }, [boardId, boardRev, execOpen, execScope, isMobile, refreshWorkspaceTriage]);

  const boardPlan = useMemo<BoardExecutionPlan | null>(() => {
    if (!execOpen || isMobile || !board || execScope !== "board") return null;
    return execMod ? execMod.buildBoardExecutionPlan(board) : EMPTY_PLAN;
  }, [board, execMod, execOpen, execScope, isMobile]);

  const executionPlan = useMemo<BoardExecutionPlan | null>(() => {
    if (!execOpen || isMobile) return null;
    if (execScope === "workspace") return workspacePlan ?? EMPTY_PLAN;
    if (execScope === "outline") return EMPTY_PLAN;
    return boardPlan;
  }, [boardPlan, execOpen, execScope, isMobile, workspacePlan]);

  const toggleExecOpen = useCallback(() => {
    if (isMobile) return;
    setExecOpen((v) => !v);
  }, [isMobile]);

  const closeExecPanel = useCallback(() => setExecOpen(false), []);

  const handleJumpToNode = useCallback(
    (targetPath: string[], nodeId: string) => {
      const curBoard = boardRef.current;
      if (!curBoard) return;
      onPrepareJump();
      if (samePath(pathRef.current, targetPath)) {
        const chain = resolveLayerChain(curBoard, targetPath);
        const curLayer = chain[chain.length - 1]?.layer;
        const target = curLayer?.nodes.find((n) => n.id === nodeId);
        if (!curLayer || !target) return;
        const collapsedAncestors = getCollapsedAncestorsForNode(curLayer, nodeId);
        const hiddenByNodeFold = resolveNodeFoldState(curLayer).hiddenNodeIds.has(nodeId);
        let focusTarget = target;
        if (collapsedAncestors.length > 0 || hiddenByNodeFold) {
          mutateBoard((prev) =>
            updateLayerAtPath(prev, targetPath, (l) => {
              revealHiddenNodeInLayer(l, nodeId);
            })
          );
          const refreshed = boardRef.current
            ? resolveLayerChain(boardRef.current, targetPath).at(-1)?.layer.nodes.find((n) => n.id === nodeId)
            : undefined;
          if (refreshed) focusTarget = refreshed;
        }
        const box = estimateCardBox(focusTarget);
        const stageW = stageRef.current?.clientWidth ?? window.innerWidth;
        const offsetX =
          rightInsetPxRef.current > 0 && stageW >= 900
            ? Math.round(rightInsetPxRef.current / 2)
            : 0;
        const focusScale = resolveCardFocusScale(viewportRef.current.scale);
        const targetVp: ViewportState = {
          scale: focusScale,
          x: Math.round(-(focusTarget.x + box.w / 2) * focusScale - offsetX),
          y: Math.round(-(focusTarget.y + box.h / 2) * focusScale),
        };
        onSelectNode(focusTarget.id);
        if (smoothPanToRef.current) {
          smoothPanToRef.current(targetVp, undefined, {
            onSettled: () => triggerPop(focusTarget.id),
          });
        } else {
          onViewportChange(targetVp);
          triggerPop(focusTarget.id);
        }
        return;
      }

      const dstLayer = resolveLayerChain(curBoard, targetPath).at(-1)?.layer;
      if (
        dstLayer &&
        (getCollapsedAncestorsForNode(dstLayer, nodeId).length > 0 ||
          resolveNodeFoldState(dstLayer).hiddenNodeIds.has(nodeId))
      ) {
        mutateBoard((prev) =>
          updateLayerAtPath(prev, targetPath, (l) => {
            revealHiddenNodeInLayer(l, nodeId);
          })
        );
      }
      pendingFocusNodeIdRef.current = nodeId;
      triggerLayerAnim(targetPath.length >= pathRef.current.length ? "in" : "out");
      setPath([...targetPath]);
    },
    [
      boardRef,
      mutateBoard,
      onPrepareJump,
      onSelectNode,
      onViewportChange,
      pathRef,
      pendingFocusNodeIdRef,
      rightInsetPxRef,
      setPath,
      smoothPanToRef,
      stageRef,
      triggerLayerAnim,
      triggerPop,
      viewportRef,
    ]
  );

  const handleJumpToStage = useCallback(
    (targetPath: string[], frameId: string) => {
      const curBoard = boardRef.current;
      if (!curBoard) return;
      onPrepareJump();
      if (!samePath(pathRef.current, targetPath)) {
        triggerLayerAnim(targetPath.length >= pathRef.current.length ? "in" : "out");
        setPath([...targetPath]);
        return;
      }
      const chain = resolveLayerChain(curBoard, targetPath);
      const layer = chain[chain.length - 1]?.layer;
      if (!layer) return;
      const frame = (layer.frames ?? []).find((f) => f.id === frameId);
      if (!frame) return;
      const resolved = resolveLayerGeometry(layer);
      const rect = resolved.frameRects.get(frameId) ?? {
        x: frame.x,
        y: frame.y,
        w: frame.w,
        h: frame.h,
      };
      const stageW = stageRef.current?.clientWidth ?? window.innerWidth;
      const stageH = stageRef.current?.clientHeight ?? window.innerHeight;
      const targetVp = computeStageFocusViewport(rect, stageW, stageH, rightInsetPxRef.current, isMobile);
      if (smoothPanToRef.current) {
        smoothPanToRef.current(targetVp);
      } else {
        onViewportChange(targetVp);
      }
    },
    [boardRef, isMobile, onPrepareJump, onViewportChange, pathRef, rightInsetPxRef, setPath, smoothPanToRef, stageRef, triggerLayerAnim]
  );

  const handleEnterSubCanvasAtPath = useCallback(
    (targetPath: string[], nodeId: string) => {
      onPrepareJump();
      triggerLayerAnim("in");
      setPath([...targetPath, nodeId]);
    },
    [onPrepareJump, setPath, triggerLayerAnim]
  );

  const handleJumpToItem = useCallback(
    (item: ExecutionItem) => {
      const curBoard = boardRef.current;
      if (!curBoard) return;

      if (item.boardId && item.boardId !== curBoard.id) {
        void onJumpCrossBoard(toSearchHit(item));
        return;
      }

      handleJumpToNode(item.path, item.nodeId);
    },
    [boardRef, handleJumpToNode, onJumpCrossBoard]
  );

  const handleToggleDoneByNode = useCallback(
    (targetPath: string[], nodeId: string) => {
      let nextDone = true;
      let targetTitle = t("common.untitledCard");
      mutateBoard((prev) =>
        updateLayerAtPath(prev, targetPath, (layer) => {
          const target = layer.nodes.find((n) => n.id === nodeId);
          if (!target) return;
          target.done = !target.done;
          nextDone = target.done;
          targetTitle = target.title.trim() || t("common.untitledCard");
        })
      );
      showToast(nextDone ? t("toast.markedDone", { title: targetTitle }) : t("toast.reopenedCard", { title: targetTitle }), { undo: true });
    },
    [mutateBoard, showToast]
  );

  const handleToggleDone = useCallback(
    (item: ExecutionItem) => {
      const curBoard = boardRef.current;
      if (!item.boardId || item.boardId === curBoard?.id) {
        let nextDone = true;
        mutateBoard((prev) =>
          updateLayerAtPath(prev, item.path, (layer) => {
            const target = layer.nodes.find((n) => n.id === item.nodeId);
            if (!target) return;
            target.done = !target.done;
            nextDone = target.done;
          })
        );
        if (execScope === "workspace") {
          setWorkspacePlan((prev) => {
            if (!prev) return prev;
            const drop = (list: ExecutionItem[]) => list.filter((i) => i.key !== item.key);
            const clarify = drop(prev.clarify);
            const urgent = drop(prev.urgent);
            const actionable = drop(prev.actionable);
            const blocked = drop(prev.blocked);
            return {
              ...prev,
              clarify,
              urgent,
              actionable,
              blocked,
              totalActive: clarify.length + urgent.length + actionable.length + blocked.length,
            };
          });
        }
        showToast(nextDone ? t("toast.markedDone", { title: item.title }) : t("toast.reopenedCard", { title: item.title }), { undo: true });
        return;
      }

      void onQuickToggleDoneRemote(toSearchHit(item))
        .then(() => refreshWorkspaceTriage())
        .catch(() => showToast(t("toast.crossDoneFailed")));
    },
    [boardRef, execScope, mutateBoard, onQuickToggleDoneRemote, refreshWorkspaceTriage, showToast]
  );

  return {
    execOpen: !isMobile && execOpen,
    execScope,
    setExecScope,
    workspaceLoading: execScope === "workspace" && workspaceLoading,
    rightInsetPxRef,
    executionPlan,
    toggleExecOpen,
    closeExecPanel,
    handleJumpToItem,
    handleJumpToNode,
    handleJumpToStage,
    handleEnterSubCanvasAtPath,
    handleToggleDone,
    handleToggleDoneByNode,
  };
}
