import React, { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import type {
  Board,
  BoardBacklink,
  BoardRelationsResponse,
  BoardSummary,
  CanvasLayer,
  CardNode,
  OrbKind,
  ViewportState,
} from "../../shared/types.js";
import type {
  CanvasLens,
  LayerBreadcrumb,
  LayerTopologyAnalysis,
  PortalReturnEntry,
  SmoothPanToFn,
} from "../domain/index.js";
import type { SaveState } from "../store/useBoardStore.js";
import type { ThemeId } from "../hooks/themeDefs.js";
import { TopBar } from "./TopBar.js";
import { OpticalDock } from "./OpticalDock.js";
import { FocalMasthead } from "./FocalMasthead.js";
import { ErrorBoundary } from "./ErrorBoundary.js";
import { ValuePresence } from "./Presence.js";
import { useWorkspaceActions } from "./WorkspaceActionsContext.js";
import { useI18n } from "../hooks/useLocale.js";
import { useUiTransientStore } from "../store/useUiTransientStore.js";
import { useWorkspaceUiStore } from "../store/useWorkspaceUiStore.js";

const InfiniteCanvas = lazy(() =>
  import("../canvas/InfiniteCanvas.js").then((m) => ({ default: m.InfiniteCanvas }))
);
const MobileListView = lazy(() =>
  import("./MobileListView.js").then((m) => ({ default: m.MobileListView }))
);
const CardReaderPopover = lazy(() =>
  import("./CardReaderPopover.js").then((m) => ({ default: m.CardReaderPopover }))
);
const PortalPickerModal = lazy(() =>
  import("./PortalPickerModal.js").then((m) => ({ default: m.PortalPickerModal }))
);
const DemoPill = lazy(() =>
  import("./DemoPill.js").then((m) => ({ default: m.DemoPill }))
);

export interface WorkspaceStageProps {
  board: Board | null;
  path: string[];
  crumbs: LayerBreadcrumb[];
  currentCrumb: LayerBreadcrumb | null;
  currentLayer: CanvasLayer;
  layerTopology: LayerTopologyAnalysis;
  effectiveLens: CanvasLens;
  focusOnly: boolean;
  isEmptyLayer: boolean;
  showCanvasChrome: boolean;
  isMobile: boolean;
  isOffline: boolean;
  isDemo?: boolean;
  theme: ThemeId;
  mobileView: "list" | "canvas";
  visualKb: { height: number; keyboardOpen: boolean };
  stageRef: React.RefObject<HTMLDivElement | null>;
  viewport: ViewportState;
  viewportRef: React.MutableRefObject<ViewportState>;
  zoomPctRef: React.RefObject<HTMLSpanElement | null>;
  smoothPanToRef: React.MutableRefObject<SmoothPanToFn | null>;
  emptySlot: React.ReactNode;
  saveState: SaveState;
  canUndo: boolean;
  canRedo: boolean;
  layerAnim: "in" | "out" | "fade" | null;
  poppedId: string | null;
  poppedKind?: OrbKind | null;
  spotlightAnchorNode: CardNode | null;
  spotlightChain: { nodeIds: Set<string>; edgeIds: Set<string> } | null;
  activeOrb: OrbKind | null;
  attachedOrbs: Set<OrbKind>;
  aiExpandTargetTitle: string | null;
  aiBusy: boolean;
  aiBusyStage?: string | null;
  aiError?: string | null;
  aiAllowEmptyExpand?: boolean;
  sourcesCount: number;
  aiReviewAddedIds: Set<string> | null;
  aiReviewUpdatedIds: Set<string> | null;
  exportingImage: boolean;
  execPanelOpen: boolean;
  boards?: BoardSummary[];
  portalRelations?: BoardRelationsResponse | null;
  portalReturn?: PortalReturnEntry | null;
  backlinks?: BoardBacklink[];
  portalPickerOpen?: boolean;
  portalPickerTitle?: string;
}

export const WorkspaceStage: React.FC<WorkspaceStageProps> = (p) => {
  const { t } = useI18n();
  const { viewOps, nodeOps, edgeOps, frameOps, stageOps } = useWorkspaceActions();
  const prevBoardIdRef = useRef<string | null>(null);
  const [boardFade, setBoardFade] = useState(false);
  const cardReader = useUiTransientStore((s) => s.cardReader);
  const closeCardReader = useUiTransientStore((s) => s.closeCardReader);
  const selectedIds = useWorkspaceUiStore((s) => s.selectedIds);
  const editingId = useWorkspaceUiStore((s) => s.editingId);
  const editOverrideText = useWorkspaceUiStore((s) => s.editOverrideText);
  const newEditingId = useWorkspaceUiStore((s) => s.newEditingId);
  const spotlightNodeId = useWorkspaceUiStore((s) => s.spotlightNodeId);
  const pathKey = p.path.join("/");

  useEffect(() => {
    closeCardReader();
  }, [closeCardReader, p.board?.id, editingId, p.mobileView, pathKey]);

  const activeReader = useMemo(() => {
    if (!cardReader || editingId) return null;
    const node = p.currentLayer.nodes.find((n) => n.id === cardReader.nodeId);
    return node ? { node, anchor: cardReader.anchor } : null;
  }, [cardReader, editingId, p.currentLayer.nodes]);

  useEffect(() => {
    const curId = p.board?.id ?? null;
    if (prevBoardIdRef.current && curId && prevBoardIdRef.current !== curId) {
      setBoardFade(true);
      const timer = window.setTimeout(() => setBoardFade(false), 180);
      prevBoardIdRef.current = curId;
      return () => window.clearTimeout(timer);
    }
    prevBoardIdRef.current = curId;
  }, [p.board?.id]);

  // Prefetch the active stage chunk in parallel with session boot.
  useEffect(() => {
    if (p.isMobile && p.mobileView === "list") {
      void import("./MobileListView.js").catch(() => {});
    } else {
      void import("../canvas/InfiniteCanvas.js").catch(() => {});
    }
  }, [p.isMobile, p.mobileView]);

  const effectiveLayerAnim = p.layerAnim ?? (boardFade ? "fade" : null);
  const canvasNodeOps = useMemo(
    () => ({ ...nodeOps, onClickOrb: stageOps.onClickDockOrb }),
    [nodeOps, stageOps.onClickDockOrb]
  );
  const quietFallback = <div className="df-boot-stage is-quiet" aria-hidden="true" />;

  return (
  <>
    <TopBar
      crumbs={p.crumbs}
      focusOnly={p.focusOnly}
      canvasLens={p.effectiveLens}
      layerTopology={p.layerTopology}
      hasDoneInLayer={p.currentLayer.nodes.some((n) => n.done)}
      hasCanvasContent={!p.isEmptyLayer}
      exportingImage={p.exportingImage}
      canUndo={p.canUndo}
      canRedo={p.canRedo}
      selectedCount={selectedIds.size}
      scale={p.viewport.scale}
      theme={p.theme}
      saveState={p.saveState}
      isOffline={p.isOffline}
      isMobile={p.isMobile}
      mobileView={p.mobileView}
      onChangeMobileView={stageOps.onChangeMobileView}
      onToggleDrawer={useWorkspaceUiStore.getState().toggleDrawer}
      onOpenCommandPalette={() => useWorkspaceUiStore.getState().setCmdOpen(true)}
      aiExpandTargetTitle={p.aiExpandTargetTitle}
      aiBusy={p.aiBusy}
      aiBusyStage={p.aiBusyStage}
      sourcesCount={p.sourcesCount}
      onOpenAiCompose={stageOps.onOpenAiCompose}
      onCancelAiJob={stageOps.onCancelAiJob}
      onOpenSources={stageOps.onOpenSources}
      onJumpDepth={stageOps.onJumpDepth}
      onClickCurrentCrumb={stageOps.onClickCurrentCrumb}
      onToggleFocusOnly={stageOps.onToggleFocusOnly}
      execPanelOpen={p.execPanelOpen}
      onToggleExecPanel={stageOps.onToggleExecPanel}
      onAutoLayout={stageOps.onAutoLayout}
      onCreateEmptyFrame={frameOps.onCreateEmptyFrame}
      onSweepDone={stageOps.onSweepDone}
      onExportImage={stageOps.onExportImage}
      onUndo={stageOps.onUndo}
      onRedo={stageOps.onRedo}
      onResetZoom={viewOps.onFitView ?? (() => undefined)}
      onSelectTheme={stageOps.onSelectTheme}
      onToggleTheme={stageOps.onToggleTheme}
      portalReturn={p.portalReturn}
      onReturnPortalSource={stageOps.onReturnPortalSource}
      backlinks={p.backlinks}
      onJumpBacklink={stageOps.onJumpBacklink}
    />

    {p.showCanvasChrome && p.currentCrumb?.node && <div className="df-room-vignette" />}

    {p.showCanvasChrome && !p.spotlightAnchorNode && p.currentCrumb?.node && (
      <FocalMasthead
        currentCrumb={p.currentCrumb}
        parentCrumbTitle={p.crumbs[p.crumbs.length - 2]?.title || t("common.rootBoard")}
        backDepth={p.path.length - 1}
        activeOrb={p.activeOrb}
        onJumpDepth={stageOps.onJumpDepth}
        onApplyOrbToCurrentSubCanvas={stageOps.onApplyOrbToCurrentSubCanvas}
        onRenameFocalTitle={stageOps.onRenameFocalTitle}
        onOpenFocalDeadline={stageOps.onOpenFocalDeadline}
      />
    )}

    {p.board && p.isMobile && p.mobileView === "list" && (
      <ErrorBoundary scope="canvas" resetKey={`${p.board.id}:${p.path.join("/")}:list`}>
        <Suspense fallback={quietFallback}>
          <MobileListView
            activeBoard={p.board}
            isOffline={p.isOffline}
            layer={p.currentLayer}
            crumbs={p.crumbs}
            focusOnly={p.focusOnly}
            attachedOrbs={p.attachedOrbs}
            viewportHeight={p.visualKb.height}
            keyboardOpen={p.visualKb.keyboardOpen}
            onRenameTitle={(next) => {
              if (p.crumbs.length > 1) stageOps.onRenameFocalTitle(next);
              else if (p.board) stageOps.onRenameBoard?.(p.board.id, next);
            }}
            boards={p.boards}
            portalRelations={p.portalRelations}
            inlineAi={
              stageOps.onAiSubmitCurrentLayer
                ? {
                    busy: p.aiBusy,
                    busyStage: p.aiBusyStage,
                    error: p.aiError,
                    allowEmptySubmit: p.aiAllowEmptyExpand,
                  }
                : undefined
            }
          />
        </Suspense>
      </ErrorBoundary>
    )}

    {p.board && p.showCanvasChrome && (
      <ErrorBoundary scope="canvas" resetKey={`${p.board.id}:${p.path.join("/")}:canvas`}>
        <Suspense fallback={quietFallback}>
          <InfiniteCanvas
          layer={p.currentLayer}
          viewport={p.viewport}
          viewportRef={p.viewportRef}
          zoomPctRef={p.zoomPctRef}
          smoothPanToRef={p.smoothPanToRef}
          stageRef={p.stageRef}
          emptySlot={p.emptySlot}
          ui={{
            layerAnim: effectiveLayerAnim,
            selectedIds: selectedIds,
            editingId: editingId,
            editOverrideText: editOverrideText,
            newEditingId: newEditingId,
            focusOnly: p.focusOnly,
            canvasLens: p.effectiveLens,
            layerTopology: p.layerTopology,
            spotlightNodeId: spotlightNodeId,
            spotlightChain: p.spotlightChain,
            activeOrb: p.activeOrb,
            attachedOrbs: p.attachedOrbs,
            poppedId: p.poppedId,
            poppedKind: p.poppedKind,
            aiReviewAddedIds: p.aiReviewAddedIds,
            aiReviewUpdatedIds: p.aiReviewUpdatedIds,
            hasMasthead: p.path.length > 0,
            isMobile: p.isMobile,
            theme: p.theme,
            disableViewportCulling: p.exportingImage,
            boards: p.boards,
            portalRelations: p.portalRelations,
          }}
          viewOps={viewOps}
          nodeOps={canvasNodeOps}
          edgeOps={edgeOps}
          frameOps={frameOps}
        />
        </Suspense>
      </ErrorBoundary>
    )}

    {!p.isMobile && p.isDemo && stageOps.onResetDemo && stageOps.onExitDemo && (
      <Suspense fallback={null}>
        <DemoPill onReset={stageOps.onResetDemo} onLogin={stageOps.onExitDemo} />
      </Suspense>
    )}

    {!p.isMobile && (
      <OpticalDock
        activeOrb={p.activeOrb}
        selectedCount={selectedIds.size}
        attachedOrbs={p.attachedOrbs}
        disableDrag={false}
        onClickOrb={stageOps.onClickDockOrb}
        onOrbDragHover={stageOps.onOrbDragHover}
        onOrbDragDrop={stageOps.onOrbDragDrop}
        onOrbDragCancel={stageOps.onOrbDragCancel}
      />
    )}

    <ValuePresence value={activeReader} exitMs={100}>
      {(reader) => (
        <Suspense fallback={null}>
          <CardReaderPopover
            node={reader.node}
            anchor={reader.anchor}
            isMobile={p.isMobile}
            onClose={closeCardReader}
            onStartEdit={nodeOps.onStartEdit}
            onToggleReadCheckbox={nodeOps.onToggleReadCheckbox}
            onEnterSubCanvas={nodeOps.onEnterSubCanvas}
            onOpenDeadline={nodeOps.onOpenDeadline}
          />
        </Suspense>
      )}
    </ValuePresence>

    {p.portalPickerOpen && stageOps.onClosePortalPicker && stageOps.onSelectPortalFromPicker && (
      <Suspense fallback={null}>
        <PortalPickerModal
          open
          isOffline={p.isOffline}
          boards={p.boards ?? []}
          activeBoardId={p.board?.id ?? null}
          title={p.portalPickerTitle}
          onClose={stageOps.onClosePortalPicker}
          onSelect={stageOps.onSelectPortalFromPicker}
        />
      </Suspense>
    )}
  </>
  );
};
