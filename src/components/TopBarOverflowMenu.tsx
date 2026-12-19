import React, { useEffect } from "react";
import { createPortal } from "react-dom";
import { CheckCheck, FileText, Globe, Image as ImageIcon, Moon, Redo2, SquareDashed, Sun, Undo2 } from "lucide-react";
import { LOCALE_OPTIONS } from "../../shared/i18n/index.js";
import { getThemes, type ThemeId } from "../hooks/themeDefs.js";
import { useFloatingAnchor, type AnchorBox } from "../hooks/useFloatingAnchor.js";
import { useAnimatedValue } from "../hooks/useAnimatedMount.js";
import { useI18n } from "../hooks/useLocale.js";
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
  const { locale, setLocale, t } = useI18n();
  const open = anchor !== null;
  const presence = useAnimatedValue(anchor, 95);
  const { floatingRef, style } = useFloatingAnchor<HTMLDivElement>({
    anchor: presence.value,
    placement: "bottom-end",
    fallbackPlacements: ["bottom-start", "left-start"],
    offsetPx: 8,
    padding: { top: 12, bottom: 20, left: 12, right: 12 },
  });
  const themeSeg = useSegmentedThumb(`${theme}:${locale}`, open ? 1 : 0);
  const localeSeg = useSegmentedThumb(locale, open ? 1 : 0);
  const themes = getThemes(locale);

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
      aria-label={t("topbar.moreAria")}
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
          <span>{t("common.undo")}</span>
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
          <span>{t("common.redo")}</span>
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
            <span>{t("topbar.newFrame")}</span>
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
            <span>{t("topbar.sweepDone")}</span>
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
            <span>{t("topbar.sources")}</span>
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
            <span>{exportingImage ? t("topbar.exportingImage") : t("topbar.copyCanvasImage")}</span>
          </span>
        </button>
      )}

      <div className="df-nab-more-sep" aria-hidden="true" />

      <div
        ref={themeSeg.containerRef}
        className="df-tb-theme-seg"
        role="group"
        aria-label={t("theme.switchAria")}
        data-testid="topbar-theme-seg"
        data-theme={theme}
      >
        <span ref={themeSeg.thumbRef} className="df-seg-thumb" aria-hidden="true" />
        {themes.map((item) => {
          const active = item.id === theme;
          return (
            <button
              key={item.id}
              type="button"
              data-testid={`topbar-theme-${item.id}`}
              data-seg-active={active ? "true" : undefined}
              aria-pressed={active}
              className={`df-shape-opt${active ? " active" : ""}`}
              onClick={() => onSelectTheme(item.id)}
            >
              {item.id === "day" ? <Sun size={13} strokeWidth={1.85} /> : <Moon size={13} strokeWidth={1.85} />}
              <span>{item.name}</span>
            </button>
          );
        })}
      </div>

      <div
        ref={localeSeg.containerRef}
        className="df-tb-theme-seg df-tb-locale-seg"
        role="group"
        aria-label={t("locale.switchAria")}
        data-testid="topbar-locale-seg"
        data-locale={locale}
      >
        <span ref={localeSeg.thumbRef} className="df-seg-thumb" aria-hidden="true" />
        {LOCALE_OPTIONS.map((opt) => {
          const active = opt.id === locale;
          return (
            <button
              key={opt.id}
              type="button"
              data-testid={`topbar-locale-${opt.id}`}
              data-seg-active={active ? "true" : undefined}
              aria-pressed={active}
              className={`df-shape-opt${active ? " active" : ""}`}
              onClick={() => setLocale(opt.id)}
            >
              {opt.id === "en" && <Globe size={12.5} strokeWidth={1.85} aria-hidden="true" />}
              <span>{opt.shortLabel}</span>
            </button>
          );
        })}
      </div>
    </div>,
    document.querySelector(".df-app") ?? document.body
  );
};
