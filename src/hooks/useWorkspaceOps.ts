import { useMemo } from "react";
import type {
  BoardBacklink,
  CardNode,
  CardPortalRef,
  OrbKind,
  SearchHit,
  ViewportState,
} from "../../shared/types.js";
import type { ThemeId } from "./themeDefs.js";
import type {
  InfiniteCanvasEdgeOps,
  InfiniteCanvasFrameOps,
  InfiniteCanvasNodeOps,
  InfiniteCanvasViewOps,
} from "../canvas/canvasTypes.js";
import type { useBoardActions } from "./useBoardActions.js";
import type { useOrbInteraction } from "./useOrbInteraction.js";
import type { usePortalActions } from "./usePortalActions.js";
import type { useSessionSync } from "./useSessionSync.js";
import type { useAppShellPrefs } from "./useAppShellPrefs.js";
import type { useAiGenerate } from "./useAiGenerate.js";
import type { useCanvasImageExport } from "./useCanvasImageExport.js";
import type { useExecutionPanel } from "./useExecutionPanel.js";
import { useWorkspaceUiStore } from "../store/useWorkspaceUiStore.js";

export interface WorkspaceStageActions {
  onResetDemo?: () => void;
  onExitDemo?: () => void;
  onChangeMobileView: (mode: "list" | "canvas") => void;
  onOpenAiCompose?: () => void;
  onCancelAiJob?: () => void;
  onOpenSources?: () => void;
  onAiSubmitCurrentLayer?: (prompt: string) => void;
  onClearAiError?: () => void;
  onJumpDepth: (depth: number) => void;
  onClickCurrentCrumb: () => void;
  onToggleFocusOnly: () => void;
  onToggleExecPanel?: () => void;
  onAutoLayout: () => void;
  onSweepDone: () => void;
  onExportImage: () => void;
  onUndo: () => void;
  onRedo: () => void;
  onSelectTheme: (theme: ThemeId) => void;
  onToggleTheme: () => void;
  onApplyOrbToCurrentSubCanvas: (kind: OrbKind) => void;
  onRenameFocalTitle: (title: string) => void;
  onRenameBoard?: (id: string, name: string) => void;
  onOpenFocalDeadline: (node: CardNode, rect: DOMRect) => void;
  onClickDockOrb: (kind: OrbKind) => void;
  onOrbDragHover: (clientX: number, clientY: number) => void;
  onOrbDragDrop: (kind: OrbKind, clientX: number, clientY: number) => void;
  onOrbDragCancel: () => void;
  onToggleDoneSingle: (id: string) => void;
  onToggleCoreSingle: (id: string) => void;
  onDeleteSingle: (id: string) => void;
  onQuickAddCard: (text: string, parentId?: string) => void;
  onJumpCrossBoard: (hit: SearchHit) => void;
  onQuickToggleDoneRemote: (hit: SearchHit) => Promise<void>;
  onScrollHeaderChange: (scrolled: boolean) => void;
  onReturnPortalSource?: () => void;
  onJumpBacklink?: (bl: BoardBacklink) => void;
  onClosePortalPicker?: () => void;
  onSelectPortalFromPicker?: (ref: CardPortalRef) => void;
}

export interface WorkspaceActionBundles {
  viewOps: InfiniteCanvasViewOps;
  nodeOps: InfiniteCanvasNodeOps;
  edgeOps: InfiniteCanvasEdgeOps;
  frameOps: InfiniteCanvasFrameOps;
  stageOps: WorkspaceStageActions;
}

export interface UseWorkspaceOpsParams {
  isMobile: boolean;
  canUseAi: boolean;
  canTransferCards: boolean;
  sourcesCount: number;
  actions: ReturnType<typeof useBoardActions>;
  orbs: ReturnType<typeof useOrbInteraction>;
  portal: ReturnType<typeof usePortalActions>;
  session: ReturnType<typeof useSessionSync>;
  prefs: ReturnType<typeof useAppShellPrefs>;
  ai: ReturnType<typeof useAiGenerate>;
  imageExport: ReturnType<typeof useCanvasImageExport>;
  execPanel: ReturnType<typeof useExecutionPanel>;
  handleViewportChange: (vp: ViewportState) => void;
  setSelectedIds: (ids: Set<string>) => void;
  handleStartEditNode: (nodeId: string) => void;
  handleEnterSubCanvas: (nodeId: string) => void;
  handleOpenSingleDeadline: (node: CardNode, rect: DOMRect) => void;
  handleOpenDeadlineBatch: (ids: string[], rect: DOMRect) => void;
  handleOpenFocalDeadline: (node: CardNode, rect: DOMRect) => void;
  handleJumpDepth: (depth: number) => void;
  handlePrepareJump: () => void;
  selectSingleNode: (nodeId: string) => void;
  handleToggleFocusOnly: () => void;
  handleToggleDoneSingle: (id: string) => void;
  handleToggleCoreSingle: (id: string) => void;
  handleDeleteSingle: (id: string) => void;
  openAiTopBar: () => void;
  aiSubmitCurrentLayer: (text: string) => void;
  openTransferModal: (ids: string[]) => void;
  setPromoteTargetDepth: (depth: number | null) => void;
  setMobileListScrolled: (scrolled: boolean) => void;
}

export function useWorkspaceOps(p: UseWorkspaceOpsParams): WorkspaceActionBundles {
  const {
    isMobile, canUseAi, canTransferCards, sourcesCount,
    actions, orbs, portal, session, prefs, ai, imageExport, execPanel,
    handleViewportChange, setSelectedIds, handleStartEditNode, handleEnterSubCanvas,
    handleOpenSingleDeadline, handleOpenDeadlineBatch, handleOpenFocalDeadline,
    handleJumpDepth, handlePrepareJump, selectSingleNode, handleToggleFocusOnly,
    handleToggleDoneSingle, handleToggleCoreSingle, handleDeleteSingle,
    openAiTopBar, aiSubmitCurrentLayer, openTransferModal, setPromoteTargetDepth,
    setMobileListScrolled,
  } = p;

  const viewOps = useMemo<InfiniteCanvasViewOps>(() => ({
    onViewportChange: handleViewportChange,
    onSelectIds: setSelectedIds,
    onFitView: actions.handleFitView,
    onResetZoom100: actions.handleResetZoom100,
    onToggleMobileZoom: actions.handleToggleMobileZoom,
  }), [actions.handleFitView, actions.handleResetZoom100, actions.handleToggleMobileZoom, handleViewportChange, setSelectedIds]);

  const nodeOps = useMemo<InfiniteCanvasNodeOps>(() => ({
    onStartEdit: handleStartEditNode,
    onCommitEdit: actions.handleCommitEdit,
    onCancelEdit: actions.handleCancelEdit,
    onTabBranch: actions.handleTabBranch,
    onToggleReadCheckbox: actions.handleToggleReadCheckbox,
    onCreateCardAt: actions.handleCreateCardPlain,
    onSpawnFromPort: actions.spawnFromPort,
    onCommitMoveNodes: actions.handleCommitMoveNodes,
    onResizeNode: actions.handleResizeNode,
    onPromoteHoverChange: setPromoteTargetDepth,
    onPromoteNodesToAncestor: actions.handlePromoteNodesToAncestor,
    onAbsorbNodesIntoCard: actions.handleAbsorbNodesIntoCard,
    onSetShape: actions.handleSetShape,
    onCycleShape: actions.handleCycleShape,
    onCycleShapeBatch: actions.handleCycleShapeBatch,
    onAutoLayoutBatch: actions.handleAutoLayoutBatch,
    onAlignNodesBatch: actions.handleAlignNodesBatch,
    onWrapNodesIntoParent: actions.handleWrapNodesIntoParent,
    onGroupIntoFrame: actions.handleGroupSelectedIntoFrame,
    onToggleSpotlight: actions.handleToggleSpotlight,
    onToggleNodeCollapsed: actions.handleToggleNodeCollapsed,
    onEnterSubCanvas: handleEnterSubCanvas,
    onDeleteNodes: actions.handleDeleteNodes,
    onTransferNodes: canTransferCards ? openTransferModal : undefined,
    onOpenDeadline: handleOpenSingleDeadline,
    onSetDeadline: (id, iso) => actions.handleApplyDeadline([id], iso),
    onOpenDeadlineBatch: handleOpenDeadlineBatch,
    onStampNode: orbs.handleStampSingleNode,
    onClearStamp: orbs.handleClearStamp,
    onOpenPortal: portal.openPortal,
    onRebindPortal: portal.openRebindPortalPicker,
    onConvertPortalToCard: portal.convertPortalToCard,
    onRestorePortalTrash: portal.restorePortalTrash,
    onOpenPortalPickerForNode: portal.openRebindPortalPicker,
  }), [
    actions, canTransferCards, handleEnterSubCanvas, handleOpenDeadlineBatch, handleOpenSingleDeadline,
    handleStartEditNode, openTransferModal, orbs.handleClearStamp, orbs.handleStampSingleNode,
    portal.convertPortalToCard, portal.openPortal, portal.openRebindPortalPicker, portal.restorePortalTrash, setPromoteTargetDepth,
  ]);

  const edgeOps = useMemo<InfiniteCanvasEdgeOps>(() => ({
    onToggleEdge: actions.handleToggleEdge,
    onUpdateEdgeLabel: actions.handleUpdateEdgeLabel,
    onToggleEdgeRouting: actions.handleToggleEdgeRouting,
    onToggleEdgeDashed: actions.handleToggleEdgeDashed,
    onBendEdge: actions.handleBendEdge,
    onResetEdgeBend: actions.handleResetEdgeBend,
    onDeleteEdge: actions.handleDeleteEdge,
  }), [actions]);

  const frameOps = useMemo<InfiniteCanvasFrameOps>(() => ({
    onMoveFrame: actions.handleMoveFrame,
    onResizeFrame: actions.handleResizeFrame,
    onFitFrameToContent: actions.handleFitFrameToContent,
    onRenameFrame: actions.handleRenameFrame,
    onSetFrameTint: actions.handleSetFrameTint,
    onToggleFramePinned: actions.handleToggleFramePinned,
    onToggleFrameCollapsed: actions.handleToggleFrameCollapsed,
    onCreateEmptyFrame: () => actions.handleCreateEmptyFrame(),
    onDeleteFrame: actions.handleDeleteFrame,
  }), [actions]);

  const stageOps = useMemo<WorkspaceStageActions>(() => ({
    onResetDemo: session.handleResetDemo,
    onExitDemo: session.handleLogout,
    onChangeMobileView: prefs.handleChangeMobileView,
    onOpenAiCompose: canUseAi ? openAiTopBar : undefined,
    onCancelAiJob: canUseAi ? () => void ai.cancelJob() : undefined,
    onOpenSources: sourcesCount > 0 ? () => useWorkspaceUiStore.getState().setSourcesOpen(true) : undefined,
    onAiSubmitCurrentLayer: canUseAi ? aiSubmitCurrentLayer : undefined,
    onClearAiError: ai.clearError,
    onJumpDepth: handleJumpDepth,
    onClickCurrentCrumb: () => { if (orbs.activeOrb) orbs.applyOrbToCurrentSubCanvas(orbs.activeOrb); },
    onToggleFocusOnly: handleToggleFocusOnly,
    onToggleExecPanel: !isMobile ? execPanel.toggleExecOpen : undefined,
    onAutoLayout: actions.handleAutoLayout,
    onSweepDone: actions.handleSweepDone,
    onExportImage: () => void imageExport.exportCurrentLayerImage(),
    onUndo: session.handleUndo,
    onRedo: session.handleRedo,
    onSelectTheme: prefs.selectTheme,
    onToggleTheme: prefs.toggleTheme,
    onApplyOrbToCurrentSubCanvas: orbs.applyOrbToCurrentSubCanvas,
    onRenameFocalTitle: actions.handleRenameFocalTitle,
    onRenameBoard: session.handleRenameBoard,
    onOpenFocalDeadline: handleOpenFocalDeadline,
    onClickDockOrb: orbs.handleClickDockOrb,
    onOrbDragHover: orbs.handleOrbDragHover,
    onOrbDragDrop: orbs.handleOrbDragDrop,
    onOrbDragCancel: orbs.handleOrbDragCancel,
    onToggleDoneSingle: handleToggleDoneSingle,
    onToggleCoreSingle: handleToggleCoreSingle,
    onDeleteSingle: handleDeleteSingle,
    onQuickAddCard: actions.handleQuickAddCard,
    onJumpCrossBoard: (hit) => void session.handleJumpToSearchHit(hit, handlePrepareJump, selectSingleNode),
    onQuickToggleDoneRemote: session.handleQuickToggleDoneFromPalette,
    onScrollHeaderChange: setMobileListScrolled,
    onReturnPortalSource: portal.returnToSourceBoard,
    onJumpBacklink: portal.jumpToBacklink,
    onClosePortalPicker: portal.closePortalPicker,
    onSelectPortalFromPicker: portal.handleSelectPortalFromPicker,
  }), [
    actions, ai, aiSubmitCurrentLayer, canUseAi, execPanel.toggleExecOpen, handleDeleteSingle,
    handleJumpDepth, handleOpenFocalDeadline, handlePrepareJump, handleToggleCoreSingle,
    handleToggleDoneSingle, handleToggleFocusOnly, imageExport, isMobile, openAiTopBar, orbs,
    portal.closePortalPicker, portal.handleSelectPortalFromPicker, portal.jumpToBacklink,
    portal.returnToSourceBoard, prefs, selectSingleNode, session, setMobileListScrolled, sourcesCount,
  ]);

  return useMemo(
    () => ({ viewOps, nodeOps, edgeOps, frameOps, stageOps }),
    [viewOps, nodeOps, edgeOps, frameOps, stageOps]
  );
}
