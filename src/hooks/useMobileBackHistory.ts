import { useEffect, useRef, useState } from "react";
import type { useCanvasUiState } from "./useCanvasUiState.js";
import { useUiTransientStore } from "../store/useUiTransientStore.js";

export const BACK_SENTINEL_KEY = "__dfBackGuard";

export type BackDismissAction =
  | "local-overlay"
  | "card-reader"
  | "deadline"
  | "cmd"
  | "help"
  | "sources"
  | "ai-compose"
  | "transfer"
  | "drawer"
  | "editing"
  | "spotlight"
  | "selection"
  | "subcanvas";

export interface BackLayerSnapshot {
  localOverlayCount: number;
  cardReaderOpen: boolean;
  deadlineOpen: boolean;
  cmdOpen: boolean;
  helpOpen: boolean;
  sourcesOpen: boolean;
  aiComposeOpen: boolean;
  transferOpen: boolean;
  drawerOpen: boolean;
  editing: boolean;
  spotlightActive: boolean;
  selectedCount: number;
  pathLength: number;
}

/** Strict top-to-bottom dismissal order for hardware/gesture Back in mobile & standalone PWA */
export function resolveTopBackAction(s: BackLayerSnapshot): BackDismissAction | null {
  if (s.localOverlayCount > 0) return "local-overlay";
  if (s.cardReaderOpen) return "card-reader";
  if (s.deadlineOpen) return "deadline";
  if (s.cmdOpen) return "cmd";
  if (s.helpOpen) return "help";
  if (s.sourcesOpen) return "sources";
  if (s.aiComposeOpen) return "ai-compose";
  if (s.transferOpen) return "transfer";
  if (s.drawerOpen) return "drawer";
  if (s.editing) return "editing";
  if (s.spotlightActive) return "spotlight";
  if (s.selectedCount > 0) return "selection";
  if (s.pathLength > 0) return "subcanvas";
  return null;
}

export interface HistoryAdapter {
  getState: () => unknown;
  pushState: (state: Record<string, unknown>) => void;
  back: () => void;
}

function isPlainRecord(val: unknown): val is Record<string, unknown> {
  return typeof val === "object" && val !== null && !Array.isArray(val);
}

/**
 * Single-sentinel History state machine:
 * - Maintains at most +1 history entry while any overlay, selection or sub-canvas is active.
 * - Immune to fast programmatic close -> reopen async `popstate` races via `pendingCleanup`.
 * - Leaves history stack completely clean once back at the root view so the next Back exits PWA.
 */
export class BackSentinelController {
  private sentinelActive = false;
  private pendingCleanup = false;
  private wantSentinel = false;

  constructor(
    private readonly adapter: HistoryAdapter,
    readonly sessionId: string
  ) {}

  private isOwnSentinel(state: unknown): boolean {
    return isPlainRecord(state) && state[BACK_SENTINEL_KEY] === this.sessionId;
  }

  private arm(): void {
    const cur = this.adapter.getState();
    const base = isPlainRecord(cur) ? cur : {};
    this.adapter.pushState({ ...base, [BACK_SENTINEL_KEY]: this.sessionId });
    this.sentinelActive = true;
  }

  isArmed(): boolean {
    return this.sentinelActive;
  }

  isPendingCleanup(): boolean {
    return this.pendingCleanup;
  }

  sync(hasDismissible: boolean): void {
    this.wantSentinel = hasDismissible;
    if (hasDismissible) {
      if (!this.sentinelActive && !this.pendingCleanup) {
        this.arm();
      }
      return;
    }
    if (this.sentinelActive) {
      this.sentinelActive = false;
      if (this.isOwnSentinel(this.adapter.getState())) {
        this.pendingCleanup = true;
        this.adapter.back();
      }
    }
  }

  handlePopState(onDismissTop: () => void): boolean {
    if (this.pendingCleanup) {
      this.pendingCleanup = false;
      if (this.wantSentinel && !this.sentinelActive) {
        this.arm();
      }
      return false;
    }
    if (!this.sentinelActive) return false;
    if (this.isOwnSentinel(this.adapter.getState())) return false;
    this.sentinelActive = false;
    onDismissTop();
    return true;
  }
}

function isStandalonePwa(): boolean {
  if (typeof window === "undefined") return false;
  try {
    if (window.matchMedia?.("(display-mode: standalone)").matches) return true;
  } catch {
    // ignore unsupported media query
  }
  return Boolean((window.navigator as Navigator & { standalone?: boolean }).standalone);
}

export interface UseMobileBackHistoryParams {
  enabled: boolean;
  isMobile: boolean;
  ui: ReturnType<typeof useCanvasUiState>;
  pathLength: number;
  onExitSpotlight: () => void;
  onJumpDepth: (depth: number) => void;
}

export function useMobileBackHistory({
  enabled,
  isMobile,
  ui,
  pathLength,
  onExitSpotlight,
  onJumpDepth,
}: UseMobileBackHistoryParams): void {
  const cardReaderOpen = useUiTransientStore((s) => s.cardReader !== null);
  const localOverlayCount = useUiTransientStore((s) => s.backDismissHandlers.length);
  const [popSeq, setPopSeq] = useState(0);

  const active = enabled && (isMobile || isStandalonePwa());
  const topAction = resolveTopBackAction({
    localOverlayCount,
    cardReaderOpen,
    deadlineOpen: Boolean(ui.deadlinePop),
    cmdOpen: ui.cmdOpen,
    helpOpen: ui.helpOpen,
    sourcesOpen: ui.sourcesOpen,
    aiComposeOpen: Boolean(ui.aiComposeTarget),
    transferOpen: Boolean(ui.transferNodeIds && ui.transferNodeIds.length > 0),
    drawerOpen: ui.drawerOpen,
    editing: Boolean(ui.editingId),
    spotlightActive: Boolean(ui.spotlightNodeId),
    selectedCount: ui.selectedIds.size,
    pathLength,
  });

  const controllerRef = useRef<BackSentinelController | null>(null);
  if (!controllerRef.current && typeof window !== "undefined") {
    const sid = `df-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    controllerRef.current = new BackSentinelController(
      {
        getState: () => window.history.state,
        pushState: (state) => window.history.pushState(state, "", window.location.href),
        back: () => window.history.back(),
      },
      sid
    );
  }

  const dismissRef = useRef<() => void>(() => {});
  dismissRef.current = () => {
    switch (topAction) {
      case "local-overlay": {
        const list = useUiTransientStore.getState().backDismissHandlers;
        const top = list[list.length - 1];
        top?.dismiss();
        break;
      }
      case "card-reader":
        useUiTransientStore.getState().closeCardReader();
        break;
      case "deadline":
        ui.closeDeadlinePop();
        break;
      case "cmd":
        ui.setCmdOpen(false);
        break;
      case "help":
        ui.setHelpOpen(false);
        break;
      case "sources":
        ui.setSourcesOpen(false);
        break;
      case "ai-compose":
        ui.setAiComposeTarget(null);
        break;
      case "transfer":
        ui.setTransferNodeIds(null);
        break;
      case "drawer":
        ui.setDrawerOpen(false);
        break;
      case "editing": {
        const ae = document.activeElement as HTMLElement | null;
        if (ae && (ae.isContentEditable || ae.tagName === "INPUT" || ae.tagName === "TEXTAREA")) {
          ae.blur();
        }
        ui.setEditingId(null);
        break;
      }
      case "spotlight":
        onExitSpotlight();
        break;
      case "selection":
        ui.setSelectedIds(new Set());
        break;
      case "subcanvas":
        if (pathLength > 0) onJumpDepth(pathLength - 1);
        break;
      default:
        break;
    }
  };

  useEffect(() => {
    const ctrl = controllerRef.current;
    if (!ctrl || !active) return;
    const onPopState = () => {
      const handled = ctrl.handlePopState(() => {
        dismissRef.current();
        setPopSeq((n) => n + 1);
      });
      if (!handled) setPopSeq((n) => n + 1);
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, [active]);

  useEffect(() => {
    const ctrl = controllerRef.current;
    if (!ctrl) return;
    ctrl.sync(active && topAction !== null);
  }, [active, topAction, pathLength, localOverlayCount, ui.selectedIds.size, popSeq]);
}
