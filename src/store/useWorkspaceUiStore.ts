import { create } from "zustand";
import type { AIJobMode } from "../../shared/contracts.js";
import type { CardNode } from "../../shared/types.js";
import type { CanvasLens } from "../domain/index.js";
import { snapshotDomRect, type AnchorBox } from "../hooks/anchorBox.js";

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

export interface ToastOptions {
  undo?: boolean;
  reload?: boolean;
  actionLabel?: string;
  onAction?: () => void;
}

export interface ToastState {
  text: string;
  undo?: boolean;
  reload?: boolean;
  actionLabel?: string;
  onAction?: () => void;
}

const EMPTY_SET: Set<string> = new Set<string>();

function setsEqual(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  if (a === b) return true;
  if (a.size !== b.size) return false;
  for (const item of a) {
    if (!b.has(item)) return false;
  }
  return true;
}

let toastTimerId: number | null = null;

function clearToastTimer(): void {
  if (toastTimerId !== null && typeof window !== "undefined") {
    window.clearTimeout(toastTimerId);
    toastTimerId = null;
  }
}

export interface WorkspaceUiState {
  // Unified atomic selection (cards + StageFrames)
  selectedIds: Set<string>;
  selectedFrameIds: Set<string>;
  // Editing
  editingId: string | null;
  editOverrideText: string | null;
  newEditingId: string | null;
  // Lens & spotlight
  canvasLens: CanvasLens;
  spotlightNodeId: string | null;
  // Overlays & modals
  drawerOpen: boolean;
  cmdOpen: boolean;
  helpOpen: boolean;
  sourcesOpen: boolean;
  tokensOpen: boolean;
  historyTarget: { id: string; name: string } | null;
  aiComposeTarget: AiComposeTarget | null;
  transferNodeIds: string[] | null;
  deadlinePop: DeadlinePopState | null;
  // Toast
  toast: ToastState | null;

  // Selection actions
  setSelectedIds: (next: Set<string> | ((prev: Set<string>) => Set<string>)) => void;
  setSelectedFrameIds: (ids: Set<string>) => void;
  selectSingleNode: (id: string) => void;
  selectNodesExclusive: (ids: Iterable<string>) => void;
  selectSingleFrame: (frameId: string) => void;
  toggleSelectedFrameId: (frameId: string) => void;
  selectHybrid: (nodeIds: Iterable<string>, frameIds: Iterable<string>) => void;
  clearSelectedFrameIds: () => void;
  clearSelection: () => void;

  // Editing actions
  setEditingId: (next: string | null | ((prev: string | null) => string | null)) => void;
  setEditOverrideText: (next: string | null | ((prev: string | null) => string | null)) => void;
  setNewEditingId: (next: string | null | ((prev: string | null) => string | null)) => void;
  startEditNode: (id: string) => void;
  beginNewCardEdit: (id: string) => void;
  clearEditing: () => void;

  // Lens & spotlight actions
  setCanvasLens: (next: CanvasLens | ((prev: CanvasLens) => CanvasLens)) => void;
  setFocusOnly: (next: boolean | ((prev: boolean) => boolean)) => void;
  setSpotlightNodeId: (next: string | null | ((prev: string | null) => string | null)) => void;

  // Overlay & modal actions
  setDrawerOpen: (next: boolean | ((prev: boolean) => boolean)) => void;
  toggleDrawer: () => void;
  setCmdOpen: (next: boolean | ((prev: boolean) => boolean)) => void;
  setHelpOpen: (next: boolean | ((prev: boolean) => boolean)) => void;
  setSourcesOpen: (next: boolean | ((prev: boolean) => boolean)) => void;
  setTokensOpen: (next: boolean | ((prev: boolean) => boolean)) => void;
  setHistoryTarget: (target: { id: string; name: string } | null) => void;
  setAiComposeTarget: (target: AiComposeTarget | null) => void;
  openAiNewBoard: () => void;
  setTransferNodeIds: (ids: string[] | null) => void;
  setDeadlinePop: (pop: DeadlinePopState | null) => void;
  closeDeadlinePop: () => void;
  openSingleDeadline: (node: CardNode, rect: DOMRect) => void;
  openFocalDeadline: (node: CardNode, rect: DOMRect) => void;

  // Toast actions
  setToast: (toast: ToastState | null) => void;
  showToast: (text: string, opts?: ToastOptions) => void;
  dismissToast: () => void;

  // Compound lifecycle resets
  clearSelectionAndEditing: () => void;
  resetForLayerJump: () => void;
  resetForBoardSwitch: () => void;
  prepareJump: () => void;
}

export const useWorkspaceUiStore = create<WorkspaceUiState>((set) => ({
  selectedIds: new Set<string>(),
  selectedFrameIds: new Set<string>(),
  editingId: null,
  editOverrideText: null,
  newEditingId: null,
  canvasLens: "all",
  spotlightNodeId: null,
  drawerOpen: false,
  cmdOpen: false,
  helpOpen: false,
  sourcesOpen: false,
  tokensOpen: false,
  historyTarget: null,
  aiComposeTarget: null,
  transferNodeIds: null,
  deadlinePop: null,
  toast: null,

  setSelectedIds: (next) =>
    set((s) => {
      const resolved = typeof next === "function" ? next(s.selectedIds) : next;
      return setsEqual(s.selectedIds, resolved) ? s : { selectedIds: new Set(resolved) };
    }),
  setSelectedFrameIds: (ids) =>
    set((s) => (setsEqual(s.selectedFrameIds, ids) ? s : { selectedFrameIds: new Set(ids) })),
  selectSingleNode: (id) =>
    set((s) => {
      const nextNodes = new Set([id]);
      if (setsEqual(s.selectedIds, nextNodes) && s.selectedFrameIds.size === 0) return s;
      return {
        selectedIds: nextNodes,
        selectedFrameIds: s.selectedFrameIds.size === 0 ? s.selectedFrameIds : new Set<string>(),
      };
    }),
  selectNodesExclusive: (ids) =>
    set((s) => {
      const nextNodes = new Set(ids);
      if (setsEqual(s.selectedIds, nextNodes) && s.selectedFrameIds.size === 0) return s;
      return {
        selectedIds: nextNodes,
        selectedFrameIds: s.selectedFrameIds.size === 0 ? s.selectedFrameIds : new Set<string>(),
      };
    }),
  selectSingleFrame: (frameId) =>
    set((s) => {
      const nextFrames = new Set([frameId]);
      if (setsEqual(s.selectedFrameIds, nextFrames) && s.selectedIds.size === 0) return s;
      return {
        selectedIds: s.selectedIds.size === 0 ? s.selectedIds : new Set<string>(),
        selectedFrameIds: nextFrames,
      };
    }),
  toggleSelectedFrameId: (frameId) =>
    set((s) => {
      const next = new Set(s.selectedFrameIds);
      if (next.has(frameId)) next.delete(frameId);
      else next.add(frameId);
      return { selectedFrameIds: next };
    }),
  selectHybrid: (nodeIds, frameIds) =>
    set((s) => {
      const nextNodes = new Set(nodeIds);
      const nextFrames = new Set(frameIds);
      if (setsEqual(s.selectedIds, nextNodes) && setsEqual(s.selectedFrameIds, nextFrames)) return s;
      return { selectedIds: nextNodes, selectedFrameIds: nextFrames };
    }),
  clearSelectedFrameIds: () =>
    set((s) => (s.selectedFrameIds.size === 0 ? s : { selectedFrameIds: new Set<string>() })),
  clearSelection: () =>
    set((s) => {
      if (s.selectedIds.size === 0 && s.selectedFrameIds.size === 0) return s;
      return {
        selectedIds: s.selectedIds.size === 0 ? s.selectedIds : new Set<string>(),
        selectedFrameIds: s.selectedFrameIds.size === 0 ? s.selectedFrameIds : new Set<string>(),
      };
    }),

  setEditingId: (next) =>
    set((s) => {
      const val = typeof next === "function" ? next(s.editingId) : next;
      return s.editingId === val ? s : { editingId: val };
    }),
  setEditOverrideText: (next) =>
    set((s) => {
      const val = typeof next === "function" ? next(s.editOverrideText) : next;
      return s.editOverrideText === val ? s : { editOverrideText: val };
    }),
  setNewEditingId: (next) =>
    set((s) => {
      const val = typeof next === "function" ? next(s.newEditingId) : next;
      return s.newEditingId === val ? s : { newEditingId: val };
    }),
  startEditNode: (id) =>
    set({ deadlinePop: null, editOverrideText: null, editingId: id }),
  beginNewCardEdit: (id) =>
    set({
      selectedIds: new Set([id]),
      selectedFrameIds: new Set<string>(),
      editOverrideText: null,
      editingId: id,
      newEditingId: id,
    }),
  clearEditing: () =>
    set({ editingId: null, editOverrideText: null, newEditingId: null }),

  setCanvasLens: (next) =>
    set((s) => {
      const val = typeof next === "function" ? next(s.canvasLens) : next;
      return s.canvasLens === val ? s : { canvasLens: val };
    }),
  setFocusOnly: (next) =>
    set((s) => {
      const cur = s.canvasLens === "focus";
      const val = typeof next === "function" ? next(cur) : next;
      const lens: CanvasLens = val ? "focus" : "all";
      return s.canvasLens === lens ? s : { canvasLens: lens };
    }),
  setSpotlightNodeId: (next) =>
    set((s) => {
      const val = typeof next === "function" ? next(s.spotlightNodeId) : next;
      return s.spotlightNodeId === val ? s : { spotlightNodeId: val };
    }),

  setDrawerOpen: (next) =>
    set((s) => {
      const val = typeof next === "function" ? next(s.drawerOpen) : next;
      return s.drawerOpen === val ? s : { drawerOpen: val };
    }),
  toggleDrawer: () => set((s) => ({ drawerOpen: !s.drawerOpen })),
  setCmdOpen: (next) =>
    set((s) => {
      const val = typeof next === "function" ? next(s.cmdOpen) : next;
      return s.cmdOpen === val ? s : { cmdOpen: val };
    }),
  setHelpOpen: (next) =>
    set((s) => {
      const val = typeof next === "function" ? next(s.helpOpen) : next;
      return s.helpOpen === val ? s : { helpOpen: val };
    }),
  setSourcesOpen: (next) =>
    set((s) => {
      const val = typeof next === "function" ? next(s.sourcesOpen) : next;
      return s.sourcesOpen === val ? s : { sourcesOpen: val };
    }),
  setTokensOpen: (next) =>
    set((s) => {
      const val = typeof next === "function" ? next(s.tokensOpen) : next;
      return s.tokensOpen === val ? s : { tokensOpen: val };
    }),
  setHistoryTarget: (historyTarget) => set({ historyTarget }),
  setAiComposeTarget: (aiComposeTarget) => set({ aiComposeTarget }),
  openAiNewBoard: () => set({ aiComposeTarget: { mode: "board" } }),
  setTransferNodeIds: (transferNodeIds) => set({ transferNodeIds }),
  setDeadlinePop: (deadlinePop) => set({ deadlinePop }),
  closeDeadlinePop: () => set((s) => (s.deadlinePop === null ? s : { deadlinePop: null })),
  openSingleDeadline: (node, rect) =>
    set({ deadlinePop: { nodeIds: [node.id], current: node.deadline, anchor: snapshotDomRect(rect) } }),
  openFocalDeadline: (node, rect) =>
    set({ deadlinePop: { nodeIds: ["__focal__"], current: node.deadline, anchor: snapshotDomRect(rect) } }),

  setToast: (toast) => {
    if (toast === null) clearToastTimer();
    set({ toast });
  },
  showToast: (text, opts) => {
    clearToastTimer();
    set({
      toast: {
        text,
        undo: opts?.undo,
        reload: opts?.reload,
        actionLabel: opts?.actionLabel,
        onAction: opts?.onAction,
      },
    });
    if (opts?.reload || typeof window === "undefined") return;
    const duration = opts?.actionLabel ? 6500 : opts?.undo ? 4200 : 2200;
    toastTimerId = window.setTimeout(() => {
      toastTimerId = null;
      set({ toast: null });
    }, duration);
  },
  dismissToast: () => {
    clearToastTimer();
    set({ toast: null });
  },

  clearSelectionAndEditing: () =>
    set((s) => ({
      selectedIds: s.selectedIds.size === 0 ? s.selectedIds : new Set<string>(),
      selectedFrameIds: s.selectedFrameIds.size === 0 ? s.selectedFrameIds : new Set<string>(),
      editingId: null,
    })),
  resetForLayerJump: () =>
    set((s) => ({
      editingId: null,
      editOverrideText: null,
      newEditingId: null,
      spotlightNodeId: null,
      selectedIds: s.selectedIds.size === 0 ? s.selectedIds : new Set<string>(),
      selectedFrameIds: s.selectedFrameIds.size === 0 ? s.selectedFrameIds : new Set<string>(),
      deadlinePop: null,
    })),
  resetForBoardSwitch: () =>
    set((s) => ({
      editingId: null,
      editOverrideText: null,
      newEditingId: null,
      spotlightNodeId: null,
      selectedIds: s.selectedIds.size === 0 ? s.selectedIds : new Set<string>(),
      selectedFrameIds: s.selectedFrameIds.size === 0 ? s.selectedFrameIds : new Set<string>(),
      deadlinePop: null,
    })),
  prepareJump: () =>
    set({
      spotlightNodeId: null,
      editingId: null,
      deadlinePop: null,
      canvasLens: "all",
    }),
}));

export const EMPTY_SELECTION_SET: ReadonlySet<string> = EMPTY_SET;
