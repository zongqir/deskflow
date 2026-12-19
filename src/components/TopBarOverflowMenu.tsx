import React, { useEffect } from "react";
import { createPortal } from "react-dom";
import { CheckCheck, FileText, Image as ImageIcon, Moon, Redo2, SquareDashed, Sun, Undo2 } from "lucide-react";
import { THEMES, type ThemeId } from "../hooks/themeDefs.js";
import { useFloatingAnchor, type AnchorBox } from "../hooks/useFloatingAnchor.js";
import { useAnimatedValue } from "../hooks/useAnimatedMount.js";
import { useSegmentedThumb } from "../hooks/useSegmentedThumb.js";

export interface TopBarOverflowMenuProps {
  anchor: AnchorBox | null;
  triggerRef: React.RefObject<HTMLButtonElement | null>;
  canUndo: boolean;
  canRedo: boolean;
  hasDoneInLayer: boolean;
  hasCanvasContent: boolean;
  exportingImage: boolean;
  sourcesCount: number;
  theme: ThemeId;
  onUndo: () => void;
  onRedo: () => void;
  onCreateEmptyFrame?: () => void;
  onSweepDone: () => void;
  onOpenSources?: () => void;
  onExportImage?: () => void;
  onSelectTheme: (theme: ThemeId) => void;
  onClose: () => void;
}

export const TopBarOverflowMenu: React.FC<TopBarOverflowMenuProps> = ({
  anchor,
  triggerRef,
  canUndo,
  canRedo,
  hasDoneInLayer,
  hasCanvasContent,
  exportingImage,
  sourcesCount,
  theme,
  onUndo,
  onRedo,
  onCreateEmptyFrame,
  onSweepDone,
  onOpenSources,
  onExportImage,
  onSelectTheme,
  onClose,
}) => {
  const open = anchor !== null;
  const presence = useAnimatedValue(anchor, 95);
  const { floatingRef, style } = useFloatingAnchor<HTMLDivElement>({
    anchor: presence.value,
    placement: "bottom-end",
    fallbackPlacements: ["bottom-start", "left-start"],
    offsetPx: 8,
    padding: { top: 12, bottom: 20, left: 12, right: 12 },
  });
  const themeSeg = useSegmentedThumb(theme, open ? 1 : 0);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (!target) return;
      if (floatingRef.current?.contains(target) || triggerRef.current?.contains(target)) return;
      onClose();
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [floatingRef, onClose, open, triggerRef]);

  if (!presence.value) return null;

  const hasMiddleActions =
    Boolean(onCreateEmptyFrame) || hasDoneInLayer || (sourcesCount > 0 && Boolean(onOpenSources)) || Boolean(onExportImage);

  return createPortal(
    <div
      ref={floatingRef}
      className={`df-nab-more-pop df-topbar-more-pop${presence.exiting ? " is-exiting" : ""}`}
      role="menu"
      aria-label="更多画布操作"
      aria-hidden={presence.exiting || undefined}
      data-testid="topbar-more-menu"
      style={style}
      onPointerDown={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
    >
      <div className="df-tb-more-pair">
        <button
          type="button"
          role="menuitem"
          className="df-tb-pair-btn"
          data-testid="topbar-undo-btn"
          disabled={!canUndo}
          onClick={onUndo}
        >
          <Undo2 size={13.5} strokeWidth={1.85} />
          <span>撤销</span>
        </button>
        <button
          type="button"
          role="menuitem"
          className="df-tb-pair-btn"
          data-testid="topbar-redo-btn"
          disabled={!canRedo}
          onClick={onRedo}
        >
          <Redo2 size={13.5} strokeWidth={1.85} />
          <span>重做</span>
        </button>
      </div>

      {hasMiddleActions && <div className="df-nab-more-sep" aria-hidden="true" />}

      {onCreateEmptyFrame && (
        <button
          type="button"
          role="menuitem"
          className="df-nab-more-row"
          data-testid="topbar-new-frame-btn"
          onClick={() => {
            onCreateEmptyFrame();
            onClose();
          }}
        >
          <span className="df-nab-more-row-left">
            <SquareDashed size={14} strokeWidth={1.8} />
            <span>新建阶段底框</span>
          </span>
          <kbd className="df-nab-more-kbd">G</kbd>
        </button>
      )}

      {hasDoneInLayer && (
        <button
          type="button"
          role="menuitem"
          className="df-nab-more-row"
          data-testid="topbar-sweep-done-btn"
          onClick={() => {
            onSweepDone();
            onClose();
          }}
        >
          <span className="df-nab-more-row-left">
            <CheckCheck size={14} strokeWidth={1.8} />
            <span>扫除已完成</span>
          </span>
        </button>
      )}

      {sourcesCount > 0 && onOpenSources && (
        <button
          type="button"
          role="menuitem"
          className="df-nab-more-row"
          data-testid="topbar-sources-btn"
          onClick={() => {
            onOpenSources();
            onClose();
          }}
        >
          <span className="df-nab-more-row-left">
            <FileText size={14} strokeWidth={1.8} />
            <span>原文溯源</span>
          </span>
          <span className="df-nab-more-val df-chip-count">{sourcesCount}</span>
        </button>
      )}

      {onExportImage && (
        <button
          type="button"
          role="menuitem"
          className="df-nab-more-row"
          data-testid="topbar-export-image"
          disabled={!hasCanvasContent || exportingImage}
          onClick={() => {
            onExportImage();
            onClose();
          }}
        >
          <span className="df-nab-more-row-left">
            <ImageIcon size={14} strokeWidth={1.8} />
            <span>{exportingImage ? "生成图片中…" : "复制画布图片"}</span>
          </span>
        </button>
      )}

      <div className="df-nab-more-sep" aria-hidden="true" />

      <div
        ref={themeSeg.containerRef}
        className="df-tb-theme-seg"
        role="group"
        aria-label="昼夜主题切换"
        data-testid="topbar-theme-seg"
        data-theme={theme}
      >
        <span ref={themeSeg.thumbRef} className="df-seg-thumb" aria-hidden="true" />
        {THEMES.map((t) => {
          const active = t.id === theme;
          return (
            <button
              key={t.id}
              type="button"
              data-testid={`topbar-theme-${t.id}`}
              data-seg-active={active ? "true" : undefined}
              aria-pressed={active}
              className={`df-shape-opt${active ? " active" : ""}`}
              onClick={() => onSelectTheme(t.id)}
            >
              {t.id === "day" ? <Sun size={13} strokeWidth={1.85} /> : <Moon size={13} strokeWidth={1.85} />}
              <span>{t.name}</span>
            </button>
          );
        })}
      </div>
    </div>,
    document.querySelector(".df-app") ?? document.body
  );
};
