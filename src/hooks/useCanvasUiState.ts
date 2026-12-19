import { useCallback, useEffect, useRef, useState } from "react";
import type { AIJobMode } from "../../shared/contracts.js";
import type { CardNode, ViewportState } from "../../shared/types.js";
import { INLINE_TAG_SEARCH_EVENT, type InlineTagSearchDetail } from "../../shared/cardMeta.js";
import type { CanvasLens } from "../domain/index.js";
import { useUiTransientStore } from "../store/useUiTransientStore.js";
import { snapshotDomRect, type AnchorBox } from "./anchorBox.js";

export interface AiComposeTarget {
  mode: AIJobMode;
  canPatch?: boolean;
  selectedCount?: number;
  nodeId?: string;
  nodeTitle?: string;
  nodeText?: string;
  initialDraft?: string;
}

export interface DeadlinePopState {
  nodeIds: string[];
  current?: string;
  anchor: AnchorBox;
}

/** Owns transient canvas selection, editing, lens, spotlight, and overlay modal states. */
export function useCanvasUiState() {
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editOverrideText, setEditOverrideText] = useState<string | null>(null);
  const [newEditingId, setNewEditingId] = useState<string | null>(null);
  const [canvasLens, setCanvasLens] = useState<CanvasLens>("all");
  const [spotlightNodeId, setSpotlightNodeId] = useState<string | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [cmdOpen, setCmdOpen] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const [sourcesOpen, setSourcesOpen] = useState(false);
  const [aiComposeTarget, setAiComposeTarget] = useState<AiComposeTarget | null>(null);
  const [transferNodeIds, setTransferNodeIds] = useState<string[] | null>(null);
  const [deadlinePop, setDeadlinePop] = useState<DeadlinePopState | null>(null);
  const preSpotlightVpRef = useRef<ViewportState | null>(null);

  const selectSingleNode = useCallback((id: string) => setSelectedIds(new Set([id])), []);
  const closeDeadlinePop = useCallback(() => setDeadlinePop(null), []);

  const clearSelectionAndEditing = useCallback(() => {
    setSelectedIds(new Set());
    setEditingId(null);
  }, []);

  const resetForLayerJump = useCallback(() => {
    setEditingId(null);
    setEditOverrideText(null);
    setNewEditingId(null);
    setSpotlightNodeId(null);
    preSpotlightVpRef.current = null;
    setSelectedIds(new Set());
    setDeadlinePop(null);
  }, []);

  const setFocusOnly = useCallback<React.Dispatch<React.SetStateAction<boolean>>>((next) => {
    setCanvasLens((prev) => {
      const cur = prev === "focus";
      const val = typeof next === "function" ? next(cur) : next;
      return val ? "focus" : "all";
    });
  }, []);

  const handleStartEditNode = useCallback((id: string) => {
    setDeadlinePop(null);
    setEditOverrideText(null);
    setEditingId(id);
  }, []);

  const handleOpenSingleDeadline = useCallback((node: CardNode, rect: DOMRect) => {
    setDeadlinePop({ nodeIds: [node.id], current: node.deadline, anchor: snapshotDomRect(rect) });
  }, []);

  const handleOpenFocalDeadline = useCallback((node: CardNode, rect: DOMRect) => {
    setDeadlinePop({ nodeIds: ["__focal__"], current: node.deadline, anchor: snapshotDomRect(rect) });
  }, []);

  const handlePrepareJump = useCallback(() => {
    setSpotlightNodeId(null);
    preSpotlightVpRef.current = null;
    setEditingId(null);
    setDeadlinePop(null);
    setFocusOnly(false);
  }, [setFocusOnly]);

  const openAiNewBoard = useCallback(() => setAiComposeTarget({ mode: "board" }), []);

  useEffect(() => {
    const onTagSearch = (ev: Event) => {
      const tag = (ev as CustomEvent<InlineTagSearchDetail>).detail?.tag?.trim();
      if (!tag) return;
      const store = useUiTransientStore.getState();
      store.closeCardReader();
      store.setPendingSearchQuery(tag);
      setDeadlinePop(null);
      setCmdOpen(true);
    };
    window.addEventListener(INLINE_TAG_SEARCH_EVENT, onTagSearch);
    return () => window.removeEventListener(INLINE_TAG_SEARCH_EVENT, onTagSearch);
  }, []);

  return {
    selectedIds, setSelectedIds,
    editingId, setEditingId,
    editOverrideText, setEditOverrideText,
    newEditingId, setNewEditingId,
    canvasLens, setCanvasLens,
    spotlightNodeId, setSpotlightNodeId,
    drawerOpen, setDrawerOpen,
    cmdOpen, setCmdOpen,
    helpOpen, setHelpOpen,
    sourcesOpen, setSourcesOpen,
    aiComposeTarget, setAiComposeTarget,
    transferNodeIds, setTransferNodeIds,
    deadlinePop, setDeadlinePop,
    preSpotlightVpRef,
    selectSingleNode,
    closeDeadlinePop,
    clearSelectionAndEditing,
    resetForLayerJump,
    setFocusOnly,
    handleStartEditNode,
    handleOpenSingleDeadline,
    handleOpenFocalDeadline,
    handlePrepareJump,
    openAiNewBoard,
  };
}
