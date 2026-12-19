import React, { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  ArrowLeft, ArrowUpRight, Check, Clock, Eye, GitBranch, LayoutGrid, Link2, ListChecks, Loader2, Menu, MoreHorizontal, Search, Sparkles, Star,
} from "lucide-react";
import type { BoardBacklink } from "../../shared/types.js";
import type { CanvasLens, LayerBreadcrumb, LayerTopologyAnalysis, PortalReturnEntry } from "../domain/index.js";
import { THEMES, THEME_META_COLORS, type ThemeId } from "../hooks/themeDefs.js";
import { snapshotDomRect, useFloatingAnchor, type AnchorBox } from "../hooks/useFloatingAnchor.js";
import { useI18n } from "../hooks/useLocale.js";
import { formatModKbd, useWarmTooltip } from "../hooks/useWarmTooltip.js";
import { useUiTransientStore } from "../store/useUiTransientStore.js";
import { useBoardPrefsStore, useShowCardTime } from "../store/useBoardPrefsStore.js";
import { MobileTopHeader } from "./MobileTopHeader.js";

const TopBarOverflowMenu = lazy(() =>
  import("./TopBarOverflowMenu.js").then((m) => ({ default: m.TopBarOverflowMenu }))
);

export { THEMES, THEME_META_COLORS, type ThemeId };

interface TopBarProps {
  crumbs: LayerBreadcrumb[];
  focusOnly: boolean;
  canvasLens?: CanvasLens;
  layerTopology?: LayerTopologyAnalysis | null;
  hasDoneInLayer: boolean;
  hasCanvasContent?: boolean;
  exportingImage?: boolean;
  canUndo: boolean;
  canRedo: boolean;
  selectedCount?: number;
  scale: number;
  theme: ThemeId;
  saveState: "saved" | "saving" | "error";
  isOffline?: boolean;
  isMobile?: boolean;
  mobileView?: "list" | "canvas";
  onChangeMobileView?: (view: "list" | "canvas") => void;
  onToggleDrawer: () => void;
  onOpenCommandPalette: () => void;
  aiExpandTargetTitle?: string | null;
  aiBusy?: boolean;
  aiBusyStage?: string | null;
  sourcesCount?: number;
  onOpenAiCompose?: () => void;
  onCancelAiJob?: () => void;
  onOpenSources?: () => void;
  onJumpDepth: (depth: number) => void;
  onClickCurrentCrumb: () => void;
  onToggleFocusOnly: () => void;
  execPanelOpen?: boolean;
  onToggleExecPanel?: () => void;
  onAutoLayout: () => void;
  onCreateEmptyFrame?: () => void;
  onSweepDone: () => void;
  onExportImage?: () => void;
  onUndo: () => void;
  onRedo: () => void;
  onResetZoom: () => void;
  onSelectTheme: (theme: ThemeId) => void;
  onToggleTheme: () => void;
  portalReturn?: PortalReturnEntry | null;
  onReturnPortalSource?: () => void;
  backlinks?: BoardBacklink[];
  onJumpBacklink?: (bl: BoardBacklink) => void;
}

export const TopBar: React.FC<TopBarProps> = ({
  crumbs,
  focusOnly,
  canvasLens = focusOnly ? "focus" : "all",
  layerTopology = null,
  hasDoneInLayer,
  hasCanvasContent = true,
  exportingImage = false,
  canUndo,
  canRedo,
  selectedCount = 0,
  scale,
  theme,
  saveState,
  isOffline = false,
  isMobile = false,
  mobileView = "list",
  onChangeMobileView,
  onToggleDrawer,
  onOpenCommandPalette,
  aiExpandTargetTitle = null,
  aiBusy = false,
  aiBusyStage = null,
  sourcesCount = 0,
  onOpenAiCompose,
  onCancelAiJob,
  onOpenSources,
  onJumpDepth,
  onClickCurrentCrumb,
  onToggleFocusOnly,
  execPanelOpen = false,
  onToggleExecPanel,
  onAutoLayout,
  onCreateEmptyFrame,
  onSweepDone,
  onExportImage,
  onUndo,
  onRedo,
  onResetZoom,
  onSelectTheme,
  portalReturn = null,
  onReturnPortalSource,
  backlinks,
  onJumpBacklink,
}) => {
  const { t } = useI18n();
  const crumbOrbTarget = useUiTransientStore((s) => s.crumbOrbTarget);
  const promoteTargetDepth = useUiTransientStore((s) => s.promoteTargetDepth);
  const mobileTitleVisible = useUiTransientStore((s) => s.mobileListScrolled);
  const showCardTime = useShowCardTime();
  const zoomPct = Math.round(scale * 100);
  const leftBarRef = useRef<HTMLDivElement | null>(null);
  const rightBarRef = useRef<HTMLDivElement | null>(null);
  const moreBtnRef = useRef<HTMLButtonElement | null>(null);
  const backlinksBtnRef = useRef<HTMLButtonElement | null>(null);
  const [moreAnchor, setMoreAnchor] = useState<AnchorBox | null>(null);
  const [backlinksAnchor, setBacklinksAnchor] = useState<AnchorBox | null>(null);
  const moreOpen = moreAnchor !== null;
  const backlinksOpen = backlinksAnchor !== null && Boolean(backlinks && backlinks.length > 0);
  const closeMore = useCallback(() => setMoreAnchor(null), []);
  const closeBacklinks = useCallback(() => setBacklinksAnchor(null), []);
  const backlinksFloat = useFloatingAnchor<HTMLDivElement>({
    anchor: backlinksOpen ? backlinksAnchor : null,
    placement: "bottom-start",
    offsetPx: 6,
    paddingPx: 10,
  });

  useEffect(() => {
    if (!backlinksOpen) return;
    const onDown = (ev: PointerEvent) => {
      const target = ev.target as Node | null;
      if (backlinksFloat.floatingRef.current?.contains(target)) return;
      if (backlinksBtnRef.current?.contains(target)) return;
      setBacklinksAnchor(null);
    };
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === "Escape") setBacklinksAnchor(null);
    };
    window.addEventListener("pointerdown", onDown, true);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("pointerdown", onDown, true);
      window.removeEventListener("keydown", onKey);
    };
  }, [backlinksFloat.floatingRef, backlinksOpen]);

  const leftTip = useWarmTooltip(leftBarRef, false);
  const rightTip = useWarmTooltip(rightBarRef, moreOpen);

  if (isMobile) {
    return (
      <MobileTopHeader
        crumbs={crumbs}
        focusOnly={focusOnly}
        hasDoneInLayer={hasDoneInLayer}
        hasCanvasContent={hasCanvasContent}
        exportingImage={exportingImage}
        canUndo={canUndo}
        canRedo={canRedo}
        zoomPct={zoomPct}
        theme={theme}
        saveState={saveState}
        isOffline={isOffline}
        mobileView={mobileView}
        mobileTitleVisible={mobileTitleVisible}
        onChangeMobileView={onChangeMobileView}
        onToggleDrawer={onToggleDrawer}
        onOpenCommandPalette={onOpenCommandPalette}
        aiBusy={aiBusy}
        sourcesCount={sourcesCount}
        onOpenAiCompose={onOpenAiCompose}
        onCancelAiJob={onCancelAiJob}
        onOpenSources={onOpenSources}
        onJumpDepth={onJumpDepth}
        onToggleFocusOnly={onToggleFocusOnly}
        onAutoLayout={onAutoLayout}
        onSweepDone={onSweepDone}
        onExportImage={onExportImage}
        onUndo={onUndo}
        onRedo={onRedo}
        onResetZoom={onResetZoom}
        onSelectTheme={onSelectTheme}
        portalReturn={portalReturn} onReturnPortalSource={onReturnPortalSource} backlinks={backlinks} onJumpBacklink={onJumpBacklink}
      />
    );
  }

  const aiLabel = aiBusy
    ? (onCancelAiJob ? t("topbar.aiCancel") : t("topbar.aiBusy"))
    : (aiExpandTargetTitle ? t("topbar.aiExpand") : t("topbar.aiCompose"));
  const aiBusyText =
    aiBusyStage === "compiling" ? t("topbar.aiCompiling") : aiBusyStage === "retrying" ? t("topbar.aiRetrying") : t("topbar.aiThinking");
  const lensLabel =
    canvasLens === "frontier"
      ? t("topbar.lensExitFrontier")
      : canvasLens === "focus" && layerTopology?.hasDependencyFlow
        ? t("topbar.lensFrontier")
        : canvasLens === "focus" ? t("topbar.lensAll") : t("topbar.lensFocus");
  const layoutLabel = selectedCount >= 2 ? t("topbar.layoutPartial") : t("topbar.layoutAuto");
  const saveLabel =
    saveState === "saving" ? t("topbar.saveSaving") : saveState === "error" ? t("topbar.saveError") : t("topbar.saveSaved");

  return (
    <>
      <div
        className="df-top-left"
        onPointerDown={(e) => e.stopPropagation()}
        onDoubleClick={(e) => e.stopPropagation()}
      >
        <div
          ref={leftBarRef}
          className="df-pill-bar"
          onMouseLeave={leftTip.handleLeave}
        >
          <button
            type="button"
            className="df-icon-btn"
            {...leftTip.bindTip(t("topbar.drawer"))}
            onClick={onToggleDrawer}
          >
            <Menu size={14} strokeWidth={1.85} />
          </button>

          <nav className="df-crumbs" aria-label={t("topbar.navAria")}>
            {crumbs.map((c, idx) => {
              const isCurrent = idx === crumbs.length - 1;
              return (
                <React.Fragment key={c.id ?? "root"}>
                  {idx > 0 && <span className="df-crumb-sep">›</span>}
                  <button
                    type="button"
                    data-crumb-current={isCurrent && c.node ? "1" : undefined}
                    data-crumb-depth={!isCurrent ? String(idx) : undefined}
                    className={`df-crumb-btn${isCurrent ? " current" : ""}${isCurrent && crumbOrbTarget ? " orb-target" : ""}${!isCurrent && promoteTargetDepth === idx ? " drop-promote" : ""}`}
                    aria-label={isCurrent ? c.title : t("topbar.backTo", { title: c.title })}
                    onClick={() => {
                      if (!isCurrent) onJumpDepth(idx);
                      else if (c.node) onClickCurrentCrumb();
                    }}
                  >
                    {c.node?.done ? (
                      <Check size={11.5} strokeWidth={2.5} style={{ color: "var(--clear-dot)", flexShrink: 0 }} />
                    ) : c.node?.flow === "active" ? (
                      <span className="df-glyph df-glyph-active" style={{ marginTop: 0 }} />
                    ) : c.node?.flow === "fuzzy" ? (
                      <span className="df-glyph df-glyph-fuzzy" style={{ marginTop: 0 }} />
                    ) : c.node?.flow === "waiting" ? (
                      <span className="df-glyph df-glyph-waiting" style={{ marginTop: 0 }} />
                    ) : null}
                    {c.node?.weight === 1 && !c.node?.done && (
                      <Star size={10.5} fill="currentColor" strokeWidth={1.8} style={{ flexShrink: 0 }} aria-hidden="true" />
                    )}
                    <span>{c.title}</span>
                  </button>
                </React.Fragment>
              );
            })}
          </nav>

          <span className={`df-save-dot ${saveState}`} aria-label={saveLabel} />

          {leftTip.tip && (
            <div
              className="df-nab-tip df-tip-below"
              role="tooltip"
              style={{ left: `${leftTip.tip.cx}px` }}
            >
              <span>{leftTip.tip.label}</span>
            </div>
          )}
        </div>

        {portalReturn && onReturnPortalSource && (
          <button
            type="button"
            className="df-topbar-portal-return"
            data-testid="topbar-portal-return"
            title={t("topbar.returnSource", { name: portalReturn.boardName })}
            onClick={onReturnPortalSource}
          >
            <ArrowLeft size={12.5} strokeWidth={2.1} />
            <span>{portalReturn.boardName}</span>
          </button>
        )}

        {backlinks && backlinks.length > 0 && onJumpBacklink && (
          <button
            ref={backlinksBtnRef}
            type="button"
            className={`df-topbar-backlinks-btn${backlinksOpen ? " is-open" : ""}`}
            data-testid="topbar-backlinks-btn"
            aria-haspopup="menu"
            aria-expanded={backlinksOpen}
            title={t("topbar.backlinksTip", { count: backlinks.length })}
            onClick={(e) => {
              if (backlinksOpen) closeBacklinks();
              else setBacklinksAnchor(snapshotDomRect(e.currentTarget.getBoundingClientRect()));
            }}
          >
            <Link2 size={12.5} strokeWidth={2} />
            <span>{backlinks.length}</span>
          </button>
        )}
      </div>

      <div
        className={`df-top-right${moreOpen ? " is-open" : ""}${aiBusy ? " is-busy" : ""}`}
        onPointerDown={(e) => e.stopPropagation()}
        onDoubleClick={(e) => e.stopPropagation()}
      >
        <div
          ref={rightBarRef}
          className="df-pill-bar"
          role="toolbar"
          aria-label={t("topbar.toolsAria")}
          data-testid="topbar-island"
          onMouseLeave={rightTip.handleLeave}
        >
          <button
            type="button"
            className="df-icon-btn"
            data-testid="topbar-layout-btn"
            {...rightTip.bindTip(layoutLabel)}
            onClick={onAutoLayout}
          >
            <LayoutGrid size={14} strokeWidth={1.85} />
          </button>

          {onOpenAiCompose && (
            <button
              type="button"
              className={`${aiBusy ? "df-chip" : "df-icon-btn"} is-ai${aiExpandTargetTitle ? " is-contextual" : ""}${aiBusy ? " is-busy" : ""}`}
              data-testid="topbar-ai-compose"
              data-ai-intent={aiExpandTargetTitle ? "expand_node" : "board"}
              data-contextual={aiExpandTargetTitle ? "true" : "false"}
              disabled={aiBusy && !onCancelAiJob}
              {...rightTip.bindTip(aiLabel, aiBusy ? undefined : formatModKbd("I"))}
              onClick={aiBusy && onCancelAiJob ? onCancelAiJob : onOpenAiCompose}
            >
              {aiBusy ? (
                <Loader2 size={13.5} strokeWidth={1.9} className="df-ai-spin" />
              ) : (
                <Sparkles size={14} strokeWidth={1.9} />
              )}
              {aiBusy && <span>{aiBusyText}</span>}
            </button>
          )}

          <button
            type="button"
            className={`df-icon-btn${canvasLens !== "all" ? " active" : ""}${canvasLens === "frontier" ? " is-frontier" : ""}`}
            data-testid="topbar-focus-btn"
            data-lens={canvasLens}
            aria-pressed={canvasLens !== "all"}
            {...rightTip.bindTip(lensLabel)}
            onClick={onToggleFocusOnly}
          >
            {canvasLens === "frontier" ? (
              <GitBranch size={14} strokeWidth={1.85} />
            ) : (
              <Eye size={14} strokeWidth={1.85} />
            )}
          </button>

          <button
            type="button"
            className={`df-icon-btn${showCardTime ? " active" : ""}`}
            data-testid="topbar-card-time-btn"
            aria-pressed={showCardTime}
            {...rightTip.bindTip(showCardTime ? t("topbar.hideCardTime") : t("topbar.showCardTime"))}
            onClick={() => useBoardPrefsStore.getState().toggleBoardShowCardTime()}
          >
            <Clock size={14} strokeWidth={1.85} />
          </button>

          {onToggleExecPanel && (
            <button
              type="button"
              className={`df-icon-btn${execPanelOpen ? " active" : ""}`}
              data-testid="topbar-exec-btn"
              data-open={execPanelOpen ? "true" : "false"}
              aria-pressed={execPanelOpen}
              {...rightTip.bindTip(execPanelOpen ? t("topbar.collapseOverview") : t("topbar.overview"), formatModKbd("\\"))}
              onClick={onToggleExecPanel}
            >
              <ListChecks size={14} strokeWidth={1.85} />
            </button>
          )}

          <button
            type="button"
            className="df-icon-btn"
            data-testid="topbar-search-btn"
            {...rightTip.bindTip(t("common.search"), formatModKbd("K"))}
            onClick={onOpenCommandPalette}
          >
            <Search size={14} strokeWidth={1.9} />
          </button>

          <button
            ref={moreBtnRef}
            type="button"
            className={`df-icon-btn${moreOpen ? " is-open" : ""}`}
            data-testid="topbar-more-btn"
            aria-haspopup="menu"
            aria-expanded={moreOpen}
            {...rightTip.bindTip(t("common.more"))}
            onClick={(e) => {
              rightTip.dismissTip();
              if (moreOpen) {
                closeMore();
              } else {
                setMoreAnchor(snapshotDomRect(e.currentTarget.getBoundingClientRect()));
              }
            }}
          >
            <MoreHorizontal size={14.5} strokeWidth={1.9} />
          </button>

          {rightTip.tip && !moreOpen && (
            <div
              className="df-nab-tip df-tip-below"
              role="tooltip"
              data-testid="topbar-tooltip"
              style={{ left: `${rightTip.tip.cx}px` }}
            >
              <span>{rightTip.tip.label}</span>
              {rightTip.tip.kbd && <kbd className="df-nab-kbd">{rightTip.tip.kbd}</kbd>}
            </div>
          )}
        </div>
      </div>

      {backlinksOpen && backlinks && onJumpBacklink && createPortal(
        <div
          ref={backlinksFloat.floatingRef}
          className="df-backlinks-pop"
          data-testid="topbar-backlinks-popover"
          role="menu"
          style={backlinksFloat.style}
          onPointerDown={(e) => e.stopPropagation()}
        >
          <div className="df-backlinks-head">{t("topbar.backlinksHead")}</div>
          <div className="df-backlinks-list">
            {backlinks.map((bl) => (
              <button
                key={`${bl.fromBoardId}:${bl.fromNodeId}`}
                type="button"
                role="menuitem"
                className="df-backlinks-item"
                data-testid="topbar-backlink-item"
                onClick={() => {
                  closeBacklinks();
                  onJumpBacklink(bl);
                }}
              >
                <span className="df-backlinks-item-main">
                  <span className="df-backlinks-board">{bl.fromBoardName}</span>
                  {bl.fromNodeTitle && bl.fromNodeTitle !== bl.fromBoardName && (
                    <span className="df-backlinks-node">{bl.fromNodeTitle}</span>
                  )}
                </span>
                <ArrowUpRight size={12.5} strokeWidth={2} />
              </button>
            ))}
          </div>
        </div>,
        document.querySelector(".df-app") ?? document.body
      )}

      {moreOpen && (
        <Suspense fallback={null}>
          <TopBarOverflowMenu
            anchor={moreAnchor} triggerRef={moreBtnRef} canUndo={canUndo} canRedo={canRedo}
            hasDoneInLayer={hasDoneInLayer} hasCanvasContent={hasCanvasContent} exportingImage={exportingImage}
            sourcesCount={sourcesCount} theme={theme} onUndo={onUndo} onRedo={onRedo}
            onCreateEmptyFrame={onCreateEmptyFrame} onSweepDone={onSweepDone} onOpenSources={onOpenSources}
            onExportImage={onExportImage} onSelectTheme={onSelectTheme} onClose={closeMore}
          />
        </Suspense>
      )}
    </>
  );
};
