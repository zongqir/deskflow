import React, { useEffect, useRef, useState } from "react";
import {
  ArrowLeft, ArrowUpLeft, CheckCheck, Clock, Eye, FileText, Image as ImageIcon, LayoutGrid, LayoutList, Link2, Loader2, LocateFixed, Menu,
  Moon, MoreHorizontal, Network, Redo2, Search, Sparkles, Sun, Undo2,
} from "lucide-react";
import type { BoardBacklink } from "../../shared/contracts.js";
import type { LayerBreadcrumb } from "../domain/layerTree.js";
import type { PortalReturnEntry } from "../domain/index.js";
import { THEMES, type ThemeId } from "../hooks/themeDefs.js";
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
  const [moreOpen, setMoreOpen] = useState(false);
  const showCardTime = useShowCardTime();
  const moreWrapRef = useRef<HTMLDivElement>(null);
  const viewSeg = useSegmentedThumb(mobileView);
  const themeSeg = useSegmentedThumb(theme, moreOpen ? 1 : 0);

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
            title="返回上一层"
            aria-label="返回上一层"
            onClick={() => onJumpDepth(crumbs.length - 2)}
          >
            <ArrowLeft size={17} strokeWidth={2} />
          </button>
        ) : (
          <button
            type="button"
            className="df-mh-btn"
            data-testid="mobile-drawer-btn"
            title="盘面抽屉"
            aria-label="打开盘面抽屉"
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
            title={`返回「${portalReturn.boardName}」`}
            aria-label={`返回「${portalReturn.boardName}」`}
            onClick={onReturnPortalSource}
          >
            <ArrowUpLeft size={13} strokeWidth={2.2} />
            <span>返回</span>
          </button>
        )}
        <span className={`df-mh-title${showCompactTitle ? " visible" : ""}`}>
          {current?.title ?? "DeskFlow"}
        </span>
        {isOffline ? (
          <span className="df-offline-pill" title="离线缓存模式，联网后自动同步">
            离线
          </span>
        ) : saveState !== "saved" ? (
          <span
            className={`df-save-dot ${saveState}`}
            aria-label={saveState === "saving" ? "同步中" : "同步异常"}
          />
        ) : null}
      </div>

      <div ref={viewSeg.containerRef} className="df-mh-seg" role="tablist" aria-label="视图切换">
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
          <span>清单</span>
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
          <span>画布</span>
        </button>
      </div>

      <div className="df-mh-right">
        <button
          type="button"
          className="df-mh-btn"
          title="全局搜索与今日分诊"
          aria-label="搜索"
          onClick={onOpenCommandPalette}
        >
          <Search size={16} strokeWidth={1.9} />
        </button>

        <div ref={moreWrapRef} className="df-theme-wrap">
          <button
            type="button"
            className="df-mh-btn"
            title="更多操作与主题"
            aria-label="更多"
            onClick={() => setMoreOpen((v) => !v)}
          >
            <MoreHorizontal size={17} strokeWidth={1.9} />
          </button>
          {moreOpen && (
            <div className="df-mobile-more-menu">
              <div className="df-mobile-more-row">
                <button type="button" className="df-mobile-more-act" disabled={!canUndo} onClick={() => { onUndo(); setMoreOpen(false); }}>
                  <Undo2 size={14} /><span>撤销</span>
                </button>
                <button type="button" className="df-mobile-more-act" disabled={!canRedo} onClick={() => { onRedo(); setMoreOpen(false); }}>
                  <Redo2 size={14} /><span>重做</span>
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
                <span>{showCardTime ? "隐藏卡片时间" : "显示卡片时间"}</span>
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
                    {aiBusy ? "取消 AI 推演" : hasCanvasContent ? "AI 融入 / 画盘" : "AI 画新盘"}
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
                  <FileText size={14} /><span>原文溯源 ({sourcesCount})</span>
                </button>
              )}

              {mobileView === "canvas" && (
                <>
                  <button type="button" className="df-mobile-more-item" onClick={() => { onToggleFocusOnly(); setMoreOpen(false); }}>
                    <Eye size={14} /><span>{focusOnly ? "显示全部卡片" : "只看重点卡片"}</span>
                  </button>
                  <button type="button" className="df-mobile-more-item" onClick={() => { onResetZoom(); setMoreOpen(false); }}>
                    <LocateFixed size={14} /><span>一键复位居中 ({zoomPct}%)</span>
                  </button>
                  <button type="button" className="df-mobile-more-item" onClick={() => { onAutoLayout(); setMoreOpen(false); }}>
                    <LayoutGrid size={14} /><span>一键自动重排</span>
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
                      <span>{exportingImage ? "正在生成图片…" : "复制画布图片"}</span>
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
                  <span>切换盘面抽屉</span>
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
                  <span>扫除本层已完成</span>
                </button>
              )}

              {backlinks.length > 0 && onJumpBacklink && (
                <>
                  <div className="df-mobile-more-sep" />
                  <div className="df-mobile-more-label">被 {backlinks.length} 处引用</div>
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
              <div ref={themeSeg.containerRef} className="df-mobile-theme-seg" role="group" aria-label="昼夜主题切换">
                <span ref={themeSeg.thumbRef} className="df-seg-thumb" aria-hidden="true" />
                {THEMES.map((t) => (
                  <button
                    key={t.id}
                    type="button"
                    data-testid={`mobile-theme-${t.id}`}
                    data-seg-active={t.id === theme ? "true" : undefined}
                    aria-pressed={t.id === theme}
                    className={`df-mobile-theme-btn${t.id === theme ? " active" : ""}`}
                    onClick={() => {
                      onSelectTheme(t.id);
                      setMoreOpen(false);
                    }}
                  >
                    {t.id === "day" ? (
                      <Sun size={13} strokeWidth={1.9} />
                    ) : (
                      <Moon size={13} strokeWidth={1.9} />
                    )}
                    <span>{t.name}</span>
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
