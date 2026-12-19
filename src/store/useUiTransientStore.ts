import { create } from "zustand";
import type { OrbKind } from "../../shared/types.js";
import type { AnchorBox } from "../hooks/anchorBox.js";

export interface CardReaderState {
  nodeId: string;
  anchor: AnchorBox;
}

export interface BackDismissEntry {
  id: string;
  dismiss: () => void;
}

interface UiTransientState {
  orbTargetId: string | null;
  orbPeekKind: OrbKind | null;
  crumbOrbTarget: boolean;
  focalOrbTarget: boolean;
  promoteTargetDepth: number | null;
  kbLinkSourceId: string | null;
  kbLinkTargetId: string | null;
  mobileListScrolled: boolean;
  cardReader: CardReaderState | null;
  backDismissHandlers: BackDismissEntry[];
  pendingFocusQuickCapture: boolean;
  pendingRenameFrameId: string | null;
  pendingSearchQuery: string | null;
  selectedFrameIds: Set<string>;
  activeModalCount: number;
  setOrbTargetId: (id: string | null) => void;
  setOrbPeekKind: (kind: OrbKind | null) => void;
  setCrumbOrbTarget: (active: boolean) => void;
  setFocalOrbTarget: (active: boolean) => void;
  setPromoteTargetDepth: (depth: number | null) => void;
  setKbLink: (sourceId: string | null, targetId: string | null) => void;
  setMobileListScrolled: (scrolled: boolean) => void;
  openCardReader: (nodeId: string, anchor: AnchorBox) => void;
  closeCardReader: () => void;
  registerBackDismiss: (id: string, dismiss: () => void) => void;
  unregisterBackDismiss: (id: string) => void;
  requestFocusQuickCapture: () => void;
  clearFocusQuickCapture: () => void;
  requestRenameFrame: (frameId: string) => void;
  clearPendingRenameFrame: () => void;
  setPendingSearchQuery: (query: string | null) => void;
  clearPendingSearchQuery: () => void;
  setSelectedFrameIds: (ids: Set<string>) => void;
  toggleSelectedFrameId: (frameId: string) => void;
  clearSelectedFrameIds: () => void;
  pushModal: () => void;
  popModal: () => void;
  resetOrbTargets: () => void;
}

/**
 * High-frequency transient pointer/scroll states isolated from App.tsx so hover/scroll
 * updates only re-render the exact subscribed leaf component instead of the whole workspace.
 */
export const useUiTransientStore = create<UiTransientState>((set) => ({
  orbTargetId: null,
  orbPeekKind: null,
  crumbOrbTarget: false,
  focalOrbTarget: false,
  promoteTargetDepth: null,
  kbLinkSourceId: null,
  kbLinkTargetId: null,
  mobileListScrolled: false,
  cardReader: null,
  backDismissHandlers: [],
  pendingFocusQuickCapture: false,
  pendingRenameFrameId: null,
  pendingSearchQuery: null,
  selectedFrameIds: new Set<string>(),
  activeModalCount: 0,
  setOrbTargetId: (orbTargetId) =>
    set((s) => (s.orbTargetId === orbTargetId ? s : { orbTargetId })),
  setOrbPeekKind: (orbPeekKind) =>
    set((s) => (s.orbPeekKind === orbPeekKind ? s : { orbPeekKind })),
  setCrumbOrbTarget: (crumbOrbTarget) =>
    set((s) => (s.crumbOrbTarget === crumbOrbTarget ? s : { crumbOrbTarget })),
  setFocalOrbTarget: (focalOrbTarget) =>
    set((s) => (s.focalOrbTarget === focalOrbTarget ? s : { focalOrbTarget })),
  setPromoteTargetDepth: (promoteTargetDepth) =>
    set((s) => (s.promoteTargetDepth === promoteTargetDepth ? s : { promoteTargetDepth })),
  setKbLink: (kbLinkSourceId, kbLinkTargetId) =>
    set((s) =>
      s.kbLinkSourceId === kbLinkSourceId && s.kbLinkTargetId === kbLinkTargetId
        ? s
        : { kbLinkSourceId, kbLinkTargetId }
    ),
  setMobileListScrolled: (mobileListScrolled) =>
    set((s) => (s.mobileListScrolled === mobileListScrolled ? s : { mobileListScrolled })),
  openCardReader: (nodeId, anchor) => set({ cardReader: { nodeId, anchor } }),
  closeCardReader: () => set((s) => (s.cardReader === null ? s : { cardReader: null })),
  registerBackDismiss: (id, dismiss) =>
    set((s) => ({
      backDismissHandlers: [...s.backDismissHandlers.filter((e) => e.id !== id), { id, dismiss }],
    })),
  unregisterBackDismiss: (id) =>
    set((s) =>
      s.backDismissHandlers.some((e) => e.id === id)
        ? { backDismissHandlers: s.backDismissHandlers.filter((e) => e.id !== id) }
        : s
    ),
  requestFocusQuickCapture: () => set({ pendingFocusQuickCapture: true }),
  clearFocusQuickCapture: () =>
    set((s) => (s.pendingFocusQuickCapture ? { pendingFocusQuickCapture: false } : s)),
  requestRenameFrame: (frameId) => set({ pendingRenameFrameId: frameId }),
  clearPendingRenameFrame: () =>
    set((s) => (s.pendingRenameFrameId !== null ? { pendingRenameFrameId: null } : s)),
  setPendingSearchQuery: (pendingSearchQuery) => set({ pendingSearchQuery }),
  clearPendingSearchQuery: () =>
    set((s) => (s.pendingSearchQuery !== null ? { pendingSearchQuery: null } : s)),
  setSelectedFrameIds: (ids) =>
    set((s) => {
      if (s.selectedFrameIds.size === ids.size && Array.from(ids).every((id) => s.selectedFrameIds.has(id))) {
        return s;
      }
      return { selectedFrameIds: new Set(ids) };
    }),
  toggleSelectedFrameId: (frameId) =>
    set((s) => {
      const next = new Set(s.selectedFrameIds);
      if (next.has(frameId)) next.delete(frameId);
      else next.add(frameId);
      return { selectedFrameIds: next };
    }),
  clearSelectedFrameIds: () =>
    set((s) => (s.selectedFrameIds.size === 0 ? s : { selectedFrameIds: new Set<string>() })),
  pushModal: () => set((s) => ({ activeModalCount: s.activeModalCount + 1 })),
  popModal: () => set((s) => ({ activeModalCount: Math.max(0, s.activeModalCount - 1) })),
  resetOrbTargets: () =>
    set((s) =>
      s.orbTargetId === null && s.orbPeekKind === null && !s.crumbOrbTarget && !s.focalOrbTarget
        ? s
        : { orbTargetId: null, orbPeekKind: null, crumbOrbTarget: false, focalOrbTarget: false }
    ),
}));
