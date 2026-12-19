import React, { useCallback, useEffect, useRef, useState } from "react";
import type { OrbKind } from "../../shared/types.js";
import { getOrbSpecs, ORB_LABELS } from "../../shared/orbSpecs.js";
import { clamp } from "../domain/geometry.js";
import { useI18n } from "../hooks/useLocale.js";
import { useWarmTooltip } from "../hooks/useWarmTooltip.js";
import { useUiTransientStore } from "../store/useUiTransientStore.js";
import { OrbIcon } from "./OrbIcon.js";

const ORB_PEEK_DELAY_MS = 280;
const ORB_PEEK_WARM_MS = 240;

export { ORB_LABELS };

interface OpticalDockProps {
  activeOrb: OrbKind | null;
  selectedCount: number;
  attachedOrbs: Set<OrbKind>;
  disableDrag?: boolean;
  onClickOrb: (kind: OrbKind) => void;
  onOrbDragHover: (clientX: number, clientY: number) => void;
  onOrbDragDrop: (kind: OrbKind, clientX: number, clientY: number) => void;
  onOrbDragCancel: () => void;
}

export const OpticalDock: React.FC<OpticalDockProps> = ({
  activeOrb,
  selectedCount,
  attachedOrbs,
  disableDrag = false,
  onClickOrb,
  onOrbDragHover,
  onOrbDragDrop,
  onOrbDragCancel,
}) => {
  const { locale, t } = useI18n();
  const orbSpecs = getOrbSpecs(locale);
  const [draggingKind, setDraggingKind] = useState<OrbKind | null>(null);
  const orbOverTarget = useUiTransientStore(
    (s) => Boolean(s.orbTargetId || s.crumbOrbTarget || s.focalOrbTarget)
  );
  const setOrbPeekKind = useUiTransientStore((s) => s.setOrbPeekKind);
  const trayRef = useRef<HTMLDivElement | null>(null);
  const ghostElRef = useRef<HTMLDivElement | null>(null);
  const ghostPosRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });
  const dragRafRef = useRef<number | null>(null);
  const peekWarmRef = useRef(false);
  const peekOpenTimerRef = useRef<number | null>(null);
  const peekCoolTimerRef = useRef<number | null>(null);
  const peekDisabled = disableDrag || Boolean(draggingKind) || Boolean(activeOrb) || selectedCount > 0;
  const dockTip = useWarmTooltip(trayRef, disableDrag || Boolean(draggingKind));

  const clearPeekOpenTimer = useCallback(() => {
    if (peekOpenTimerRef.current !== null) {
      window.clearTimeout(peekOpenTimerRef.current);
      peekOpenTimerRef.current = null;
    }
  }, []);

  const dismissPeek = useCallback(
    (coolWarm = true) => {
      clearPeekOpenTimer();
      if (peekCoolTimerRef.current !== null) {
        window.clearTimeout(peekCoolTimerRef.current);
        peekCoolTimerRef.current = null;
      }
      if (coolWarm) peekWarmRef.current = false;
      setOrbPeekKind(null);
    },
    [clearPeekOpenTimer, setOrbPeekKind]
  );

  const schedulePeek = useCallback(
    (kind: OrbKind) => {
      if (peekDisabled) return;
      if (peekCoolTimerRef.current !== null) {
        window.clearTimeout(peekCoolTimerRef.current);
        peekCoolTimerRef.current = null;
      }
      clearPeekOpenTimer();
      if (kind === "reset") {
        setOrbPeekKind(null);
        return;
      }
      if (peekWarmRef.current) {
        setOrbPeekKind(kind);
        return;
      }
      peekOpenTimerRef.current = window.setTimeout(() => {
        peekOpenTimerRef.current = null;
        peekWarmRef.current = true;
        setOrbPeekKind(kind);
      }, ORB_PEEK_DELAY_MS);
    },
    [clearPeekOpenTimer, peekDisabled, setOrbPeekKind]
  );

  const handleTrayLeave = useCallback(() => {
    dockTip.handleLeave();
    clearPeekOpenTimer();
    setOrbPeekKind(null);
    if (peekCoolTimerRef.current !== null) window.clearTimeout(peekCoolTimerRef.current);
    peekCoolTimerRef.current = window.setTimeout(() => {
      peekCoolTimerRef.current = null;
      peekWarmRef.current = false;
    }, ORB_PEEK_WARM_MS);
  }, [clearPeekOpenTimer, dockTip, setOrbPeekKind]);

  useEffect(() => {
    if (peekDisabled) dismissPeek();
  }, [dismissPeek, peekDisabled]);

  useEffect(() => {
    return () => {
      if (dragRafRef.current !== null) window.cancelAnimationFrame(dragRafRef.current);
      if (peekOpenTimerRef.current !== null) window.clearTimeout(peekOpenTimerRef.current);
      if (peekCoolTimerRef.current !== null) window.clearTimeout(peekCoolTimerRef.current);
      setOrbPeekKind(null);
    };
  }, [setOrbPeekKind]);

  const handlePointerDown = (e: React.PointerEvent<HTMLButtonElement>, kind: OrbKind) => {
    e.stopPropagation();
    if (disableDrag) {
      onOrbDragCancel();
      onClickOrb(kind);
      return;
    }
    const btn = e.currentTarget;
    btn.setPointerCapture(e.pointerId);
    const sx = e.clientX;
    const sy = e.clientY;
    const dragThreshold = e.pointerType === "touch" ? 14 : 5;
    let dragging = false;
    let prevX = sx;
    let smoothTilt = 0;
    let latestX = sx;
    let latestY = sy;

    const flushFrame = () => {
      dragRafRef.current = null;
      const dx = latestX - prevX;
      prevX = latestX;
      const targetTilt = Math.abs(dx) < 0.6 ? 0 : clamp(dx * 0.42, -9, 9);
      smoothTilt = smoothTilt * 0.55 + targetTilt * 0.45;
      onOrbDragHover(latestX, latestY);
      const el = ghostElRef.current;
      if (el) {
        const ui = useUiTransientStore.getState();
        const locked = Boolean(ui.orbTargetId || ui.crumbOrbTarget || ui.focalOrbTarget);
        const scale = locked ? 1.12 : 1.06;
        el.style.transform = `translate3d(${latestX}px, ${latestY}px, 0) translate(-50%, -50%) rotate(${smoothTilt.toFixed(2)}deg) scale(${scale})`;
      }
    };

    const onMove = (ev: PointerEvent) => {
      latestX = ev.clientX;
      latestY = ev.clientY;
      if (!dragging && Math.hypot(latestX - sx, latestY - sy) > dragThreshold) {
        dragging = true;
        prevX = latestX;
        ghostPosRef.current = { x: latestX, y: latestY };
        setDraggingKind(kind);
      }
      if (!dragging) return;
      ghostPosRef.current = { x: latestX, y: latestY };
      if (dragRafRef.current === null) {
        dragRafRef.current = window.requestAnimationFrame(flushFrame);
      }
    };

    const onUp = (ev: PointerEvent) => {
      btn.removeEventListener("pointermove", onMove);
      btn.removeEventListener("pointerup", onUp);
      btn.removeEventListener("pointercancel", onUp);
      if (dragRafRef.current !== null) {
        window.cancelAnimationFrame(dragRafRef.current);
        dragRafRef.current = null;
      }
      setDraggingKind(null);
      if (!dragging) {
        onOrbDragCancel();
        onClickOrb(kind);
      } else {
        onOrbDragDrop(kind, ev.clientX, ev.clientY);
      }
    };

    btn.addEventListener("pointermove", onMove);
    btn.addEventListener("pointerup", onUp);
    btn.addEventListener("pointercancel", onUp);
  };

  const ghostSpec = draggingKind ? orbSpecs.find((o) => o.kind === draggingKind) : null;

  return (
    <>
      <div
        className="df-dock-wrap"
        onPointerDown={(e) => e.stopPropagation()}
        onDoubleClick={(e) => e.stopPropagation()}
      >
        <div ref={trayRef} className="df-orb-tray" onMouseLeave={handleTrayLeave}>
          {orbSpecs.map((spec) => {
            const isStamped = activeOrb === spec.kind;
            const isAttached = selectedCount > 0 && attachedOrbs.has(spec.kind);
            const isCompactAction = spec.kind === "reset";
            const tipLabel = isStamped ? t("orb.stampPrefix", { label: spec.shortLabel }) : spec.titleLabel;
            const tipKbd = isStamped ? "Esc" : spec.shortcutKey;
            const tipHandlers = dockTip.bindTip(tipLabel, tipKbd);
            return (
              <React.Fragment key={spec.kind}>
                {spec.dividerBefore && <div className="df-orb-sep" />}
                <button
                  type="button"
                  data-testid={`dock-orb-${spec.kind}`}
                  data-attached={isAttached ? "true" : "false"}
                  className={`df-orb-btn${isCompactAction ? " is-compact" : ""}${isStamped ? " stamped" : ""}${isAttached ? " attached" : ""}`}
                  aria-label={tipHandlers["aria-label"]}
                  onMouseEnter={(e) => {
                    tipHandlers.onMouseEnter(e);
                    schedulePeek(spec.kind);
                  }}
                  onFocus={tipHandlers.onFocus}
                  onBlur={tipHandlers.onBlur}
                  onPointerDown={(e) => {
                    dockTip.dismissTip();
                    dismissPeek();
                    handlePointerDown(e, spec.kind);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      dockTip.dismissTip();
                      dismissPeek();
                      onClickOrb(spec.kind);
                    }
                  }}
                >
                  <span className={`df-tok df-tok-${spec.kind}`}>
                    <OrbIcon kind={spec.kind} active={isAttached || isStamped} />
                  </span>
                  {!isCompactAction && <span className="df-orb-short">{spec.shortLabel}</span>}
                </button>
              </React.Fragment>
            );
          })}
          {dockTip.tip && !draggingKind && !disableDrag && (
            <div
              className="df-nab-tip df-tip-above"
              role="tooltip"
              style={{ left: `${dockTip.tip.cx}px` }}
            >
              <span>{dockTip.tip.label}</span>
              {dockTip.tip.kbd && <kbd className="df-nab-kbd">{dockTip.tip.kbd}</kbd>}
            </div>
          )}
        </div>
      </div>

      {draggingKind && ghostSpec && (
        <div
          ref={ghostElRef}
          className={`df-ghost-orb${orbOverTarget ? " is-locked" : ""}`}
          style={{
            transform: `translate3d(${ghostPosRef.current.x}px, ${ghostPosRef.current.y}px, 0) translate(-50%, -50%) scale(1.06)`,
          }}
        >
          <span className={`df-tok df-tok-${draggingKind}`}>
            <OrbIcon kind={draggingKind} active />
          </span>
          <span className="df-orb-short">{ghostSpec.shortLabel}</span>
        </div>
      )}
    </>
  );
};
