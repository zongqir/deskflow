import { useEffect } from "react";
import { flushSync } from "react-dom";
import type { CanvasLayer, CardNode, OrbKind, ViewportState } from "../../shared/types.js";
import { htmlToPlainText } from "../../shared/markdown.js";
import { ORB_SHORTCUT_MAP } from "../../shared/orbSpecs.js";
import type { BranchSide } from "../domain/branchLayout.js";
import {
  EMPTY_EDIT_CARD_BOX,
  screenToWorld,
  selectAllLayerNodeIds,
  zoomAtViewportCenter,
  type NavDirection,
} from "../domain/index.js";
import { snapshotDomRect } from "./anchorBox.js";
import type { AuthState } from "./useSessionSync.js";
import { useUiTransientStore } from "../store/useUiTransientStore.js";
import { useWorkspaceUiStore } from "../store/useWorkspaceUiStore.js";

export interface UseKeyboardShortcutsParams {
  authState: AuthState;
  editingId: string | null;
  cmdOpen: boolean;
  helpOpen: boolean;
  deadlinePopOpen: boolean;
  canvasNavEnabled: boolean;
  activeOrb: OrbKind | null;
  focusOnly: boolean;
  spotlightNodeId: string | null;
  spotlightChain: { nodeIds: Set<string>; edgeIds: Set<string> } | null;
  selectedIds: Set<string>;
  path: string[];
  currentLayer: CanvasLayer;
  viewportRef: React.MutableRefObject<ViewportState>;
  stageRef?: React.RefObject<HTMLDivElement | null>;
  setActiveOrb: React.Dispatch<React.SetStateAction<OrbKind | null>>;
  onCopySelected: (cut: boolean) => void;
  onUndo: () => void;
  onRedo: () => void;
  onFitView: () => void;
  onViewportChange: (vp: ViewportState) => void;
  onExitSpotlight: () => void;
  onJumpDepth: (depth: number) => void;
  onDeleteNodes: (ids: string[]) => void;
  onApplyOrbToIds: (ids: string[], kind: OrbKind) => void;
  onToggleOrbOnIds?: (ids: string[], kind: OrbKind) => void;
  onToggleExecPanel?: () => void;
  onOpenAiCompose?: () => void;
  onToggleSpotlight: (nodeId: string) => void;
  onToggleNodeCollapsed?: (nodeId: string) => void;
  onSpawnSiblingAfter: (parentId: string, afterSiblingId: string) => void;
  onSpawnCardBelow: (anchorId: string, linkFromIds?: string[]) => void;
  onCreateCardAt: (wx: number, wy: number, linkFromIds?: string[]) => void;
  onSpawnBranchFrom: (node: CardNode, side?: BranchSide) => void;
  onGroupIntoFrame?: () => void;
  onCreateEmptyFrame?: () => void;
  onNavigateDirection: (dir: NavDirection) => void;
  onExtendDirection?: (dir: NavDirection) => void;
  onStartKbLink?: (sourceId: string) => void;
  onStepKbLink?: (dir: NavDirection) => void;
  onConfirmKbLink?: (fromId: string, toId: string) => void;
}

export function useKeyboardShortcuts({
  authState,
  editingId,
  cmdOpen,
  helpOpen,
  deadlinePopOpen,
  canvasNavEnabled,
  activeOrb,
  focusOnly,
  spotlightNodeId,
  spotlightChain,
  selectedIds,
  path,
  currentLayer,
  viewportRef,
  stageRef,
  setActiveOrb,
  onCopySelected,
  onUndo,
  onRedo,
  onFitView,
  onViewportChange,
  onExitSpotlight,
  onJumpDepth,
  onDeleteNodes,
  onApplyOrbToIds,
  onToggleOrbOnIds,
  onToggleExecPanel,
  onOpenAiCompose,
  onToggleSpotlight,
  onToggleNodeCollapsed,
  onSpawnSiblingAfter,
  onSpawnCardBelow,
  onCreateCardAt,
  onSpawnBranchFrom,
  onGroupIntoFrame,
  onCreateEmptyFrame,
  onNavigateDirection,
  onExtendDirection,
  onStartKbLink,
  onStepKbLink,
  onConfirmKbLink,
}: UseKeyboardShortcutsParams) {
  const activeModalCount = useUiTransientStore((s) => s.activeModalCount);
  useEffect(() => {
    const ui = useUiTransientStore.getState();
    if (!ui.kbLinkSourceId) return;
    if (
      authState !== "ready" || !canvasNavEnabled || editingId || cmdOpen || helpOpen || activeModalCount > 0 ||
      selectedIds.size !== 1 || !selectedIds.has(ui.kbLinkSourceId)
    ) {
      ui.setKbLink(null, null);
    }
  }, [activeModalCount, authState, canvasNavEnabled, cmdOpen, editingId, helpOpen, selectedIds]);

  useEffect(() => {
    const isInputFocused = () => {
      const ae = document.activeElement;
      if (!ae) return false;
      const tag = ae.tagName;
      return tag === "INPUT" || tag === "TEXTAREA" || (ae as HTMLElement).isContentEditable;
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k" && authState === "ready") {
        e.preventDefault();
        const ui = useWorkspaceUiStore.getState();
        ui.setHelpOpen(false);
        ui.setCmdOpen((v) => !v);
        return;
      }

      const activeModalCount = useUiTransientStore.getState().activeModalCount;
      if (editingId || cmdOpen || helpOpen || activeModalCount > 0 || isInputFocused()) return;

      const kbState = useUiTransientStore.getState();
      if (kbState.kbLinkSourceId) {
        if (e.key === "Escape" || (e.key.toLowerCase() === "l" && !e.metaKey && !e.ctrlKey && !e.altKey)) {
          e.preventDefault();
          kbState.setKbLink(null, null);
          return;
        }
        const dirMap: Record<string, NavDirection> = { ArrowUp: "up", ArrowDown: "down", ArrowLeft: "left", ArrowRight: "right" };
        const navDir = dirMap[e.key];
        if (navDir && !e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey && !e.isComposing) {
          e.preventDefault();
          onStepKbLink?.(navDir);
          return;
        }
        if (e.key === "Enter" && !e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey && !e.isComposing) {
          e.preventDefault();
          if (kbState.kbLinkTargetId && kbState.kbLinkTargetId !== kbState.kbLinkSourceId) {
            onConfirmKbLink?.(kbState.kbLinkSourceId, kbState.kbLinkTargetId);
          }
          kbState.setKbLink(null, null);
          return;
        }
      }

      if (
        (e.metaKey || e.ctrlKey) &&
        !e.altKey &&
        !e.shiftKey &&
        authState === "ready" &&
        (e.key === "\\" || e.code === "Backslash") &&
        onToggleExecPanel
      ) {
        e.preventDefault();
        onToggleExecPanel();
        return;
      }

      if (
        (e.metaKey || e.ctrlKey) &&
        !e.altKey &&
        !e.shiftKey &&
        authState === "ready" &&
        e.key.toLowerCase() === "i" &&
        onOpenAiCompose
      ) {
        e.preventDefault();
        onOpenAiCompose();
        return;
      }

      if (e.key === "?" && !e.metaKey && !e.ctrlKey && !e.altKey) {
        e.preventDefault();
        useWorkspaceUiStore.getState().setHelpOpen(true);
        return;
      }

      if (
        (e.metaKey || e.ctrlKey) &&
        !e.altKey &&
        !e.shiftKey &&
        e.key.toLowerCase() === "a" &&
        authState === "ready" &&
        canvasNavEnabled &&
        !deadlinePopOpen
      ) {
        e.preventDefault();
        if (activeOrb) setActiveOrb(null);
        const next = selectAllLayerNodeIds(currentLayer, focusOnly, spotlightChain);
        if (next.size > 0) useWorkspaceUiStore.getState().setSelectedIds(next);
        return;
      }

      const hasAnySelection = selectedIds.size > 0 || useWorkspaceUiStore.getState().selectedFrameIds.size > 0;
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "c" && hasAnySelection) {
        e.preventDefault();
        onCopySelected(false);
        return;
      }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "x" && hasAnySelection) {
        e.preventDefault();
        onCopySelected(true);
        return;
      }

      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "z") {
        e.preventDefault();
        if (e.shiftKey) onRedo();
        else onUndo();
        return;
      }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "y") {
        e.preventDefault();
        onRedo();
        return;
      }

      if ((e.metaKey || e.ctrlKey) && (e.key === "0" || e.key === "=" || e.key === "+" || e.key === "-")) {
        e.preventDefault();
        if (e.key === "0") {
          onFitView();
        } else {
          const delta = e.key === "-" ? 0.85 : 1.18;
          const vp = viewportRef.current;
          const next = zoomAtViewportCenter(vp, vp.scale * delta);
          onViewportChange({
            scale: Number(next.scale.toFixed(4)),
            x: Math.round(next.x),
            y: Math.round(next.y),
          });
        }
        return;
      }

      if (e.key === "Escape") {
        if (useUiTransientStore.getState().cardReader) {
          useUiTransientStore.getState().closeCardReader();
          return;
        }
        if (deadlinePopOpen) {
          useWorkspaceUiStore.getState().closeDeadlinePop();
          return;
        }
        if (activeOrb) {
          setActiveOrb(null);
          return;
        }
        if (spotlightNodeId) {
          onExitSpotlight();
          return;
        }
        const uiSel = useWorkspaceUiStore.getState();
        if (uiSel.selectedIds.size > 0 || uiSel.selectedFrameIds.size > 0) { uiSel.clearSelection(); return; }
        if (path.length > 0) {
          onJumpDepth(path.length - 1);
        }
        return;
      }

      if (canvasNavEnabled && !deadlinePopOpen && !e.metaKey && !e.ctrlKey && !e.altKey && !e.isComposing) {
        const dirMap: Record<string, NavDirection> = { ArrowUp: "up", ArrowDown: "down", ArrowLeft: "left", ArrowRight: "right" };
        const navDir = dirMap[e.key];
        if (navDir) {
          e.preventDefault();
          useUiTransientStore.getState().closeCardReader();
          if (e.shiftKey && onExtendDirection) onExtendDirection(navDir);
          else if (!e.shiftKey) onNavigateDirection(navDir);
          return;
        }
      }

      if (selectedIds.size === 0) {
        const selFrames = useWorkspaceUiStore.getState().selectedFrameIds;
        if ((e.key === "Delete" || e.key === "Backspace") && selFrames.size > 0) { e.preventDefault(); onDeleteNodes([]); return; }
        if (!e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey && !e.isComposing && canvasNavEnabled && !deadlinePopOpen && !activeOrb) {
          if (e.key.toLowerCase() === "g") {
            e.preventDefault();
            if (selFrames.size > 0) onGroupIntoFrame?.();
            else onCreateEmptyFrame?.();
            return;
          }
          if (e.key === "Enter") {
            if (selFrames.size === 1) { e.preventDefault(); useUiTransientStore.getState().requestRenameFrame(Array.from(selFrames)[0]); return; }
            if (currentLayer.nodes.length === 0) {
              e.preventDefault();
              const sw = stageRef?.current?.clientWidth || 1200;
              const sh = stageRef?.current?.clientHeight || 760;
              const center = screenToWorld(sw / 2, sh / 2, viewportRef.current, sw, sh);
              onCreateCardAt(Math.round(center.x - EMPTY_EDIT_CARD_BOX.w / 2), Math.round(center.y - EMPTY_EDIT_CARD_BOX.h / 2));
            }
          }
        }
        return;
      }

      const selectedList = Array.from(selectedIds);
      if (e.key === "Delete" || e.key === "Backspace") {
        e.preventDefault();
        onDeleteNodes(selectedList);
        return;
      }

      if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
        e.preventDefault();
        onApplyOrbToIds(selectedList, "done");
        return;
      }

      if ((e.metaKey || e.ctrlKey) && (e.key === "." || e.code === "Period") && selectedList.length === 1) {
        e.preventDefault();
        onToggleSpotlight(selectedList[0]);
        return;
      }
      if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && (e.key === "/" || e.code === "Slash") && selectedList.length === 1 && onToggleNodeCollapsed) {
        e.preventDefault();
        onToggleNodeCollapsed(selectedList[0]);
        return;
      }

      const singleSelectedNode =
        selectedList.length === 1 ? currentLayer.nodes.find((n) => n.id === selectedList[0]) ?? null : null;
      const isSingleBlankCard = Boolean(singleSelectedNode && !htmlToPlainText(singleSelectedNode.html).trim());
      const bareKey = !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey && !e.isComposing;

      const shortcutOrb = bareKey ? ORB_SHORTCUT_MAP[e.key] : undefined;
      if (shortcutOrb && canvasNavEnabled && !deadlinePopOpen && !isSingleBlankCard) {
        e.preventDefault();
        if (onToggleOrbOnIds) onToggleOrbOnIds(selectedList, shortcutOrb);
        else onApplyOrbToIds(selectedList, shortcutOrb);
        return;
      }

      if (bareKey && e.key.toLowerCase() === "g" && canvasNavEnabled && !deadlinePopOpen && onGroupIntoFrame && !isSingleBlankCard) {
        e.preventDefault();
        onGroupIntoFrame();
        return;
      }

      if (singleSelectedNode) {
        const onlyNode = singleSelectedNode;
        if (e.key === "Enter") {
          e.preventDefault();
          const parentIds = currentLayer.edges
            .filter((ed) => ed.to === onlyNode.id && ed.from !== onlyNode.id)
            .map((ed) => ed.from);
          if (parentIds.length === 1) {
            onSpawnSiblingAfter(parentIds[0], onlyNode.id);
          } else {
            onSpawnCardBelow(onlyNode.id, parentIds.length > 0 ? parentIds : undefined);
          }
        } else if (
          !e.isComposing &&
          !e.ctrlKey &&
          !e.metaKey &&
          !e.altKey &&
          (e.key === "Tab" || e.code === "Tab")
        ) {
          e.preventDefault();
          e.stopPropagation();
          onSpawnBranchFrom(onlyNode, e.shiftKey ? "left" : undefined);
        } else if (e.key === "F2") {
          e.preventDefault();
          useUiTransientStore.getState().closeCardReader();
          const ui = useWorkspaceUiStore.getState();
          ui.setEditOverrideText(null);
          ui.setEditingId(onlyNode.id);
        } else if (bareKey && e.key.toLowerCase() === "v" && canvasNavEnabled && !deadlinePopOpen && !isSingleBlankCard) {
          e.preventDefault();
          const store = useUiTransientStore.getState();
          if (store.cardReader?.nodeId === onlyNode.id) {
            store.closeCardReader();
          } else {
            const el = document.querySelector<HTMLElement>(
              `[data-node-id="${CSS.escape(onlyNode.id)}"]`
            );
            if (el) store.openCardReader(onlyNode.id, snapshotDomRect(el.getBoundingClientRect()));
          }
        } else if (bareKey && e.key.toLowerCase() === "l" && canvasNavEnabled && !deadlinePopOpen && onStartKbLink && !isSingleBlankCard) {
          e.preventDefault();
          onStartKbLink(onlyNode.id);
        } else if (
          !e.ctrlKey &&
          !e.metaKey &&
          !e.altKey &&
          e.key !== "Shift" &&
          e.code !== "ShiftLeft" &&
          e.code !== "ShiftRight" &&
          isSingleBlankCard
        ) {
          if (e.key === "Process" || e.keyCode === 229 || e.isComposing) {
            flushSync(() => {
              const ui = useWorkspaceUiStore.getState();
              ui.closeDeadlinePop();
              ui.setEditOverrideText("");
              ui.setEditingId(onlyNode.id);
              ui.setNewEditingId(null);
            });
          } else if (e.key.length === 1 && e.key !== " ") {
            e.preventDefault();
            const ui = useWorkspaceUiStore.getState();
            ui.closeDeadlinePop();
            ui.setEditOverrideText(e.key);
            ui.setEditingId(onlyNode.id);
            ui.setNewEditingId(null);
          }
        }
      }
    };

    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [
    activeOrb,
    authState,
    canvasNavEnabled,
    cmdOpen,
    currentLayer,
    deadlinePopOpen,
    editingId,
    focusOnly,
    helpOpen,
    onApplyOrbToIds,
    onToggleOrbOnIds,
    onToggleExecPanel,
    onOpenAiCompose,
    onCopySelected,
    onCreateCardAt,
    onCreateEmptyFrame,
    onDeleteNodes,
    onExitSpotlight,
    onFitView,
    onGroupIntoFrame,
    onJumpDepth,
    onNavigateDirection,
    onExtendDirection,
    onStartKbLink,
    onStepKbLink,
    onConfirmKbLink,
    onRedo,
    onSpawnBranchFrom,
    onSpawnCardBelow,
    onSpawnSiblingAfter,
    onToggleSpotlight,
    onToggleNodeCollapsed,
    onUndo,
    onViewportChange,
    path,
    selectedIds,
    setActiveOrb,
    spotlightChain,
    spotlightNodeId,
    stageRef,
    viewportRef,
  ]);
}
