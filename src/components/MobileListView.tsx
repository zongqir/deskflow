import React, { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ChevronDown, ChevronRight, Sparkles } from "lucide-react";
import type { Board, BoardSummary, CanvasLayer, CardNode, OrbKind, SearchHit } from "../../shared/types.js";
import type { BoardRelationsResponse } from "../../shared/contracts.js";
import { resolvePortalView } from "../domain/index.js";
import type { LayerBreadcrumb } from "../domain/layerTree.js";
import {
  buildMobileOutline,
  filterCollapsedRows,
  type MobileLens,
  type OutlineGroup,
  type OutlineRow,
} from "../domain/mobileOutline.js";
import { useI18n } from "../hooks/useLocale.js";
import { useMobileListScroll } from "../hooks/useMobileListScroll.js";
import { hapticTap } from "../hooks/useMobileRowSwipe.js";
import { useUiTransientStore } from "../store/useUiTransientStore.js";
import { MobileCardItem } from "./MobileCardItem.js";
import { MobileLensBar } from "./MobileLensBar.js";
import { MobileMasthead } from "./MobileMasthead.js";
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
  onSubmit?: (prompt: string) => void;
  onCancel?: () => void;
  onClearError?: () => void;
}

interface MobileListViewProps {
  activeBoard?: Board | null;
  isOffline?: boolean;
  layer: CanvasLayer;
  crumbs: LayerBreadcrumb[];
  selectedIds: Set<string>;
  editingId: string | null;
  focusOnly: boolean;
  attachedOrbs: Set<OrbKind>;
  viewportHeight: number;
  keyboardOpen: boolean;
  onToggleFocusOnly: () => void;
  onSelectIds: (ids: Set<string>) => void;
  onClickOrb: (kind: OrbKind) => void;
  onToggleDoneNode: (nodeId: string) => void;
  onToggleCoreNode: (nodeId: string) => void;
  onStartEdit: (nodeId: string) => void;
  onCommitEdit: (nodeId: string, html: string) => void;
  onCancelEdit: (nodeId: string) => void;
  onToggleReadCheckbox: (nodeId: string, html: string) => void;
  onQuickAddCard: (text: string, parentId?: string) => void;
  onEnterSubCanvas: (nodeId: string) => void;
  onJumpDepth: (depth: number) => void;
  onRenameTitle?: (nextTitle: string) => void;
  onOpenDeadline: (node: CardNode, rect: DOMRect) => void;
  onTransferNode?: (nodeId: string) => void;
  onDeleteNode: (nodeId: string) => void;
  onJumpCrossBoard?: (hit: SearchHit) => void;
  onQuickToggleDoneRemote?: (hit: SearchHit) => Promise<void>;
  boards?: BoardSummary[];
  portalRelations?: BoardRelationsResponse | null;
  onOpenPortal?: (node: CardNode) => void;
  onScrollHeaderChange?: (scrolled: boolean) => void;
  inlineAi?: MobileInlineAiProps;
}

export const MobileListView: React.FC<MobileListViewProps> = ({
  activeBoard = null, isOffline = false, layer, crumbs, selectedIds, editingId, focusOnly,
  attachedOrbs, viewportHeight, keyboardOpen, onToggleFocusOnly, onSelectIds, onClickOrb,
  onToggleDoneNode, onToggleCoreNode, onStartEdit, onCommitEdit, onCancelEdit,
  onToggleReadCheckbox, onQuickAddCard, onEnterSubCanvas, onJumpDepth, onRenameTitle, onOpenDeadline,
  onTransferNode, onDeleteNode, onJumpCrossBoard, onQuickToggleDoneRemote,
  boards = [], portalRelations = null, onOpenPortal,
  onScrollHeaderChange, inlineAi,
}) => {
  const { locale, t } = useI18n();
  const aiBusy = inlineAi?.busy ?? false;
  const aiError = inlineAi?.error ?? null;
  const [quickText, setQuickText] = useState("");
  const [quickFocused, setQuickFocused] = useState(false);
  const [aiCaptureMode, setAiCaptureMode] = useState(false);
  const [captureParent, setCaptureParent] = useState<CaptureParentTarget | null>(null);
  const [showDone, setShowDone] = useState(false);
  const [subLens, setSubLens] = useState<"outline" | "stage" | "workspace">("outline");
  const [collapsedIds, setCollapsedIds] = useState<Set<string>>(() => new Set());

  const editorCommitRef = useRef<(() => void) | null>(null);
  const quickInputRef = useRef<HTMLInputElement>(null);
  const listScrollRef = useRef<HTMLDivElement>(null);
  const scrollToNodeIdRef = useRef<((nodeId: string) => boolean) | null>(null);
  const selectedIdsRef = useRef(selectedIds);
  selectedIdsRef.current = selectedIds;

  const hasFrames = (layer.frames?.length ?? 0) > 0;
  const canShowWorkspace = crumbs.length <= 1 && Boolean(onJumpCrossBoard && onQuickToggleDoneRemote);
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
      if (lens === "workspace") onSelectIds(new Set());
      setSubLens(lens);
    },
    [focusOnly, onSelectIds, onToggleFocusOnly]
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
      onSelectIds(new Set());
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
    [onSelectIds]
  );

  const handleCardClick = useCallback(
    (n: CardNode) => {
      if (selectedIdsRef.current.has(n.id)) {
        onStartEdit(n.id);
        return;
      }
      onSelectIds(new Set([n.id]));
    },
    [onSelectIds, onStartEdit]
  );

  const virtualItems = useMemo(
    () => flattenMobileOutlineRows(groups, collapsedIds, activeLens, doneNodes, showDone),
    [activeLens, collapsedIds, doneNodes, groups, showDone]
  );
  const useVirtualList = virtualItems.length > MOBILE_VIRTUAL_THRESHOLD;

  const jumpToNode = useCallback(
    (nodeId: string) => {
      onSelectIds(new Set([nodeId]));
      if (scrollToNodeIdRef.current?.(nodeId)) return;
      const el = listScrollRef.current?.querySelector<HTMLElement>(
        `[data-mobile-card-id="${CSS.escape(nodeId)}"]`
      );
      el?.scrollIntoView({ block: "center", behavior: "smooth" });
    },
    [onSelectIds]
  );

  const canInlineAi = Boolean(inlineAi?.onSubmit) && !isOffline;
  const aiIsExpand = crumbs.length > 1;
  const handleQuickSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const clean = quickText.trim();
    if (aiCaptureMode && canInlineAi && !activeCaptureParent) {
      if (aiBusy || (!clean && !(aiIsExpand && inlineAi?.allowEmptySubmit))) return;
      hapticTap(8);
      inlineAi?.onSubmit?.(clean);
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
    inlineAi?.onClearError?.();
    setAiCaptureMode((cur) => {
      const next = !cur;
      if (next) window.requestAnimationFrame(() => quickInputRef.current?.focus());
      return next;
    });
  }, [inlineAi]);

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

  const renderGroup = (group: OutlineGroup) => {
    const visibleRows = activeLens === "focus" ? group.rows : filterCollapsedRows(group.rows, collapsedIds);
    const isTree = group.kind === "tree";
    const isSubStage = group.stageDepth === 1;
    return (
      <section
        key={group.id}
        data-testid="mobile-outline-group"
        data-group-kind={group.kind}
        data-stage-depth={group.stageDepth !== undefined ? String(group.stageDepth) : undefined}
        className={`df-ml-group${isTree ? " is-tree" : ""}${isSubStage ? " is-substage" : ""}${group.tint && group.tint !== "none" ? ` tint-${group.tint}` : ""}`}
      >
        {!isTree && group.title && (
          <div className="df-ml-sec-head">
            {group.tint && group.tint !== "none" && <span className={`df-ml-stage-dot t-${group.tint}`} aria-hidden="true" />}
            <span className="df-ml-sec-title">{group.title}</span>
            {group.rows.length > 0 && <span className="df-ml-sec-count">{group.rows.length}</span>}
          </div>
        )}
        {visibleRows.length > 0 && (
          <div className="df-ml-sheet">
            {visibleRows.map((row, idx) =>
              renderRow(row, { isTreeRoot: isTree && idx === 0 && row.depth === 0, showTrail: activeLens === "focus" })
            )}
          </div>
        )}
      </section>
    );
  };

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
          if (selectedIds.size > 0) onSelectIds(new Set());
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

          {isWorkspaceLens && onJumpCrossBoard && onQuickToggleDoneRemote ? (
            <Suspense fallback={null}><MobileWorkspaceTriage activeBoard={activeBoard} isOffline={isOffline} onJumpToHit={(hit) => { setSubLens("outline"); onJumpCrossBoard(hit); }} onQuickToggleDone={onQuickToggleDoneRemote} /></Suspense>
          ) : groups.length === 0 && doneNodes.length === 0 ? (
            <div className="df-m-empty" data-testid="mobile-empty-state">
              <div>{activeLens === "focus" ? t("mobile.emptyFocus") : t("mobile.emptyDesk")}</div>
              {activeLens !== "focus" && canInlineAi && !aiCaptureMode && !aiBusy && (
                <button
                  type="button"
                  className="df-m-empty-ai-btn"
                  data-testid="mobile-empty-ai-trigger"
                  onClick={(e) => {
                    e.stopPropagation();
                    setCaptureParent(null);
                    setAiCaptureMode(true);
                    window.requestAnimationFrame(() => quickInputRef.current?.focus());
                  }}
                >
                  <Sparkles size={13} strokeWidth={1.9} />
                  <span>{aiIsExpand ? t("mobile.aiExpandSub") : t("mobile.aiDraftBoard")}</span>
                </button>
              )}
            </div>
          ) : useVirtualList ? (
            <MobileVirtualList
              items={virtualItems}
              scrollRef={listScrollRef}
              showDone={showDone}
              onToggleDone={() => setShowDone((v) => !v)}
              renderRow={renderRow}
              scrollToNodeIdRef={scrollToNodeIdRef}
            />
          ) : (
            <div className="df-ml-groups">
              {groups.map(renderGroup)}

              {doneNodes.length > 0 && (
                <section className="df-ml-done-sec">
                  <button
                    type="button"
                    className="df-ml-done-toggle"
                    data-testid="mobile-done-toggle"
                    onClick={(e) => {
                      e.stopPropagation();
                      setShowDone((v) => !v);
                    }}
                  >
                    {showDone ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                    <span>{t("mobile.doneSection")}</span>
                    <span className="df-ml-sec-count">{doneNodes.length}</span>
                  </button>
                  {showDone && (
                    <div className="df-ml-sheet is-done-sheet">
                      {doneNodes.map(({ node, parentTitle }) =>
                        renderRow(
                          {
                            node, depth: 0, parentId: null, childCount: 0, descendantCount: 0,
                            extraUpstream: [], ancestorTrail: parentTitle ? [parentTitle] : [],
                            ancestorHasMore: [], isLastChild: true,
                          },
                          { showTrail: true }
                        )
                      )}
                    </div>
                  )}
                </section>
              )}
            </div>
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
            onClose={() => onSelectIds(new Set())}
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
          onCancelAi={inlineAi?.onCancel}
          onChangeText={(val) => {
            if (aiError) inlineAi?.onClearError?.();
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
