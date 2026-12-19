import React, { useLayoutEffect, useRef } from "react";
import {
  PresenceExitingContext,
  useAnimatedMount,
  useAnimatedValue,
} from "../hooks/useAnimatedMount.js";

function useInertWhileExiting(exiting: boolean) {
  const wrapperRef = useRef<HTMLDivElement | null>(null);

  useLayoutEffect(() => {
    const el = wrapperRef.current as (HTMLDivElement & { inert?: boolean }) | null;
    if (!el) return;
    if ("inert" in el) el.inert = exiting;
    if (exiting) {
      const active = document.activeElement;
      if (active instanceof HTMLElement && el.contains(active)) {
        active.blur();
      }
    }
  }, [exiting]);

  return wrapperRef;
}

interface PresenceProps {
  open: boolean;
  exitMs?: number;
  children: React.ReactNode | ((exiting: boolean) => React.ReactNode);
}

/**
 * Zero-layout-box (`display: contents`) presence wrapper that stamps `.is-exiting`
 * on unmount, immediately releases focus & interactivity (`inert`), and runs CSS exit keyframes.
 */
export const Presence: React.FC<PresenceProps> = ({ open, exitMs = 110, children }) => {
  const { mounted, exiting } = useAnimatedMount(open, exitMs);
  const wrapperRef = useInertWhileExiting(exiting);
  if (!mounted) return null;
  return (
    <PresenceExitingContext.Provider value={exiting}>
      <div
        ref={wrapperRef}
        className={`df-presence${exiting ? " is-exiting" : ""}`}
        aria-hidden={exiting || undefined}
      >
        {typeof children === "function" ? children(exiting) : children}
      </div>
    </PresenceExitingContext.Provider>
  );
};

interface ValuePresenceProps<T> {
  value: T | null | undefined;
  exitMs?: number;
  children: (value: T, exiting: boolean) => React.ReactNode;
}

export function ValuePresence<T>({
  value,
  exitMs = 110,
  children,
}: ValuePresenceProps<T>): React.ReactElement | null {
  const { value: current, exiting } = useAnimatedValue(value, exitMs);
  const wrapperRef = useInertWhileExiting(exiting);
  if (current === null) return null;
  return (
    <PresenceExitingContext.Provider value={exiting}>
      <div
        ref={wrapperRef}
        className={`df-presence${exiting ? " is-exiting" : ""}`}
        aria-hidden={exiting || undefined}
      >
        {children(current, exiting)}
      </div>
    </PresenceExitingContext.Provider>
  );
}
