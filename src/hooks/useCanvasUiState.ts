import { useEffect, useRef } from "react";
import type { ViewportState } from "../../shared/types.js";
import { INLINE_TAG_SEARCH_EVENT, type InlineTagSearchDetail } from "../../shared/cardMeta.js";
import { useUiTransientStore } from "../store/useUiTransientStore.js";
import {
  useWorkspaceUiStore,
  type AiComposeTarget,
  type DeadlinePopState,
} from "../store/useWorkspaceUiStore.js";

export type { AiComposeTarget, DeadlinePopState };

/**
 * Thin facade over `useWorkspaceUiStore` plus the window inline-tag search listener
 * and non-reactive `preSpotlightVpRef`. Keeps zero duplicated React `useState`.
 */
export function useCanvasUiState() {
  const preSpotlightVpRef = useRef<ViewportState | null>(null);
  const selectedIds = useWorkspaceUiStore((s) => s.selectedIds);
  const selectedFrameIds = useWorkspaceUiStore((s) => s.selectedFrameIds);
  const editingId = useWorkspaceUiStore((s) => s.editingId);
  const editOverrideText = useWorkspaceUiStore((s) => s.editOverrideText);
  const newEditingId = useWorkspaceUiStore((s) => s.newEditingId);
  const canvasLens = useWorkspaceUiStore((s) => s.canvasLens);
  const spotlightNodeId = useWorkspaceUiStore((s) => s.spotlightNodeId);
  const drawerOpen = useWorkspaceUiStore((s) => s.drawerOpen);
  const cmdOpen = useWorkspaceUiStore((s) => s.cmdOpen);
  const helpOpen = useWorkspaceUiStore((s) => s.helpOpen);
  const sourcesOpen = useWorkspaceUiStore((s) => s.sourcesOpen);
  const aiComposeTarget = useWorkspaceUiStore((s) => s.aiComposeTarget);
  const transferNodeIds = useWorkspaceUiStore((s) => s.transferNodeIds);
  const deadlinePop = useWorkspaceUiStore((s) => s.deadlinePop);

  useEffect(() => {
    const onTagSearch = (ev: Event) => {
      const tag = (ev as CustomEvent<InlineTagSearchDetail>).detail?.tag?.trim();
      if (!tag) return;
      const store = useUiTransientStore.getState();
      store.closeCardReader();
      store.setPendingSearchQuery(tag);
      const ui = useWorkspaceUiStore.getState();
      ui.closeDeadlinePop();
      ui.setCmdOpen(true);
    };
    window.addEventListener(INLINE_TAG_SEARCH_EVENT, onTagSearch);
    return () => window.removeEventListener(INLINE_TAG_SEARCH_EVENT, onTagSearch);
  }, []);

  const st = useWorkspaceUiStore.getState();
  return {
    selectedIds,
    selectedFrameIds,
    setSelectedIds: st.setSelectedIds,
    editingId,
    setEditingId: st.setEditingId,
    editOverrideText,
    setEditOverrideText: st.setEditOverrideText,
    newEditingId,
    setNewEditingId: st.setNewEditingId,
    canvasLens,
    setCanvasLens: st.setCanvasLens,
    spotlightNodeId,
    setSpotlightNodeId: st.setSpotlightNodeId,
    drawerOpen,
    setDrawerOpen: st.setDrawerOpen,
    cmdOpen,
    setCmdOpen: st.setCmdOpen,
    helpOpen,
    setHelpOpen: st.setHelpOpen,
    sourcesOpen,
    setSourcesOpen: st.setSourcesOpen,
    aiComposeTarget,
    setAiComposeTarget: st.setAiComposeTarget,
    transferNodeIds,
    setTransferNodeIds: st.setTransferNodeIds,
    deadlinePop,
    setDeadlinePop: st.setDeadlinePop,
    preSpotlightVpRef,
    selectSingleNode: st.selectSingleNode,
    closeDeadlinePop: st.closeDeadlinePop,
    clearSelectionAndEditing: st.clearSelectionAndEditing,
    resetForLayerJump: () => {
      preSpotlightVpRef.current = null;
      useWorkspaceUiStore.getState().resetForLayerJump();
    },
    setFocusOnly: st.setFocusOnly,
    handleStartEditNode: st.startEditNode,
    handleOpenSingleDeadline: st.openSingleDeadline,
    handleOpenFocalDeadline: st.openFocalDeadline,
    handlePrepareJump: () => {
      preSpotlightVpRef.current = null;
      useWorkspaceUiStore.getState().prepareJump();
    },
    openAiNewBoard: st.openAiNewBoard,
  };
}
