import React, { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Board, BoardSummary, CanvasLayer, CardNode, OrbKind } from "../../shared/types.js";
import type { BoardRelationsResponse } from "../../shared/contracts.js";
import { resolvePortalView } from "../domain/index.js";
import type { LayerBreadcrumb } from "../domain/layerTree.js";
import {
  buildMobileOutline,
  type MobileLens,
  type OutlineRow,
} from "../domain/mobileOutline.js";
import { useI18n } from "../hooks/useLocale.js";
import { useMobileListScroll } from "../hooks/useMobileListScroll.js";
import { hapticTap } from "../hooks/useMobileRowSwipe.js";
import { useUiTransientStore } from "../store/useUiTransientStore.js";
import { useWorkspaceUiStore } from "../store/useWorkspaceUiStore.js";
import { useWorkspaceActions } from "./WorkspaceActionsContext.js";
import { MobileCardItem } from "./MobileCardItem.js";
import { MobileLensBar } from "./MobileLensBar.js";
import { MobileMasthead } from "./MobileMasthead.js";
import { MobileOutlineGroupList } from "./MobileOutlineGroupList.js";
import { MobileQuickCapture, type CaptureParentTarget } from "./MobileQuickCapture.js";
import { MobileSelectionBar } from "./MobileSelectionBar.js";
import { ValuePresence } from "./Presence.js";
import {
  flattenMobileOutlineRows,
  MOBILE_VIRTUAL_THRESHOLD,
  MobileVirtualList,
} from "./MobileVirtualList.js";
const MobileWorkspaceTriage = lazy(() => import("./MobileWorkspaceTriage.js").then((m) => ({ default: m.MobileWorkspaceTriage })));

export interface MobileInlineAiProps {
  busy: boolean;
  busyStage?: string | null;
  error?: string | null;
  allowEmptySubmit?: boolean;
}

interface MobileListViewProps {
  activeBoard?: Board | null;
  isOffline?: boolean;
  layer: CanvasLayer;
  crumbs: LayerBreadcrumb[];
  focusOnly: boolean;
  attachedOrbs: Set<OrbKind>;
  viewportHeight: number;
  keyboardOpen: boolean;
  onRenameTitle?: (nextTitle: string) => void;
  boards?: BoardSummary[];
  portalRelations?: BoardRelationsResponse | null;
  inlineAi?: MobileInlineAiProps;
}

export const MobileListView: React.FC<MobileListViewProps> = ({
  activeBoard = null, isOffline = false, layer, crumbs, focusOnly,
  attachedOrbs, viewportHeight, keyboardOpen, onRenameTitle,
  boards = [], portalRelations = null, inlineAi,
}) => {
  const { locale, t } = useI18n();
  const { nodeOps, stageOps } = useWorkspaceActions();
  const selectedIds = useWorkspaceUiStore((s) => s.selectedIds);
  const editingId = useWorkspaceUiStore((s) => s.editingId);
  const onToggleFocusOnly = stageOps.onToggleFocusOnly;
  const onClickOrb = stageOps.onClickDockOrb;
  const onToggleDoneNode = stageOps.onToggleDoneSingle;
  const onToggleCoreNode = stageOps.onToggleCoreSingle;
  const onStartEdit = nodeOps.onStartEdit;
  const onCommitEdit = nodeOps.onCommitEdit;
  const onCancelEdit = nodeOps.onCancelEdit;
  const onToggleReadCheckbox = nodeOps.onToggleReadCheckbox;
  const onQuickAddCard = stageOps.onQuickAddCard;
  const onEnterSubCanvas = nodeOps.onEnterSubCanvas;
  const onJumpDepth = stageOps.onJumpDepth;
  const onOpenDeadline = nodeOps.onOpenDeadline;
  const onTransferNode = nodeOps.onTransferNodes
    ? (id: string) => nodeOps.onTransferNodes?.([id])
    : undefined;
  const onDeleteNode = stageOps.onDeleteSingle;
  const onJumpCrossBoard = stageOps.onJumpCrossBoard;
  const onQuickToggleDoneRemote = stageOps.onQuickToggleDoneRemote;
  const onOpenPortal = nodeOps.onOpenPortal;
  const onScrollHeaderChange = stageOps.onScrollHeaderChange;
  const aiBusy = inlineAi?.busy ?? false;
  const aiError = inlineAi?.error ?? null;
  const [quickText, setQuickText] = useState("");
  const [quickFocused, setQuickFocused] = useState(false);
  const [aiCaptureMode, setAiCaptureMode] = useState(false);
  const [captureParent, setCaptureParent] = useState<CaptureParentTarget | null>(null);
  const [showDone, setShowDone] = useState(false);
  const [subLens, setSubLens] = useState<"outline" | "stage" | "workspace">("outline");
  const layerSeedKey = `${activeBoard?.id ?? ""}:${crumbs.map((c) => c.id).join("/")}`;
  const [collapsedIds, setCollapsedIds] = useState<Set<string>>(
    () => new Set(layer.nodes.filter((n) => n.collapsed).map((n) => n.id))
  );
  const seededLayerKeyRef = useRef(layerSeedKey);
  useEffect(() => {
    if (seededLayerKeyRef.current === layerSeedKey) return;
    seededLayerKeyRef.current = layerSeedKey;
    setCollapsedIds(new Set(layer.nodes.filter((n) => n.collapsed).map((n) => n.id)));
  }, [layer.nodes, layerSeedKey]);

  const editorCommitRef = useRef<(() => void) | null>(null);
  const quickInputRef = useRef<HTMLInputElement>(null);
  const listScrollRef = useRef<HTMLDivElement>(null);
  const scrollToNodeIdRef = useRef<((nodeId: string) => boolean) | null>(null);

  const hasFrames = (layer.frames?.length ?? 0) > 0;
  const canShowWorkspace = crumbs.length <= 1;
  const isWorkspaceLens = !focusOnly && subLens === "workspace" && canShowWorkspace;
  const activeLens: MobileLens = focusOnly
    ? "focus"
    : subLens === "stage" && hasFrames
      ? "stage"
      : "outline";

  const { summary, groups, doneNodes } = useMemo(() => {
    void locale;
    return buildMobileOutline(layer, activeLens);
  }, [activeLens, layer, locale]);

  const selectedNode = useMemo(() => {
    if (selectedIds.size !== 1) return null;
    const [onlyId] = Array.from(selectedIds);
    return layer.nodes.find((n) => n.id === onlyId) ?? null;
  }, [layer.nodes, selectedIds]);

  const activeCaptureParent = useMemo(() => {
    if (!captureParent) return null;
    const found = layer.nodes.find((n) => n.id === captureParent.id && !n.done);
    return found ? { id: found.id, title: found.title } : null;
  }, [captureParent, layer.nodes]);

  const collapsibleRootIds = useMemo(
    () => groups.filter((g) => g.kind === "tree" && g.rootId).map((g) => g.rootId!),
    [groups]
  );
  const allTreesCollapsed =
    collapsibleRootIds.length > 0 && collapsibleRootIds.every((id) => collapsedIds.has(id));

  const scrollKey = `${activeBoard?.id ?? ""}:${crumbs.map((c) => c.id).join("/")}:${isWorkspaceLens ? "workspace" : activeLens}`;
  const handleListScroll = useMobileListScroll({
    listScrollRef,
    scrollKey,
    onScrollHeaderChange,
    editingId,
    selectedNode,
    viewportHeight,
  });

  const currentCrumb = crumbs[crumbs.length - 1] ?? null;
  useEffect(() => { setAiCaptureMode(false); }, [currentCrumb?.id]);

  const pendingFocusQuickCapture = useUiTransientStore((s) => s.pendingFocusQuickCapture);
  useEffect(() => {
    if (!pendingFocusQuickCapture) return;
    useUiTransientStore.getState().clearFocusQuickCapture();
    setCaptureParent(null);
    setAiCaptureMode(false);
    const rafId = window.requestAnimationFrame(() => quickInputRef.current?.focus());
    return () => window.cancelAnimationFrame(rafId);
  }, [pendingFocusQuickCapture]);

  const prevAiBusyRef = useRef(aiBusy);
  useEffect(() => {
    if (prevAiBusyRef.current && !aiBusy && !aiError) setAiCaptureMode(false);
    prevAiBusyRef.current = aiBusy;
  }, [aiBusy, aiError]);

  const handleSelectLens = useCallback(
    (lens: MobileLens | "workspace") => {
      if (lens === "focus") {
        if (!focusOnly) onToggleFocusOnly();
        return;
      }
      if (focusOnly) onToggleFocusOnly();
      if (lens === "workspace") useWorkspaceUiStore.getState().clearSelection();
      setSubLens(lens);
    },
    [focusOnly, onToggleFocusOnly]
  );

  const handleToggleCollapse = useCallback((nodeId: string) => {
    setCollapsedIds((prev) => {
      const next = new Set(prev);
      if (next.has(nodeId)) next.delete(nodeId);
      else next.add(nodeId);
      return next;
    });
  }, []);

  const handleStartChildCapture = useCallback(
    (parent: CardNode) => {
      useWorkspaceUiStore.getState().clearSelection();
      setAiCaptureMode(false);
      setCollapsedIds((prev) => {
        if (!prev.has(parent.id)) return prev;
        const next = new Set(prev);
        next.delete(parent.id);
        return next;
      });
      setCaptureParent({ id: parent.id, title: parent.title });
      window.requestAnimationFrame(() => quickInputRef.current?.focus());
    },
    []
  );

  const handleCardClick = useCallback(
    (n: CardNode) => {
      const ui = useWorkspaceUiStore.getState();
      if (ui.selectedIds.has(n.id)) {
        onStartEdit(n.id);
        return;
      }
      ui.selectSingleNode(n.id);
    },
    [onStartEdit]
  );

  const virtualItems = useMemo(
    () => flattenMobileOutlineRows(groups, collapsedIds, activeLens, doneNodes, showDone),
    [activeLens, collapsedIds, doneNodes, groups, showDone]
  );
  const useVirtualList = virtualItems.length > MOBILE_VIRTUAL_THRESHOLD;

  const jumpToNode = useCallback(
    (nodeId: string) => {
      useWorkspaceUiStore.getState().selectSingleNode(nodeId);
      if (scrollToNodeIdRef.current?.(nodeId)) return;
      const el = listScrollRef.current?.querySelector<HTMLElement>(
        `[data-mobile-card-id="${CSS.escape(nodeId)}"]`
      );
      el?.scrollIntoView({ block: "center", behavior: "smooth" });
    },
    []
  );

  const canInlineAi = Boolean(stageOps.onAiSubmitCurrentLayer) && !isOffline;
  const aiIsExpand = crumbs.length > 1;
  const handleQuickSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const clean = quickText.trim();
    if (aiCaptureMode && canInlineAi && !activeCaptureParent) {
      if (aiBusy || (!clean && !(aiIsExpand && inlineAi?.allowEmptySubmit))) return;
      hapticTap(8);
      stageOps.onAiSubmitCurrentLayer?.(clean);
      setQuickText("");
      return;
    }
    if (!clean) return;
    hapticTap(8);
    onQuickAddCard(clean, activeCaptureParent?.id);
    setQuickText("");
    window.requestAnimationFrame(() => quickInputRef.current?.focus());
  };

  const handleToggleAiCapture = useCallback(() => {
    stageOps.onClearAiError?.();
    setAiCaptureMode((cur) => {
      const next = !cur;
      if (next) window.requestAnimationFrame(() => quickInputRef.current?.focus());
      return next;
    });
  }, [stageOps]);

  const appendQuickToken = (token: string) => {
    setQuickText((cur) => {
      const trimmed = cur.trimEnd();
      if (!trimmed) return `${token} `;
      if (trimmed.includes(token)) return cur;
      return `${trimmed} ${token}`;
    });
    quickInputRef.current?.focus();
  };

  const renderRow = (row: OutlineRow, opts?: { isTreeRoot?: boolean; showTrail?: boolean }) => (
    <MobileCardItem
      key={row.node.id}
      row={row}
      isTreeRoot={opts?.isTreeRoot}
      isCollapsed={collapsedIds.has(row.node.id)}
      showAncestorTrail={opts?.showTrail}
      isSel={selectedIds.has(row.node.id)}
      isEdit={editingId === row.node.id}
      editorCommitRef={editorCommitRef}
      onCardClick={handleCardClick}
      onToggleDoneNode={onToggleDoneNode}
      onToggleCoreNode={onToggleCoreNode}
      onToggleCollapse={activeLens !== "focus" ? handleToggleCollapse : undefined}
      onQuickAddChild={opts?.isTreeRoot ? handleStartChildCapture : undefined}
      onCommitEdit={onCommitEdit}
      onCancelEdit={onCancelEdit}
      onToggleReadCheckbox={onToggleReadCheckbox}
      onEnterSubCanvas={onEnterSubCanvas}
      onOpenDeadline={onOpenDeadline}
      onJumpToNode={jumpToNode}
      portalView={row.node.portal ? resolvePortalView(row.node.portal, boards, portalRelations) : null}
      onOpenPortal={onOpenPortal}
    />
  );

  const showInspectorBar = !isWorkspaceLens && Boolean(selectedNode) && !editingId && !keyboardOpen;
  const showBottomCapture = !isWorkspaceLens && !selectedNode && !editingId;
  const showStageTab = summary.hasFrames;
  const effectiveLens: MobileLens = activeLens === "stage" && !showStageTab ? "outline" : activeLens;
  return (
    <>
      <div
        ref={listScrollRef}
        className={`df-mobile-list${showInspectorBar ? " has-inspector" : ""}`}
        data-testid="mobile-list-view"
        data-lens={isWorkspaceLens ? "workspace" : effectiveLens}
        onScroll={handleListScroll}
        onClick={() => {
          if (editingId) return;
          if (quickFocused) {
            quickInputRef.current?.blur();
            return;
          }
          if (selectedIds.size > 0) useWorkspaceUiStore.getState().clearSelection();
        }}
      >
        <div className="df-mobile-list-inner">
          <MobileMasthead
            crumbs={crumbs}
            title={isWorkspaceLens ? t("mobile.lensBoards") : (currentCrumb?.title ?? "DeskFlow")}
            canRename={!isWorkspaceLens}
            onJumpDepth={onJumpDepth}
            onRename={onRenameTitle}
          />

          <MobileLensBar
            activeLens={effectiveLens}
            isWorkspaceLens={isWorkspaceLens}
            hasEdges={summary.hasEdges}
            focusCount={summary.focusCount}
            showStageTab={showStageTab}
            canShowWorkspace={canShowWorkspace}
            canFoldAll={!isWorkspaceLens && activeLens === "outline" && collapsibleRootIds.length >= 2}
            allTreesCollapsed={allTreesCollapsed}
            onSelectLens={handleSelectLens}
            onToggleFoldAll={() =>
              setCollapsedIds(allTreesCollapsed ? new Set() : new Set(collapsibleRootIds))
            }
          />

          {isWorkspaceLens ? (
            <Suspense fallback={null}><MobileWorkspaceTriage activeBoard={activeBoard} isOffline={isOffline} onJumpToHit={(hit) => { setSubLens("outline"); onJumpCrossBoard(hit); }} onQuickToggleDone={onQuickToggleDoneRemote} /></Suspense>
          ) : useVirtualList && (groups.length > 0 || doneNodes.length > 0) ? (
            <MobileVirtualList
              items={virtualItems}
              scrollRef={listScrollRef}
              showDone={showDone}
              onToggleDone={() => setShowDone((v) => !v)}
              renderRow={renderRow}
              scrollToNodeIdRef={scrollToNodeIdRef}
            />
          ) : (
            <MobileOutlineGroupList
              groups={groups}
              doneNodes={doneNodes}
              activeLens={activeLens}
              collapsedIds={collapsedIds}
              showDone={showDone}
              canInlineAi={canInlineAi}
              aiCaptureMode={aiCaptureMode}
              aiBusy={aiBusy}
              aiIsExpand={aiIsExpand}
              onToggleDone={() => setShowDone((v) => !v)}
              onTriggerEmptyAi={() => {
                setCaptureParent(null);
                setAiCaptureMode(true);
                window.requestAnimationFrame(() => quickInputRef.current?.focus());
              }}
              renderRow={renderRow}
            />
          )}
        </div>
      </div>

      {!editingId && <div className="df-m-bottom-fade" aria-hidden="true" />}

      <ValuePresence value={showInspectorBar ? selectedNode : null} exitMs={110}>
        {(selNode) => (
          <MobileSelectionBar
            node={selNode}
            attachedOrbs={attachedOrbs}
            onClickOrb={onClickOrb}
            onStartEdit={onStartEdit}
            onAddChildUnder={handleStartChildCapture}
            onEnterSubCanvas={onEnterSubCanvas}
            onOpenDeadline={onOpenDeadline}
            onTransferNode={onTransferNode}
            onDeleteNode={onDeleteNode}
            onClose={() => useWorkspaceUiStore.getState().clearSelection()}
          />
        )}
      </ValuePresence>

      {showBottomCapture && (
        <MobileQuickCapture
          quickText={quickText}
          quickFocused={quickFocused}
          captureParent={activeCaptureParent}
          quickInputRef={quickInputRef}
          aiEnabled={canInlineAi}
          aiActive={aiCaptureMode}
          aiBusy={aiBusy}
          aiBusyStage={inlineAi?.busyStage}
          aiError={aiError}
          aiIsExpand={aiIsExpand}
          aiAllowEmptySubmit={inlineAi?.allowEmptySubmit}
          onToggleAi={handleToggleAiCapture}
          onCancelAi={stageOps.onCancelAiJob}
          onChangeText={(val) => {
            if (aiError) stageOps.onClearAiError?.();
            setQuickText(val);
          }}
          onFocusChange={setQuickFocused}
          onAppendToken={appendQuickToken}
          onClearParent={() => setCaptureParent(null)}
          onSubmit={handleQuickSubmit}
        />
      )}
    </>
  );
};
