import React, { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import type {
  Board,
  BoardBacklink,
  BoardRelationsResponse,
  BoardSummary,
  CanvasLayer,
  CardNode,
  CardPortalRef,
  OrbKind,
  SearchHit,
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
import type {
  InfiniteCanvasEdgeOps,
  InfiniteCanvasFrameOps,
  InfiniteCanvasNodeOps,
  InfiniteCanvasViewOps,
} from "../canvas/canvasTypes.js";
import { TopBar } from "./TopBar.js";
import { OpticalDock } from "./OpticalDock.js";
import { FocalMasthead } from "./FocalMasthead.js";
import { ErrorBoundary } from "./ErrorBoundary.js";
import { ValuePresence } from "./Presence.js";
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
  onResetDemo?: () => void;
  onExitDemo?: () => void;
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
  onAiSubmitCurrentLayer?: (prompt: string) => void;
  onClearAiError?: () => void;
  sourcesCount: number;
  aiReviewAddedIds: Set<string> | null;
  aiReviewUpdatedIds: Set<string> | null;
  exportingImage: boolean;
  execPanelOpen: boolean;
  viewOps: InfiniteCanvasViewOps;
  nodeOps: InfiniteCanvasNodeOps;
  edgeOps: InfiniteCanvasEdgeOps;
  frameOps: InfiniteCanvasFrameOps;
  onChangeMobileView: (mode: "list" | "canvas") => void;
  onOpenAiCompose?: () => void;
  onCancelAiJob?: () => void;
  onOpenSources?: () => void;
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
  boards?: BoardSummary[];
  portalRelations?: BoardRelationsResponse | null;
  portalReturn?: PortalReturnEntry | null;
  backlinks?: BoardBacklink[];
  portalPickerOpen?: boolean;
  portalPickerTitle?: string;
  onReturnPortalSource?: () => void;
  onJumpBacklink?: (bl: BoardBacklink) => void;
  onClosePortalPicker?: () => void;
  onSelectPortalFromPicker?: (ref: CardPortalRef) => void;
}

export const WorkspaceStage: React.FC<WorkspaceStageProps> = (p) => {
  const { t } = useI18n();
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
    () => ({ ...p.nodeOps, onClickOrb: p.onClickDockOrb }),
    [p.nodeOps, p.onClickDockOrb]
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
      onChangeMobileView={p.onChangeMobileView}
      onToggleDrawer={useWorkspaceUiStore.getState().toggleDrawer}
      onOpenCommandPalette={() => useWorkspaceUiStore.getState().setCmdOpen(true)}
      aiExpandTargetTitle={p.aiExpandTargetTitle}
      aiBusy={p.aiBusy}
      aiBusyStage={p.aiBusyStage}
      sourcesCount={p.sourcesCount}
      onOpenAiCompose={p.onOpenAiCompose}
      onCancelAiJob={p.onCancelAiJob}
      onOpenSources={p.onOpenSources}
      onJumpDepth={p.onJumpDepth}
      onClickCurrentCrumb={p.onClickCurrentCrumb}
      onToggleFocusOnly={p.onToggleFocusOnly}
      execPanelOpen={p.execPanelOpen}
      onToggleExecPanel={p.onToggleExecPanel}
      onAutoLayout={p.onAutoLayout}
      onCreateEmptyFrame={p.frameOps.onCreateEmptyFrame}
      onSweepDone={p.onSweepDone}
      onExportImage={p.onExportImage}
      onUndo={p.onUndo}
      onRedo={p.onRedo}
      onResetZoom={p.viewOps.onFitView ?? (() => undefined)}
      onSelectTheme={p.onSelectTheme}
      onToggleTheme={p.onToggleTheme}
      portalReturn={p.portalReturn}
      onReturnPortalSource={p.onReturnPortalSource}
      backlinks={p.backlinks}
      onJumpBacklink={p.onJumpBacklink}
    />

    {p.showCanvasChrome && p.currentCrumb?.node && <div className="df-room-vignette" />}

    {p.showCanvasChrome && !p.spotlightAnchorNode && p.currentCrumb?.node && (
      <FocalMasthead
        currentCrumb={p.currentCrumb}
        parentCrumbTitle={p.crumbs[p.crumbs.length - 2]?.title || t("common.rootBoard")}
        backDepth={p.path.length - 1}
        activeOrb={p.activeOrb}
        onJumpDepth={p.onJumpDepth}
        onApplyOrbToCurrentSubCanvas={p.onApplyOrbToCurrentSubCanvas}
        onRenameFocalTitle={p.onRenameFocalTitle}
        onOpenFocalDeadline={p.onOpenFocalDeadline}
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
            selectedIds={selectedIds}
            editingId={editingId}
            focusOnly={p.focusOnly}
            attachedOrbs={p.attachedOrbs}
            viewportHeight={p.visualKb.height}
            keyboardOpen={p.visualKb.keyboardOpen}
            onToggleFocusOnly={p.onToggleFocusOnly}
            onSelectIds={p.viewOps.onSelectIds}
            onClickOrb={p.onClickDockOrb}
            onToggleDoneNode={p.onToggleDoneSingle}
            onToggleCoreNode={p.onToggleCoreSingle}
            onStartEdit={p.nodeOps.onStartEdit}
            onCommitEdit={p.nodeOps.onCommitEdit}
            onCancelEdit={p.nodeOps.onCancelEdit}
            onToggleReadCheckbox={p.nodeOps.onToggleReadCheckbox}
            onQuickAddCard={p.onQuickAddCard}
            onEnterSubCanvas={p.nodeOps.onEnterSubCanvas}
            onJumpDepth={p.onJumpDepth}
            onRenameTitle={(next) => {
              if (p.crumbs.length > 1) p.onRenameFocalTitle(next);
              else if (p.board) p.onRenameBoard?.(p.board.id, next);
            }}
            onOpenDeadline={p.nodeOps.onOpenDeadline}
            onTransferNode={p.nodeOps.onTransferNodes ? (id) => p.nodeOps.onTransferNodes?.([id]) : undefined}
            onDeleteNode={p.onDeleteSingle}
            onJumpCrossBoard={p.onJumpCrossBoard}
            onQuickToggleDoneRemote={p.onQuickToggleDoneRemote}
            boards={p.boards}
            portalRelations={p.portalRelations}
            onOpenPortal={p.nodeOps.onOpenPortal}
            onScrollHeaderChange={p.onScrollHeaderChange}
            inlineAi={
              p.onAiSubmitCurrentLayer
                ? {
                    busy: p.aiBusy,
                    busyStage: p.aiBusyStage,
                    error: p.aiError,
                    allowEmptySubmit: p.aiAllowEmptyExpand,
                    onSubmit: p.onAiSubmitCurrentLayer,
                    onCancel: p.onCancelAiJob,
                    onClearError: p.onClearAiError,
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
          viewOps={p.viewOps}
          nodeOps={canvasNodeOps}
          edgeOps={p.edgeOps}
          frameOps={p.frameOps}
        />
        </Suspense>
      </ErrorBoundary>
    )}

    {!p.isMobile && p.isDemo && p.onResetDemo && p.onExitDemo && (
      <Suspense fallback={null}>
        <DemoPill onReset={p.onResetDemo} onLogin={p.onExitDemo} />
      </Suspense>
    )}

    {!p.isMobile && (
      <OpticalDock
        activeOrb={p.activeOrb}
        selectedCount={selectedIds.size}
        attachedOrbs={p.attachedOrbs}
        disableDrag={false}
        onClickOrb={p.onClickDockOrb}
        onOrbDragHover={p.onOrbDragHover}
        onOrbDragDrop={p.onOrbDragDrop}
        onOrbDragCancel={p.onOrbDragCancel}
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
            onStartEdit={p.nodeOps.onStartEdit}
            onToggleReadCheckbox={p.nodeOps.onToggleReadCheckbox}
            onEnterSubCanvas={p.nodeOps.onEnterSubCanvas}
            onOpenDeadline={p.nodeOps.onOpenDeadline}
          />
        </Suspense>
      )}
    </ValuePresence>

    {p.portalPickerOpen && p.onClosePortalPicker && p.onSelectPortalFromPicker && (
      <Suspense fallback={null}>
        <PortalPickerModal
          open
          isOffline={p.isOffline}
          boards={p.boards ?? []}
          activeBoardId={p.board?.id ?? null}
          title={p.portalPickerTitle}
          onClose={p.onClosePortalPicker}
          onSelect={p.onSelectPortalFromPicker}
        />
      </Suspense>
    )}
  </>
  );
};
