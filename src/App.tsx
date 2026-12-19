import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { OrbKind } from "../shared/types.js";
import { htmlToPlainText } from "../shared/markdown.js";
import {
  analyzeLayerTopology,
  collectCausalChain,
  resolveLayerChain,
  type CanvasLens,
  type SmoothPanToFn,
} from "./domain/index.js";
import { BootGateScreen, LoginScreen, OfflineGateScreen } from "./components/LoginScreen.js";
import { EmptyCanvasPrompt } from "./components/EmptyCanvasPrompt.js";
import { WorkspaceStage } from "./components/WorkspaceStage.js";
import { AppOverlays } from "./components/AppOverlays.js";
import { ErrorBoundary } from "./components/ErrorBoundary.js";
import { useIsMobile } from "./hooks/useIsMobile.js";
import { useMobileBackHistory } from "./hooks/useMobileBackHistory.js";
import { useNativeTouchGuard } from "./hooks/useNativeTouchGuard.js";
import { useVisualViewport } from "./hooks/useVisualViewport.js";
import { DEFAULT_VIEWPORT } from "./hooks/viewportStorage.js";
import { useViewportNav } from "./hooks/useViewportNav.js";
import { useSessionSync, type ToastOptions } from "./hooks/useSessionSync.js";
import { useOrbInteraction } from "./hooks/useOrbInteraction.js";
import { useCardClipboard } from "./hooks/useCardClipboard.js";
import { useBoardActions } from "./hooks/useBoardActions.js";
import { useKeyboardShortcuts } from "./hooks/useKeyboardShortcuts.js";
import { useAppShellPrefs } from "./hooks/useAppShellPrefs.js";
import { snapshotDomRect } from "./hooks/anchorBox.js";
import { useMobileCanvasKeyboardPan } from "./hooks/useMobileCanvasKeyboardPan.js";
import { useAiGenerate } from "./hooks/useAiGenerate.js";
import { useBoardSources } from "./hooks/useBoardSources.js";
import { useCanvasImageExport } from "./hooks/useCanvasImageExport.js";
import { useExecutionPanel } from "./hooks/useExecutionPanel.js";
import { useCanvasUiState } from "./hooks/useCanvasUiState.js";
import { useShareTarget } from "./hooks/useShareTarget.js";
import { useEditDraftRecovery } from "./hooks/useEditDraftRecovery.js";
import { usePortalActions } from "./hooks/usePortalActions.js";
import { useUiTransientStore } from "./store/useUiTransientStore.js";
import { useI18n } from "./hooks/useLocale.js";

export const App: React.FC = () => {
  const { t } = useI18n();
  const isMobile = useIsMobile();
  useNativeTouchGuard(isMobile);
  const visualKb = useVisualViewport(isMobile);
  const ui = useCanvasUiState();
  const {
    selectedIds, setSelectedIds, editingId, setEditingId, editOverrideText, setEditOverrideText,
    newEditingId, setNewEditingId, canvasLens, setCanvasLens, spotlightNodeId, setSpotlightNodeId,
    drawerOpen, setDrawerOpen, cmdOpen, setCmdOpen,
    helpOpen, setHelpOpen, sourcesOpen, setSourcesOpen, aiComposeTarget, setAiComposeTarget,
    transferNodeIds, setTransferNodeIds, deadlinePop, setDeadlinePop, preSpotlightVpRef,
    selectSingleNode, closeDeadlinePop, clearSelectionAndEditing, resetForLayerJump, setFocusOnly,
    handleStartEditNode, handleOpenSingleDeadline, handleOpenFocalDeadline, handlePrepareJump, openAiNewBoard,
  } = ui;

  const stageRef = useRef<HTMLDivElement | null>(null);
  const smoothPanToRef = useRef<SmoothPanToFn | null>(null);
  const zoomPctRef = useRef<HTMLSpanElement | null>(null);
  const boardRefProxy = useRef<ReturnType<typeof useSessionSync>["board"]>(null);
  const showToastRef = useRef<(text: string, opts?: ToastOptions) => void>(() => {});
  const triggerPopRef = useRef<(id: string, kind?: OrbKind) => void>(() => {});
  const stableShowToast = useCallback((text: string, opts?: ToastOptions) => showToastRef.current(text, opts), []);
  const stableTriggerPop = useCallback((id: string, kind?: OrbKind) => triggerPopRef.current(id, kind), []);
  const [activeBoardId, setActiveBoardId] = useState<string | null>(null);
  const execRightInsetRef = useRef<number>(0);

  const nav = useViewportNav(boardRefProxy, activeBoardId, stageRef, stableTriggerPop, selectSingleNode, execRightInsetRef);
  const { path, setPath, pathRef, viewport, viewportRef, pendingFocusNodeIdRef, initViewportForLayer, handleViewportChange } = nav;

  const resetCanvasUi = useCallback(() => {
    setPath([]);
    setSelectedIds(new Set());
    setEditingId(null);
    setSpotlightNodeId(null);
    preSpotlightVpRef.current = null;
  }, [preSpotlightVpRef, setEditingId, setPath, setSelectedIds, setSpotlightNodeId]);

  const session = useSessionSync({
    pathRef, setPath, pendingFocusNodeIdRef, showToast: stableShowToast, triggerPop: stableTriggerPop,
    onInitBoardViewport: initViewportForLayer, onViewportChange: handleViewportChange,
    onClearSelectionAndEditing: clearSelectionAndEditing, onResetCanvasUi: resetCanvasUi,
    onPrepareJump: handlePrepareJump, onSelectNode: selectSingleNode, isEditing: Boolean(editingId),
  });
  const { board, boardRef, mutateBoard } = session;
  useLayoutEffect(() => { boardRefProxy.current = board; }, [board]);
  useEffect(() => { setActiveBoardId(board?.id ?? null); }, [board?.id]);

  const crumbs = useMemo(() => (board ? resolveLayerChain(board, path) : []), [board, path]);
  const currentCrumb = crumbs[crumbs.length - 1] ?? null;
  const currentLayer = useMemo(
    () => currentCrumb?.layer ?? { nodes: [], edges: [], viewport: DEFAULT_VIEWPORT },
    [currentCrumb]
  );

  const prefs = useAppShellPrefs(currentLayer, path.length, handleViewportChange);
  const { triggerPop, triggerLayerAnim } = prefs;
  useLayoutEffect(() => {
    showToastRef.current = prefs.showToast;
    triggerPopRef.current = triggerPop;
  }, [prefs.showToast, triggerPop]);

  const spotlightChain = useMemo(() => {
    if (!spotlightNodeId || !currentLayer.nodes.some((n) => n.id === spotlightNodeId)) return null;
    return collectCausalChain(currentLayer, spotlightNodeId);
  }, [currentLayer, spotlightNodeId]);

  const spotlightAnchorNode = useMemo(
    () => (spotlightNodeId ? currentLayer.nodes.find((n) => n.id === spotlightNodeId) ?? null : null),
    [currentLayer.nodes, spotlightNodeId]
  );

  const handleEnterSubCanvas = useCallback(
    (nodeId: string) => {
      resetForLayerJump();
      setPath((prev) => [...prev, nodeId]);
      triggerLayerAnim("in");
    },
    [resetForLayerJump, setPath, triggerLayerAnim]
  );

  const handleJumpDepth = useCallback(
    (depth: number) => {
      resetForLayerJump();
      setPath((prev) => prev.slice(0, depth));
      triggerLayerAnim("out");
    },
    [resetForLayerJump, setPath, triggerLayerAnim]
  );

  const showCanvasChrome = !(isMobile && prefs.mobileView === "list");
  const layerTopology = useMemo(() => analyzeLayerTopology(currentLayer), [currentLayer]);
  const effectiveLens: CanvasLens =
    canvasLens === "frontier" && !layerTopology.hasDependencyFlow ? "all" : canvasLens;
  const focusOnly = effectiveLens === "focus";

  const handleOpenDeadlineBatch = useCallback(
    (ids: string[], rect: DOMRect) => {
      const shared = currentLayer.nodes.find((n) => ids.includes(n.id) && n.deadline)?.deadline;
      setDeadlinePop({ nodeIds: ids, current: shared, anchor: snapshotDomRect(rect) });
    },
    [currentLayer.nodes, setDeadlinePop]
  );

  const actions = useBoardActions({
    boardRef, stageRef, smoothPanToRef, preSpotlightVpRef, path, crumbs, currentLayer, viewportRef, selectedIds,
    focusOnly, spotlightNodeId, spotlightChain, setSelectedIds, setEditingId, setEditOverrideText, setNewEditingId,
    setFocusOnly, setSpotlightNodeId, mutateBoard, onViewportChange: handleViewportChange,
    onOpenDeadlineBatch: handleOpenDeadlineBatch, showToast: prefs.showToast,
  });

  const orbs = useOrbInteraction({
    stageRef, path, currentLayer, selectedIds, mutateBoard, triggerPop: prefs.triggerPop, showToast: prefs.showToast,
  });

  const portal = usePortalActions({
    board, boardRef, boards: session.boards, path, currentLayer, viewportRef,
    isOffline: session.isOffline, authReady: session.authState === "ready", bootPending: session.bootPending,
    mutateBoard, setSelectedIds, onSelectBoard: session.handleSelectBoard,
    onJumpToHit: (hit) => void session.handleJumpToSearchHit(hit, handlePrepareJump, selectSingleNode),
    onApplyRestoredBoard: (restored, summary) =>
      session.handleApplyRestoredBoard(restored, summary, { activate: false, toastText: t("toast.restoredBoard", { name: restored.name }) }),
    showToast: prefs.showToast,
  });

  const clipboard = useCardClipboard({
    authState: session.authState, boardRef, isOfflineRef: session.isOfflineRef, viewportRef, path,
    currentLayer, selectedIds, editingId, cmdOpen, helpOpen: helpOpen || Boolean(aiComposeTarget) || Boolean(portal.pickerTarget),
    setSelectedIds, mutateBoard, onDeleteNodes: actions.handleDeleteNodes,
    onInsertPortal: portal.insertPortalCard, showToast: prefs.showToast,
  });

  const { toggleOrbOnIds } = orbs;
  const { handleDeleteNodes, exitSpotlight } = actions;
  const handleToggleDoneSingle = useCallback((id: string) => toggleOrbOnIds([id], "done"), [toggleOrbOnIds]);
  const handleToggleCoreSingle = useCallback((id: string) => toggleOrbOnIds([id], "core"), [toggleOrbOnIds]);
  const handleDeleteSingle = useCallback((id: string) => handleDeleteNodes([id]), [handleDeleteNodes]);
  const handleToggleFocusOnly = useCallback(() => {
    if (spotlightNodeId) exitSpotlight();
    setCanvasLens((prev) => {
      if (isMobile || !layerTopology.hasDependencyFlow) {
        return prev === "focus" ? "all" : "focus";
      }
      if (prev === "all") return "focus";
      if (prev === "focus") return "frontier";
      return "all";
    });
  }, [exitSpotlight, isMobile, layerTopology.hasDependencyFlow, setCanvasLens, spotlightNodeId]);

  useMobileCanvasKeyboardPan({
    enabled: isMobile && prefs.mobileView === "canvas" && Boolean(editingId),
    editingId, viewportHeight: visualKb.height, stageRef, viewportRef, onViewportChange: handleViewportChange,
  });

  const sourcesCtrl = useBoardSources({
    authState: session.authState, bootPending: session.bootPending, bootstrapSeed: session.bootstrapSeed, isOffline: session.isOffline, boardId: board?.id ?? null, showToast: prefs.showToast,
  });

  const ai = useAiGenerate({
    authState: session.authState, bootPending: session.bootPending, bootstrapStatus: session.bootstrapSeed?.aiStatus, bootstrapSeq: session.bootstrapSeed?.seq, isOffline: session.isOffline, isMobile, boardId: board?.id ?? null,
    boardRef, stageRef, path, pathRef, selectedIds, mutateBoard, onSelectIds: setSelectedIds,
    onCreateBoard: session.handleCreateBoard, onSelectBoard: session.handleSelectBoard,
    onEnterSubCanvas: handleEnterSubCanvas, onViewportChange: handleViewportChange,
    onSourcesUpdated: sourcesCtrl.setSourcesForBoard, onReopenCompose: setAiComposeTarget, showToast: prefs.showToast,
  });
  const activeReviewOnLayer =
    ai.patchReview && ai.patchReview.boardId === board?.id && ai.patchReview.targetPath.join("/") === path.join("/")
      ? ai.patchReview
      : null;
  const aiReviewAddedIds = useMemo(() => (activeReviewOnLayer ? new Set(activeReviewOnLayer.addedIds) : null), [activeReviewOnLayer]);
  const aiReviewUpdatedIds = useMemo(() => (activeReviewOnLayer ? new Set(activeReviewOnLayer.updatedIds) : null), [activeReviewOnLayer]);

  const execPanel = useExecutionPanel({
    board, boardRef, isMobile, isOffline: session.isOffline, pathRef, viewportRef, setPath,
    pendingFocusNodeIdRef, smoothPanToRef, rightInsetPxRef: execRightInsetRef, stageRef,
    flushSave: session.flushSave, mutateBoard,
    onJumpCrossBoard: (hit) => session.handleJumpToSearchHit(hit, handlePrepareJump, selectSingleNode),
    onQuickToggleDoneRemote: session.handleQuickToggleDoneFromPalette,
    onViewportChange: handleViewportChange, onPrepareJump: handlePrepareJump,
    onSelectNode: selectSingleNode, triggerPop, triggerLayerAnim, showToast: prefs.showToast,
  });

  const isEmptyLayer = currentLayer.nodes.length === 0 && (currentLayer.frames?.length ?? 0) === 0;
  const imageExport = useCanvasImageExport({
    stageRef, boardName: board?.name ?? "DeskFlow", layerTitle: currentCrumb?.title ?? board?.name ?? t("common.canvas"),
    currentLayer, focusOnly, spotlightChain, showToast: prefs.showToast,
  });
  const canUseAi = Boolean(ai.enabled && !session.isOffline);
  useShareTarget({
    ready: session.authState === "ready" && Boolean(board), isMobile, canUseAi, isEmptyLayer,
    onOpenAiCompose: setAiComposeTarget, onQuickAddCard: (text) => actions.handleQuickAddCard(text),
    onChangeMobileView: prefs.handleChangeMobileView, onSetFocusOnly: setFocusOnly, onClearSelection: clearSelectionAndEditing,
    onCreateDesktopCard: () => actions.createCardAt(-Math.round(viewportRef.current.x / viewportRef.current.scale) - 34, -Math.round(viewportRef.current.y / viewportRef.current.scale) - 23),
    showToast: prefs.showToast,
  });
  useMobileBackHistory({
    enabled: session.authState === "ready", isMobile, ui, pathLength: path.length,
    onExitSpotlight: actions.exitSpotlight, onJumpDepth: handleJumpDepth,
  });
  useEditDraftRecovery({
    ready: session.authState === "ready", board, path, editingId, setPath, mutateBoard,
    onSelectNode: selectSingleNode, showToast: prefs.showToast,
  });
  const parentNodeText = currentCrumb?.node ? htmlToPlainText(currentCrumb.node.html).trim() : "";
  const expandableSelectedNode = useMemo(() => {
    if (selectedIds.size !== 1) return null;
    const [onlyId] = selectedIds;
    const node = currentLayer.nodes.find((n) => n.id === onlyId);
    return node && (node.children?.nodes.length ?? 0) === 0 ? node : null;
  }, [currentLayer.nodes, selectedIds]);
  const openAiTopBar = useCallback(() => {
    const canPatch = !isEmptyLayer;
    if (expandableSelectedNode) {
      setAiComposeTarget({
        mode: "expand_node", canPatch, selectedCount: selectedIds.size,
        nodeId: expandableSelectedNode.id, nodeTitle: expandableSelectedNode.title,
        nodeText: htmlToPlainText(expandableSelectedNode.html).trim(),
      });
    } else if (canPatch) {
      setAiComposeTarget({ mode: "patch_layer", canPatch: true, selectedCount: selectedIds.size });
    } else {
      setAiComposeTarget({ mode: "board" });
    }
  }, [expandableSelectedNode, isEmptyLayer, selectedIds.size, setAiComposeTarget]);

  const canTransferCards = !session.isOffline && !session.isDemo && session.boards.length > 1;
  const openTransferModal = useCallback(
    (ids: string[]) => {
      if (ids.length > 0 && canTransferCards) setTransferNodeIds(ids);
    },
    [canTransferCards, setTransferNodeIds]
  );

  const setPromoteTargetDepth = useUiTransientStore((s) => s.setPromoteTargetDepth);
  const setMobileListScrolled = useUiTransientStore((s) => s.setMobileListScrolled);
  const viewOps = useMemo(() => ({
    onViewportChange: handleViewportChange, onSelectIds: setSelectedIds,
    onFitView: actions.handleFitView, onResetZoom100: actions.handleResetZoom100,
    onToggleMobileZoom: actions.handleToggleMobileZoom,
  }), [actions.handleFitView, actions.handleResetZoom100, actions.handleToggleMobileZoom, handleViewportChange, setSelectedIds]);
  const nodeOps = useMemo(() => ({
    onStartEdit: handleStartEditNode, onCommitEdit: actions.handleCommitEdit,
    onCancelEdit: actions.handleCancelEdit, onTabBranch: actions.handleTabBranch,
    onToggleReadCheckbox: actions.handleToggleReadCheckbox, onCreateCardAt: actions.handleCreateCardPlain,
    onSpawnFromPort: actions.spawnFromPort, onCommitMoveNodes: actions.handleCommitMoveNodes, onResizeNode: actions.handleResizeNode,
    onPromoteHoverChange: setPromoteTargetDepth, onPromoteNodesToAncestor: actions.handlePromoteNodesToAncestor,
    onAbsorbNodesIntoCard: actions.handleAbsorbNodesIntoCard, onSetShape: actions.handleSetShape,
    onCycleShape: actions.handleCycleShape, onCycleShapeBatch: actions.handleCycleShapeBatch,
    onAutoLayoutBatch: actions.handleAutoLayoutBatch, onAlignNodesBatch: actions.handleAlignNodesBatch,
    onWrapNodesIntoParent: actions.handleWrapNodesIntoParent, onGroupIntoFrame: actions.handleGroupSelectedIntoFrame,
    onToggleSpotlight: actions.handleToggleSpotlight, onEnterSubCanvas: handleEnterSubCanvas,
    onDeleteNodes: actions.handleDeleteNodes, onTransferNodes: canTransferCards ? openTransferModal : undefined,
    onOpenDeadline: handleOpenSingleDeadline, onSetDeadline: (id: string, iso: string | undefined) => actions.handleApplyDeadline([id], iso),
    onOpenDeadlineBatch: handleOpenDeadlineBatch,
    onStampNode: orbs.handleStampSingleNode, onClearStamp: orbs.handleClearStamp,
    onOpenPortal: portal.openPortal, onRebindPortal: portal.openRebindPortalPicker,
    onConvertPortalToCard: portal.convertPortalToCard, onRestorePortalTrash: portal.restorePortalTrash,
    onOpenPortalPickerForNode: portal.openRebindPortalPicker,
  }), [
    actions, canTransferCards, handleEnterSubCanvas, handleOpenDeadlineBatch, handleOpenSingleDeadline,
    handleStartEditNode, openTransferModal, orbs.handleClearStamp, orbs.handleStampSingleNode,
    portal.convertPortalToCard, portal.openPortal, portal.openRebindPortalPicker, portal.restorePortalTrash, setPromoteTargetDepth,
  ]);
  const edgeOps = useMemo(() => ({
    onToggleEdge: actions.handleToggleEdge, onUpdateEdgeLabel: actions.handleUpdateEdgeLabel,
    onToggleEdgeRouting: actions.handleToggleEdgeRouting, onToggleEdgeDashed: actions.handleToggleEdgeDashed,
    onBendEdge: actions.handleBendEdge, onResetEdgeBend: actions.handleResetEdgeBend, onDeleteEdge: actions.handleDeleteEdge,
  }), [actions]);
  const frameOps = useMemo(() => ({
    onMoveFrame: actions.handleMoveFrame, onResizeFrame: actions.handleResizeFrame,
    onFitFrameToContent: actions.handleFitFrameToContent, onRenameFrame: actions.handleRenameFrame,
    onSetFrameTint: actions.handleSetFrameTint, onToggleFramePinned: actions.handleToggleFramePinned,
    onToggleFrameCollapsed: actions.handleToggleFrameCollapsed, onCreateEmptyFrame: () => actions.handleCreateEmptyFrame(),
    onDeleteFrame: actions.handleDeleteFrame,
  }), [actions]);

  useKeyboardShortcuts({
    authState: session.authState, editingId, cmdOpen, helpOpen: helpOpen || sourcesOpen || Boolean(aiComposeTarget) || Boolean(transferNodeIds) || Boolean(portal.pickerTarget), deadlinePopOpen: Boolean(deadlinePop),
    canvasNavEnabled: showCanvasChrome && !drawerOpen, activeOrb: orbs.activeOrb, focusOnly, spotlightNodeId, spotlightChain, selectedIds, path, currentLayer, viewportRef, stageRef,
    setCmdOpen, setHelpOpen, closeDeadlinePop, setActiveOrb: orbs.setActiveOrb, setSelectedIds,
    setEditingId, setEditOverrideText, setNewEditingId, onCopySelected: clipboard.copySelectedNodes,
    onUndo: session.handleUndo, onRedo: session.handleRedo, onFitView: actions.handleFitView,
    onViewportChange: handleViewportChange, onExitSpotlight: actions.exitSpotlight,
    onJumpDepth: handleJumpDepth, onDeleteNodes: actions.handleDeleteNodes,
    onApplyOrbToIds: orbs.applyOrbToIds, onToggleOrbOnIds: orbs.toggleOrbOnIds,
    onToggleExecPanel: !isMobile ? execPanel.toggleExecOpen : undefined,
    onOpenAiCompose: canUseAi && !ai.busy ? openAiTopBar : undefined,
    onToggleSpotlight: actions.handleToggleSpotlight,
    onSpawnSiblingAfter: actions.spawnSiblingAfter, onSpawnCardBelow: actions.spawnCardBelow, onCreateCardAt: actions.createCardAt,
    onSpawnBranchFrom: actions.spawnBranchFrom, onGroupIntoFrame: () => actions.handleGroupSelectedIntoFrame(),
    onCreateEmptyFrame: () => actions.handleCreateEmptyFrame(), onNavigateDirection: actions.handleNavigateDirection,
    onExtendDirection: actions.handleExtendDirection, onStartKbLink: actions.handleStartKbLink,
    onStepKbLink: actions.handleStepKbLink, onConfirmKbLink: actions.handleToggleEdge,
  });

  const aiSubmitCurrentLayer = useCallback(
    (text: string) => {
      if (isEmptyLayer) {
        void (path.length > 0 ? ai.expandCurrentSubCanvas(text) : ai.generateOnCurrentBoard(text));
      } else {
        void ai.patchCurrentLayer(text);
      }
    },
    [ai, isEmptyLayer, path.length]
  );

  const aiEmptySlot =
    board && canUseAi && showCanvasChrome && isEmptyLayer && !editingId ? (
      <EmptyCanvasPrompt
        mode={path.length > 0 ? "expand_node" : "board"}
        busy={ai.busy}
        busyStage={ai.busyStage}
        error={ai.error}
        allowEmptySubmit={parentNodeText.length >= 6}
        variant="canvas"
        onSubmit={(text) => void (path.length > 0 ? ai.expandCurrentSubCanvas(text) : ai.generateOnCurrentBoard(text))}
        onCancel={() => void ai.cancelJob()}
        onClearError={ai.clearError}
      />
    ) : null;

  const appCls = `df-app theme-${prefs.theme}${isMobile ? " is-mobile" : ""}${visualKb.keyboardOpen ? " kb-open" : ""}`;
  if (session.authState === "checking") return <BootGateScreen className={appCls} />;
  if (session.authState === "offline") return <OfflineGateScreen theme={prefs.theme} isMobile={isMobile} onRetry={() => void session.probeSession()} />;
  if (session.authState === "locked") return <div className={appCls}><LoginScreen onSuccess={session.handleLoginSuccess} onEnterDemo={session.handleEnterDemo} /></div>;

  return (
    <div className={appCls}>
      <WorkspaceStage
        board={board} path={path} crumbs={crumbs} currentCrumb={currentCrumb} currentLayer={currentLayer}
        layerTopology={layerTopology} effectiveLens={effectiveLens} focusOnly={focusOnly} isEmptyLayer={isEmptyLayer}
        showCanvasChrome={showCanvasChrome} isMobile={isMobile} isOffline={session.isOffline} isDemo={session.isDemo} onResetDemo={session.handleResetDemo} onExitDemo={session.handleLogout} theme={prefs.theme}
        mobileView={prefs.mobileView} visualKb={visualKb}
        stageRef={stageRef} viewport={viewport} viewportRef={viewportRef} zoomPctRef={zoomPctRef}
        smoothPanToRef={smoothPanToRef} emptySlot={aiEmptySlot} saveState={session.saveState}
        canUndo={session.canUndo} canRedo={session.canRedo} selectedIds={selectedIds} editingId={editingId}
        editOverrideText={editOverrideText} newEditingId={newEditingId} layerAnim={prefs.layerAnim}
        poppedId={prefs.poppedId} poppedKind={prefs.poppedKind} spotlightNodeId={spotlightNodeId}
        spotlightAnchorNode={spotlightAnchorNode} spotlightChain={spotlightChain} activeOrb={orbs.activeOrb}
        attachedOrbs={orbs.attachedOrbs}
        aiExpandTargetTitle={expandableSelectedNode ? (expandableSelectedNode.title.trim() || t("common.thisCard")) : null}
        aiBusy={ai.busy} aiBusyStage={ai.busyStage} aiError={ai.error}
        aiAllowEmptyExpand={parentNodeText.length >= 6}
        onAiSubmitCurrentLayer={canUseAi ? aiSubmitCurrentLayer : undefined}
        onClearAiError={ai.clearError}
        sourcesCount={sourcesCtrl.sources.length}
        aiReviewAddedIds={aiReviewAddedIds} aiReviewUpdatedIds={aiReviewUpdatedIds}
        exportingImage={imageExport.exportingImage} execPanelOpen={execPanel.execOpen}
        onChangeMobileView={prefs.handleChangeMobileView} onToggleDrawer={() => setDrawerOpen((v) => !v)}
        onOpenCommandPalette={() => setCmdOpen(true)}
        onOpenAiCompose={canUseAi ? openAiTopBar : undefined}
        onCancelAiJob={canUseAi ? () => void ai.cancelJob() : undefined}
        onOpenSources={sourcesCtrl.sources.length > 0 ? () => setSourcesOpen(true) : undefined}
        onJumpDepth={handleJumpDepth}
        onClickCurrentCrumb={() => { if (orbs.activeOrb) orbs.applyOrbToCurrentSubCanvas(orbs.activeOrb); }}
        onToggleFocusOnly={handleToggleFocusOnly}
        onToggleExecPanel={!isMobile ? execPanel.toggleExecOpen : undefined}
        onAutoLayout={actions.handleAutoLayout} onSweepDone={actions.handleSweepDone}
        onExportImage={() => void imageExport.exportCurrentLayerImage()}
        onUndo={session.handleUndo} onRedo={session.handleRedo}
        onSelectTheme={prefs.selectTheme} onToggleTheme={prefs.toggleTheme}
        onApplyOrbToCurrentSubCanvas={orbs.applyOrbToCurrentSubCanvas}
        onRenameFocalTitle={actions.handleRenameFocalTitle} onRenameBoard={session.handleRenameBoard} onOpenFocalDeadline={handleOpenFocalDeadline}
        onClickDockOrb={orbs.handleClickDockOrb} onOrbDragHover={orbs.handleOrbDragHover}
        onOrbDragDrop={orbs.handleOrbDragDrop} onOrbDragCancel={orbs.handleOrbDragCancel}
        onToggleDoneSingle={handleToggleDoneSingle} onToggleCoreSingle={handleToggleCoreSingle}
        onDeleteSingle={handleDeleteSingle} onQuickAddCard={actions.handleQuickAddCard}
        onJumpCrossBoard={(hit) => void session.handleJumpToSearchHit(hit, handlePrepareJump, selectSingleNode)}
        onQuickToggleDoneRemote={session.handleQuickToggleDoneFromPalette}
        onScrollHeaderChange={setMobileListScrolled}
        boards={session.boards} portalRelations={portal.relations} portalReturn={portal.activeReturn}
        backlinks={portal.backlinks} portalPickerOpen={Boolean(portal.pickerTarget)}
        portalPickerTitle={portal.pickerTarget?.mode === "rebind" ? t("portalPicker.titleRebind") : t("portalPicker.titleDefault")}
        onReturnPortalSource={portal.returnToSourceBoard} onJumpBacklink={portal.jumpToBacklink}
        onClosePortalPicker={portal.closePortalPicker} onSelectPortalFromPicker={portal.handleSelectPortalFromPicker}
        viewOps={viewOps} nodeOps={nodeOps} edgeOps={edgeOps} frameOps={frameOps}
      />

      <ErrorBoundary
        scope="overlays"
        resetKey={`${drawerOpen}:${cmdOpen}:${helpOpen}:${sourcesOpen}:${Boolean(aiComposeTarget)}:${execPanel.execOpen}`}
      >
        <AppOverlays
          isMobile={isMobile}
          chrome={{
            showCanvasChrome, localBoard: board, conflictRemoteBoard: session.conflictRemoteBoard,
            conflictBaseBoard: session.conflictBaseBoard, spotlightAnchorNode,
            spotlightChainSize: spotlightChain?.nodeIds.size ?? 0, deadlinePop, toast: prefs.toast,
            onResolveConflictLoadRemote: session.handleResolveConflictLoadRemote,
            onResolveConflictForceLocal: () => void session.handleResolveConflictForceLocal(),
            onResolveConflictMergeLocal: session.conflictBaseBoard
              ? (choices) => void session.handleResolveConflictMergeLocal(choices)
              : undefined,
            onExitSpotlight: actions.exitSpotlight,
            onSelectDeadline: (iso) => deadlinePop && actions.handleApplyDeadline(deadlinePop.nodeIds, iso),
            onCloseDeadline: closeDeadlinePop, onDismissToast: () => prefs.setToast(null),
            onUndo: session.handleUndo,
            onFlushAndReload: () => void session.flushSave().finally(() => window.location.reload()),
          }}
          drawer={{
            open: drawerOpen, isOffline: session.isOffline, isDemo: session.isDemo, onResetDemo: session.handleResetDemo, boards: session.boards,
            activeBoardId: board?.id ?? null, authUser: session.authUser,
            onClose: () => setDrawerOpen(false), onSelectBoard: session.handleSelectBoard,
            onCreateBoard: session.handleCreateBoard, onRenameBoard: session.handleRenameBoard,
            onCopyBoardMarkdown: (id) => void clipboard.handleCopyBoardMarkdown(id),
            onToggleArchive: session.handleToggleArchive, onDeleteBoard: session.handleDeleteBoard,
            onReorderBoards: (order) => void session.handleReorderBoards(order),
            onDuplicateBoard: (id, opts) => void session.handleDuplicateBoard(id, opts),
            onExportBoardJson: (id) => void session.handleExportBoardJson(id),
            onExportWorkspaceZip: () => void session.handleExportWorkspaceZip(),
            onImportBoardJson: (file) => void session.handleImportBoardJson(file),
            transferNodeIds, onCloseTransfer: () => setTransferNodeIds(null),
            onTransferCards: async (ids, targetBoardId) => { await session.handleTransferCards(ids, targetBoardId); setSelectedIds(new Set()); },
            onOpenTransferSelected: canTransferCards && selectedIds.size > 0 ? () => openTransferModal(Array.from(selectedIds)) : undefined,
            onApplyRestoredBoard: session.handleApplyRestoredBoard,
            onInsertPortalBoard: (b) => { portal.insertPortalCard({ boardId: b.id, fallbackTitle: b.name }); setDrawerOpen(false); },
            onOpenShortcuts: () => setHelpOpen(true), onLogout: session.handleLogout,
          }}
          palette={{
            cmdOpen, helpOpen, theme: prefs.theme, onCloseCmd: () => setCmdOpen(false), onCloseHelp: () => setHelpOpen(false),
            onJumpToHit: (hit) => void session.handleJumpToSearchHit(hit, handlePrepareJump, selectSingleNode),
            onQuickToggleDone: session.handleQuickToggleDoneFromPalette,
            onExportImage: showCanvasChrome ? () => void imageExport.exportCurrentLayerImage() : undefined,
            onAutoLayout: !isEmptyLayer ? actions.handleAutoLayout : undefined,
            onCreateEmptyFrame: showCanvasChrome ? () => actions.handleCreateEmptyFrame() : undefined,
            onSweepDone: currentLayer.nodes.some((n) => n.done) ? actions.handleSweepDone : undefined,
            onToggleTheme: prefs.toggleTheme, onOpenPortalPicker: portal.openCreatePortalPicker,
            onInsertPortal: portal.insertPortalCard, onNotify: prefs.showToast, selectionOps: actions.selectionOps,
          }}
          ai={{
            composeTarget: aiComposeTarget, busy: ai.busy, dailyLimit: ai.dailyLimit, remaining: ai.remaining,
            sourcesOpen, sources: sourcesCtrl.sources,
            sourcesLoading: sourcesCtrl.loading, activeBoardName: board?.name ?? "",
            onCreateBoard: canUseAi ? (p) => void ai.createBoardWithAi(p) : undefined,
            onOpenCompose: canUseAi ? openAiNewBoard : undefined,
            onCloseCompose: () => setAiComposeTarget(null),
            onSubmitExpand: (nodeId, prompt) => ai.expandCardIntoSubCanvas(nodeId, prompt),
            onSubmitPatch: (prompt) => void ai.patchCurrentLayer(prompt),
            onOpenSources: () => setSourcesOpen(true), onCloseSources: () => setSourcesOpen(false),
            onDeleteSource: (id) => void sourcesCtrl.deleteSource(id),
            patchReview: ai.patchReview,
            onAcceptPatchReview: ai.acceptPatchReview,
            onRejectPatchReview: ai.rejectPatchReview,
          }}
          execution={{
            open: execPanel.execOpen, scope: execPanel.execScope, loading: execPanel.workspaceLoading,
            plan: execPanel.executionPlan, activeBoard: board, currentPath: path, selectedIds,
            onChangeScope: execPanel.setExecScope, onJumpToItem: execPanel.handleJumpToItem,
            onJumpToOutlineNode: execPanel.handleJumpToNode, onJumpToOutlineStage: execPanel.handleJumpToStage,
            onEnterSubCanvasAtPath: execPanel.handleEnterSubCanvasAtPath, onToggleDone: execPanel.handleToggleDone,
            onToggleOutlineDone: execPanel.handleToggleDoneByNode, onClose: execPanel.closeExecPanel,
          }}
        />
      </ErrorBoundary>
    </div>
  );
};
