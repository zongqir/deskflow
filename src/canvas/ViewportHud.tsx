import React, { useRef } from "react";
import { LocateFixed } from "lucide-react";
import { formatModKbd, useWarmTooltip } from "../hooks/useWarmTooltip.js";
import { useI18n } from "../hooks/useLocale.js";

interface ViewportHudProps {
  scale: number;
  zoomPctRef?: React.RefObject<HTMLSpanElement | null>;
  isDrifted: boolean;
  isLost: boolean;
  onFitView: () => void;
  onResetZoom100: () => void;
}

export const ViewportHud: React.FC<ViewportHudProps> = ({
  scale,
  zoomPctRef,
  isDrifted,
  isLost,
  onFitView,
  onResetZoom100,
}) => {
  const { t } = useI18n();
  const hudRef = useRef<HTMLDivElement | null>(null);
  const hudTip = useWarmTooltip(hudRef, false);
  const zoomPct = Math.round(scale * 100);
  const showReset = isDrifted || isLost;

  return (
    <div
      ref={hudRef}
      className={`df-viewport-hud${isLost ? " is-lost" : isDrifted ? " is-drifted" : ""}`}
      data-testid="canvas-viewport-hud"
      data-drifted={isDrifted ? "1" : "0"}
      data-lost={isLost ? "1" : "0"}
      onPointerDown={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onMouseLeave={hudTip.handleLeave}
    >
      {showReset && (
        <>
          <button
            type="button"
            className={`df-vh-btn df-vh-icon df-vh-reset${isLost ? " is-lost" : " is-drifted"}`}
            data-testid="canvas-reset-view-btn"
            {...hudTip.bindTip(t("hud.fitCenter"), formatModKbd("0"))}
            onClick={onFitView}
          >
            <LocateFixed size={13.5} strokeWidth={1.95} />
          </button>
          <span className="df-vh-sep" aria-hidden="true" />
        </>
      )}
      <button
        type="button"
        className="df-vh-btn df-vh-pct"
        data-testid="canvas-zoom-pct-btn"
        {...hudTip.bindTip(zoomPct === 100 ? t("hud.fitCenter") : t("hud.reset100"), formatModKbd("0"))}
        onClick={onResetZoom100}
      >
        <span ref={zoomPctRef} data-testid="topbar-zoom-pct">
          {zoomPct}%
        </span>
      </button>

      {hudTip.tip && (
        <div
          className="df-nab-tip df-tip-above"
          role="tooltip"
          data-testid="viewport-hud-tooltip"
          style={{ left: `${hudTip.tip.cx}px` }}
        >
          <span>{hudTip.tip.label}</span>
          {hudTip.tip.kbd && <kbd className="df-nab-kbd">{hudTip.tip.kbd}</kbd>}
        </div>
      )}
    </div>
  );
};
