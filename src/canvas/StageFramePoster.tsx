import React, { useEffect, useRef } from "react";
import { Check } from "lucide-react";
import type { StageFrame } from "../../shared/types.js";
import { resolveStageFrameDisplayTitle, type StageFrameStats } from "../domain/index.js";
import { t as translate } from "../../shared/i18n/index.js";
import { useI18n } from "../hooks/useLocale.js";

interface StageFrameOpticsProps {
  stats: StageFrameStats;
  compact?: boolean;
}

export const StageFrameOpticsRow: React.FC<StageFrameOpticsProps> = ({ stats, compact = false }) => {
  const { t } = useI18n();
  if (stats.isEmpty || stats.allDone) return null;

  if (stats.hasOptics) {
    return (
      <div className={`df-frame-optics${compact ? " is-compact" : ""}`}>
        {stats.waiting > 0 && (
          <span className="df-fo-item" title={t("frame.statWaiting", { count: stats.waiting })}>
            <span className="df-glyph df-glyph-waiting" />
            <span>{stats.waiting}</span>
          </span>
        )}
        {stats.active > 0 && (
          <span className="df-fo-item" title={t("frame.statActive", { count: stats.active })}>
            <span className="df-glyph df-glyph-active" />
            <span>{stats.active}</span>
          </span>
        )}
        {stats.fuzzy > 0 && (
          <span className="df-fo-item" title={t("frame.statFuzzy", { count: stats.fuzzy })}>
            <span className="df-glyph df-glyph-fuzzy" />
            <span>{stats.fuzzy}</span>
          </span>
        )}
        {stats.core > 0 && (
          <span className="df-fo-item" title={t("frame.statCore", { count: stats.core })}>
            <span className="df-glyph df-glyph-core df-fo-core" />
            <span>{stats.core}</span>
          </span>
        )}
        {stats.childFrameCount > 0 && (
          <span className="df-fo-sub">{t("frame.subStagesShort", { count: stats.childFrameCount })}</span>
        )}
      </div>
    );
  }

  if (stats.previewTitles.length > 0) {
    return (
      <div className="df-frame-preview-line">
        {stats.previewTitles.join(" · ")}
      </div>
    );
  }

  if (stats.childFrameCount > 0) {
    return <div className="df-frame-preview-line">{t("frame.subStagesLine", { count: stats.childFrameCount })}</div>;
  }

  return null;
};

export function formatStageFrameCount(stats: StageFrameStats): string {
  if (stats.isEmpty) return translate("common.empty");
  if (stats.allDone) return `${stats.done}/${stats.total}`;
  if (stats.done > 0) return `${stats.done}/${stats.total}`;
  return translate("common.itemCount", { count: stats.total });
}

interface StageFramePosterProps {
  frame: StageFrame;
  stats: StageFrameStats;
  isCompact: boolean;
  onFocusFrame?: (frameId: string) => void;
}

/**
 * Zero-CLS semantic zoom poster overlay (`stage` & `zone` LOD):
 * - Tap/click (<6px travel) smoothly glides camera into this stage/zone.
 * - Drag (>=6px) propagates freely so panning across the canvas never gets trapped.
 */
export const StageFramePoster: React.FC<StageFramePosterProps> = ({
  frame,
  stats,
  isCompact,
  onFocusFrame,
}) => {
  const cleanupRef = useRef<(() => void) | null>(null);
  useEffect(() => () => cleanupRef.current?.(), []);
  const progressPct = stats.total > 0 ? Math.round((stats.done / stats.total) * 100) : 0;
  const displayTitle = resolveStageFrameDisplayTitle(frame, stats);

  return (
    <div
      data-testid="stage-frame-poster"
      data-frame-poster-id={frame.id}
      className={`df-frame-poster${isCompact ? " is-compact" : ""}`}
      onPointerDown={(e) => {
        if (e.button !== 0 || !onFocusFrame) return;
        cleanupRef.current?.();
        const pid = e.pointerId;
        const sx = e.clientX;
        const sy = e.clientY;
        const cleanup = () => {
          window.removeEventListener("pointerup", onUp);
          window.removeEventListener("pointercancel", onCancel);
          cleanupRef.current = null;
        };
        const onUp = (up: PointerEvent) => {
          if (up.pointerId !== pid) return;
          cleanup();
          if (Math.hypot(up.clientX - sx, up.clientY - sy) < 6) {
            onFocusFrame(frame.id);
          }
        };
        const onCancel = (ev: PointerEvent) => {
          if (ev.pointerId === pid) cleanup();
        };
        cleanupRef.current = cleanup;
        window.addEventListener("pointerup", onUp);
        window.addEventListener("pointercancel", onCancel);
      }}
      onDoubleClick={(e) => e.stopPropagation()}
    >
      <div className="df-frame-poster-inner">
        <div className={`df-frame-poster-title${displayTitle.isFallback ? " is-fallback" : ""}`}>{displayTitle.text}</div>
        {!isCompact && (
          <div className="df-frame-poster-meta">
            <span className={`df-frame-poster-count${stats.allDone ? " is-done" : ""}`}>
              {stats.allDone && <Check size={10} strokeWidth={2.8} aria-hidden="true" />}
              <span>{formatStageFrameCount(stats)}</span>
            </span>
            {stats.hasOptics && <StageFrameOpticsRow stats={stats} compact />}
          </div>
        )}
        {!isCompact && stats.done > 0 && (
          <div className="df-frame-poster-rail">
            <div className="df-frame-poster-fill" style={{ width: `${progressPct}%` }} />
          </div>
        )}
      </div>
    </div>
  );
};
