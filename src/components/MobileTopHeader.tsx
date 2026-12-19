import React, { useEffect, useRef, useState } from "react";
import {
  ArrowLeft, ArrowUpLeft, CheckCheck, Clock, Eye, FileText, Globe, Image as ImageIcon, LayoutGrid, LayoutList, Link2, Loader2, LocateFixed, Menu,
  Moon, MoreHorizontal, Network, Redo2, Search, Sparkles, Sun, Undo2,
} from "lucide-react";
import type { BoardBacklink } from "../../shared/contracts.js";
import { LOCALE_OPTIONS } from "../../shared/i18n/index.js";
import type { LayerBreadcrumb } from "../domain/layerTree.js";
import type { PortalReturnEntry } from "../domain/index.js";
import { getThemes, type ThemeId } from "../hooks/themeDefs.js";
import { useI18n } from "../hooks/useLocale.js";
import { useSegmentedThumb } from "../hooks/useSegmentedThumb.js";
import { useUiTransientStore } from "../store/useUiTransientStore.js";
import { useBoardPrefsStore, useShowCardTime } from "../store/useBoardPrefsStore.js";

export interface MobileTopHeaderProps {
  crumbs: LayerBreadcrumb[];
  focusOnly: boolean;
  hasDoneInLayer: boolean;
  hasCanvasContent: boolean;
  exportingImage: boolean;
  canUndo: boolean;
  canRedo: boolean;
  zoomPct: number;
  theme: ThemeId;
  saveState: "saved" | "saving" | "error";
  isOffline: boolean;
  mobileView: "list" | "canvas";
  mobileTitleVisible: boolean;
  onChangeMobileView?: (view: "list" | "canvas") => void;
  onToggleDrawer: () => void;
  onOpenCommandPalette: () => void;
  aiBusy?: boolean;
  sourcesCount?: number;
  onOpenAiCompose?: () => void;
  onCancelAiJob?: () => void;
  onOpenSources?: () => void;
  onJumpDepth: (depth: number) => void;
  onToggleFocusOnly: () => void;
  onAutoLayout: () => void;
  onSweepDone: () => void;
  onExportImage?: () => void;
  onUndo: () => void;
  onRedo: () => void;
  onResetZoom: () => void;
  onSelectTheme: (theme: ThemeId) => void;
  portalReturn?: PortalReturnEntry | null;
  onReturnPortalSource?: () => void;
  backlinks?: BoardBacklink[];
  onJumpBacklink?: (bl: BoardBacklink) => void;
}

export const MobileTopHeader: React.FC<MobileTopHeaderProps> = ({
  crumbs,
  focusOnly,
  hasDoneInLayer,
  hasCanvasContent,
  exportingImage,
  canUndo,
  canRedo,
  zoomPct,
  theme,
  saveState,
  isOffline,
  mobileView,
  mobileTitleVisible,
  onChangeMobileView,
  onToggleDrawer,
  onOpenCommandPalette,
  aiBusy = false,
  sourcesCount = 0,
  onOpenAiCompose,
  onCancelAiJob,
  onOpenSources,
  onJumpDepth,
  onToggleFocusOnly,
  onAutoLayout,
  onSweepDone,
  onExportImage,
  onUndo,
  onRedo,
  onResetZoom,
  onSelectTheme,
  portalReturn = null,
  onReturnPortalSource,
  backlinks = [],
  onJumpBacklink,
}) => {
  const { locale, setLocale, t } = useI18n();
  const [moreOpen, setMoreOpen] = useState(false);
  const showCardTime = useShowCardTime();
  const moreWrapRef = useRef<HTMLDivElement>(null);
  const viewSeg = useSegmentedThumb(`${mobileView}:${locale}`);
  const themeSeg = useSegmentedThumb(`${theme}:${locale}`, moreOpen ? 1 : 0);
  const localeSeg = useSegmentedThumb(locale, moreOpen ? 1 : 0);
  const themes = getThemes(locale);

  useEffect(() => {
    const store = useUiTransientStore.getState();
    if (!moreOpen) {
      store.unregisterBackDismiss("mobile-more-menu");
      return;
    }
    store.registerBackDismiss("mobile-more-menu", () => setMoreOpen(false));
    const onDown = (e: PointerEvent) => {
      if (moreWrapRef.current && !moreWrapRef.current.contains(e.target as Node)) {
        setMoreOpen(false);
      }
    };
    window.addEventListener("pointerdown", onDown, true);
    return () => {
      store.unregisterBackDismiss("mobile-more-menu");
      window.removeEventListener("pointerdown", onDown, true);
    };
  }, [moreOpen]);

  const current = crumbs[crumbs.length - 1];
  const hasParent = crumbs.length > 1;
  const showCompactTitle = mobileView === "canvas" || mobileTitleVisible;

  return (
    <header
      className={`df-mobile-header${mobileView === "canvas" ? " is-canvas" : ""}${mobileTitleVisible ? " is-scrolled" : ""}`}
      data-testid="mobile-header"
      data-view={mobileView}
      onPointerDown={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
    >
      <div className="df-mh-left">
        {hasParent ? (
          <button
            type="button"
            className="df-mh-btn"
            data-testid="mobile-back-btn"
            title={t("mobile.backUp")}
            aria-label={t("mobile.backUp")}
            onClick={() => onJumpDepth(crumbs.length - 2)}
          >
            <ArrowLeft size={17} strokeWidth={2} />
          </button>
        ) : (
          <button
            type="button"
            className="df-mh-btn"
            data-testid="mobile-drawer-btn"
            title={t("topbar.drawer")}
            aria-label={t("mobile.openDrawer")}
            onClick={onToggleDrawer}
          >
            <Menu size={17} strokeWidth={1.9} />
          </button>
        )}
        {!hasParent && portalReturn && onReturnPortalSource && (
          <button
            type="button"
            className="df-mh-portal-ret"
            data-testid="mobile-portal-return"
            title={t("mobile.returnBoard", { name: portalReturn.boardName })}
            aria-label={t("mobile.returnBoard", { name: portalReturn.boardName })}
            onClick={onReturnPortalSource}
          >
            <ArrowUpLeft size={13} strokeWidth={2.2} />
            <span>{t("common.back")}</span>
          </button>
        )}
        <span className={`df-mh-title${showCompactTitle ? " visible" : ""}`}>
          {current?.title ?? "DeskFlow"}
        </span>
        {isOffline ? (
          <span className="df-offline-pill" title={t("mobile.offlineTip")}>
            {t("mobile.offline")}
          </span>
        ) : saveState !== "saved" ? (
          <span
            className={`df-save-dot ${saveState}`}
            aria-label={saveState === "saving" ? t("mobile.syncing") : t("mobile.syncError")}
          />
        ) : null}
      </div>

      <div ref={viewSeg.containerRef} className="df-mh-seg" role="tablist" aria-label={t("mobile.viewSwitchAria")}>
        <span ref={viewSeg.thumbRef} className="df-seg-thumb" aria-hidden="true" />
        <button
          type="button"
          role="tab"
          data-testid="mobile-view-list"
          data-seg-active={mobileView === "list" ? "true" : undefined}
          aria-selected={mobileView === "list"}
          className={`df-mh-seg-btn${mobileView === "list" ? " active" : ""}`}
          onClick={() => onChangeMobileView?.("list")}
        >
          <LayoutList size={12.5} strokeWidth={2} />
          <span>{t("mobile.viewList")}</span>
        </button>
        <button
          type="button"
          role="tab"
          data-testid="mobile-view-canvas"
          data-seg-active={mobileView === "canvas" ? "true" : undefined}
          aria-selected={mobileView === "canvas"}
          className={`df-mh-seg-btn${mobileView === "canvas" ? " active" : ""}`}
          onClick={() => onChangeMobileView?.("canvas")}
        >
          <Network size={12.5} strokeWidth={2} />
          <span>{t("mobile.viewCanvas")}</span>
        </button>
      </div>

      <div className="df-mh-right">
        <button
          type="button"
          className="df-mh-btn"
          title={t("mobile.searchTip")}
          aria-label={t("common.search")}
          onClick={onOpenCommandPalette}
        >
          <Search size={16} strokeWidth={1.9} />
        </button>

        <div ref={moreWrapRef} className="df-theme-wrap">
          <button
            type="button"
            className="df-mh-btn"
            data-testid="mobile-more-btn"
            title={t("mobile.moreTip")}
            aria-label={t("common.more")}
            aria-haspopup="menu"
            aria-expanded={moreOpen}
            onClick={() => setMoreOpen((v) => !v)}
          >
            <MoreHorizontal size={17} strokeWidth={1.9} />
          </button>
          {moreOpen && (
            <div
              className="df-mobile-more-menu"
              data-testid="mobile-more-menu"
              role="menu"
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  e.preventDefault();
                  e.stopPropagation();
                  setMoreOpen(false);
                }
              }}
            >
              <div className="df-mobile-more-row">
                <button type="button" className="df-mobile-more-act" disabled={!canUndo} onClick={() => { onUndo(); setMoreOpen(false); }}>
                  <Undo2 size={14} /><span>{t("common.undo")}</span>
                </button>
                <button type="button" className="df-mobile-more-act" disabled={!canRedo} onClick={() => { onRedo(); setMoreOpen(false); }}>
                  <Redo2 size={14} /><span>{t("common.redo")}</span>
                </button>
              </div>

              <button
                type="button"
                className="df-mobile-more-item"
                data-testid="mobile-card-time-btn"
                aria-pressed={showCardTime}
                onClick={() => {
                  useBoardPrefsStore.getState().toggleBoardShowCardTime();
                  setMoreOpen(false);
                }}
              >
                <Clock size={14} />
                <span>{showCardTime ? t("topbar.hideCardTime") : t("topbar.showCardTime")}</span>
              </button>

              {onOpenAiCompose && (
                <button
                  type="button"
                  className="df-mobile-more-item"
                  data-testid="mobile-more-ai-compose"
                  disabled={aiBusy && !onCancelAiJob}
                  onClick={() => {
                    if (aiBusy && onCancelAiJob) onCancelAiJob();
                    else onOpenAiCompose();
                    setMoreOpen(false);
                  }}
                >
                  {aiBusy ? <Loader2 size={14} className="df-ai-spin" /> : <Sparkles size={14} />}
                  <span>
                    {aiBusy ? t("mobile.aiCancel") : hasCanvasContent ? t("mobile.aiMergeOrNew") : t("mobile.aiNew")}
                  </span>
                </button>
              )}

              {sourcesCount > 0 && onOpenSources && (
                <button
                  type="button"
                  className="df-mobile-more-item"
                  data-testid="mobile-more-sources"
                  onClick={() => { onOpenSources(); setMoreOpen(false); }}
                >
                  <FileText size={14} /><span>{t("mobile.sourcesCount", { count: sourcesCount })}</span>
                </button>
              )}

              {mobileView === "canvas" && (
                <>
                  <button type="button" className="df-mobile-more-item" onClick={() => { onToggleFocusOnly(); setMoreOpen(false); }}>
                    <Eye size={14} /><span>{focusOnly ? t("mobile.showAllCards") : t("mobile.focusKeyCards")}</span>
                  </button>
                  <button type="button" className="df-mobile-more-item" onClick={() => { onResetZoom(); setMoreOpen(false); }}>
                    <LocateFixed size={14} /><span>{t("mobile.fitCenterPct", { pct: zoomPct })}</span>
                  </button>
                  <button type="button" className="df-mobile-more-item" onClick={() => { onAutoLayout(); setMoreOpen(false); }}>
                    <LayoutGrid size={14} /><span>{t("mobile.autoLayout")}</span>
                  </button>
                  {onExportImage && (
                    <button
                      type="button"
                      className="df-mobile-more-item"
                      data-testid="mobile-more-export-image"
                      disabled={!hasCanvasContent || exportingImage}
                      onClick={() => {
                        onExportImage();
                        setMoreOpen(false);
                      }}
                    >
                      <ImageIcon size={14} />
                      <span>{exportingImage ? t("topbar.exportingImage") : t("topbar.copyCanvasImage")}</span>
                    </button>
                  )}
                </>
              )}

              {hasParent && (
                <button
                  type="button"
                  className="df-mobile-more-item"
                  onClick={() => {
                    onToggleDrawer();
                    setMoreOpen(false);
                  }}
                >
                  <Menu size={14} />
                  <span>{t("mobile.switchDrawer")}</span>
                </button>
              )}

              {hasDoneInLayer && (
                <button
                  type="button"
                  className="df-mobile-more-item"
                  onClick={() => {
                    onSweepDone();
                    setMoreOpen(false);
                  }}
                >
                  <CheckCheck size={14} />
                  <span>{t("mobile.sweepLayerDone")}</span>
                </button>
              )}

              {backlinks.length > 0 && onJumpBacklink && (
                <>
                  <div className="df-mobile-more-sep" />
                  <div className="df-mobile-more-label">{t("mobile.referencedCount", { count: backlinks.length })}</div>
                  {backlinks.slice(0, 5).map((bl) => (
                    <button
                      key={`${bl.fromBoardId}:${bl.fromNodeId}`}
                      type="button"
                      className="df-mobile-more-item"
                      data-testid="mobile-more-backlink"
                      onClick={() => {
                        onJumpBacklink(bl);
                        setMoreOpen(false);
                      }}
                    >
                      <Link2 size={13.5} />
                      <span>{bl.fromBoardName}</span>
                    </button>
                  ))}
                </>
              )}

              <div className="df-mobile-more-sep" />
              <div ref={themeSeg.containerRef} className="df-mobile-theme-seg" role="group" aria-label={t("theme.switchAria")}>
                <span ref={themeSeg.thumbRef} className="df-seg-thumb" aria-hidden="true" />
                {themes.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    data-testid={`mobile-theme-${item.id}`}
                    data-seg-active={item.id === theme ? "true" : undefined}
                    aria-pressed={item.id === theme}
                    className={`df-mobile-theme-btn${item.id === theme ? " active" : ""}`}
                    onClick={() => {
                      onSelectTheme(item.id);
                      setMoreOpen(false);
                    }}
                  >
                    {item.id === "day" ? (
                      <Sun size={13} strokeWidth={1.9} />
                    ) : (
                      <Moon size={13} strokeWidth={1.9} />
                    )}
                    <span>{item.name}</span>
                  </button>
                ))}
              </div>
              <div
                ref={localeSeg.containerRef}
                className="df-mobile-theme-seg df-mobile-locale-seg"
                role="group"
                aria-label={t("locale.switchAria")}
                data-testid="mobile-locale-seg"
                data-locale={locale}
              >
                <span ref={localeSeg.thumbRef} className="df-seg-thumb" aria-hidden="true" />
                {LOCALE_OPTIONS.map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    data-testid={`mobile-locale-${opt.id}`}
                    data-seg-active={opt.id === locale ? "true" : undefined}
                    aria-pressed={opt.id === locale}
                    className={`df-mobile-theme-btn${opt.id === locale ? " active" : ""}`}
                    onClick={() => {
                      setLocale(opt.id);
                      setMoreOpen(false);
                    }}
                  >
                    {opt.id === "en" && <Globe size={12.5} strokeWidth={1.9} aria-hidden="true" />}
                    <span>{opt.shortLabel}</span>
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
    </header>
  );
};
