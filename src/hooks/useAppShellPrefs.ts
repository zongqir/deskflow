import { useCallback, useEffect, useRef, useState } from "react";
import type { CanvasLayer, OrbKind, ViewportState } from "../../shared/types.js";
import { computeFitViewport } from "../domain/index.js";
import {
  parseStoredTheme,
  resolveInitialTheme,
  THEME_META_COLORS,
  THEME_STORAGE_KEY,
  type ThemeId,
} from "./themeDefs.js";
import type { ToastOptions } from "./useSessionSync.js";

export interface ToastState {
  text: string;
  undo?: boolean;
  reload?: boolean;
  actionLabel?: string;
  onAction?: () => void;
}

function systemPrefersDark(): boolean {
  try {
    return window.matchMedia?.("(prefers-color-scheme: dark)").matches ?? false;
  } catch {
    return false;
  }
}

export function useAppShellPrefs(
  currentLayer: CanvasLayer,
  pathLength: number,
  onViewportChange: (vp: ViewportState) => void
) {
  const [mobileView, setMobileView] = useState<"list" | "canvas">(() => {
    try {
      return sessionStorage.getItem("deskflow-mobile-view") === "canvas" ? "canvas" : "list";
    } catch {
      return "list";
    }
  });

  const [theme, setTheme] = useState<ThemeId>(() => {
    let saved: string | null;
    try {
      saved = localStorage.getItem(THEME_STORAGE_KEY);
    } catch {
      saved = null;
    }
    return resolveInitialTheme(saved, systemPrefersDark());
  });

  const [toast, setToast] = useState<ToastState | null>(null);
  const [poppedTarget, setPoppedTarget] = useState<{ id: string; kind?: OrbKind } | null>(null);
  const [layerAnim, setLayerAnim] = useState<"in" | "out" | "fade" | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const popTimerRef = useRef<number | null>(null);
  const layerAnimTimerRef = useRef<number | null>(null);

  const showToast = useCallback((text: string, opts?: ToastOptions) => {
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    setToast({
      text,
      undo: opts?.undo,
      reload: opts?.reload,
      actionLabel: opts?.actionLabel,
      onAction: opts?.onAction,
    });
    if (opts?.reload) {
      toastTimerRef.current = null;
      return;
    }
    const duration = opts?.actionLabel ? 6500 : opts?.undo ? 4200 : 2200;
    toastTimerRef.current = window.setTimeout(() => setToast(null), duration);
  }, []);

  const triggerPop = useCallback((id: string, kind?: OrbKind) => {
    if (popTimerRef.current !== null) window.clearTimeout(popTimerRef.current);
    setPoppedTarget(null);
    window.requestAnimationFrame(() => setPoppedTarget({ id, kind }));
    popTimerRef.current = window.setTimeout(() => {
      popTimerRef.current = null;
      setPoppedTarget((cur) => (cur?.id === id ? null : cur));
    }, 300);
  }, []);

  const triggerLayerAnim = useCallback((dir: "in" | "out" | "fade") => {
    if (layerAnimTimerRef.current !== null) window.clearTimeout(layerAnimTimerRef.current);
    setLayerAnim(null);
    window.requestAnimationFrame(() => setLayerAnim(dir));
    layerAnimTimerRef.current = window.setTimeout(() => {
      layerAnimTimerRef.current = null;
      setLayerAnim(null);
    }, 220);
  }, []);

  const selectTheme = useCallback((next: ThemeId) => {
    setTheme(next);
    try {
      localStorage.setItem(THEME_STORAGE_KEY, next);
    } catch {
      // ignore storage restrictions
    }
  }, []);

  const toggleTheme = useCallback(() => {
    setTheme((prev) => {
      const next: ThemeId = prev === "day" ? "night" : "day";
      try {
        localStorage.setItem(THEME_STORAGE_KEY, next);
      } catch {
        // ignore storage restrictions
      }
      return next;
    });
  }, []);

  // Follow OS prefers-color-scheme live until user sets an explicit manual preference
  useEffect(() => {
    const mq = window.matchMedia?.("(prefers-color-scheme: dark)");
    if (!mq) return;
    const onChange = (e: MediaQueryListEvent) => {
      let saved: string | null;
      try {
        saved = localStorage.getItem(THEME_STORAGE_KEY);
      } catch {
        saved = null;
      }
      if (parseStoredTheme(saved) === null) {
        setTheme(e.matches ? "night" : "day");
      }
    };
    mq.addEventListener?.("change", onChange);
    return () => mq.removeEventListener?.("change", onChange);
  }, []);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    const color = THEME_META_COLORS[theme];
    document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]').forEach((meta) => {
      meta.content = color;
    });
  }, [theme]);

  const handleChangeMobileView = useCallback(
    (nextView: "list" | "canvas") => {
      setMobileView(nextView);
      try {
        sessionStorage.setItem("deskflow-mobile-view", nextView);
      } catch {
        // ignore storage restrictions
      }
      if (nextView === "canvas") {
        triggerLayerAnim("fade");
        window.requestAnimationFrame(() => {
          onViewportChange(
            computeFitViewport(
              currentLayer.nodes,
              window.visualViewport?.width ?? window.innerWidth,
              window.visualViewport?.height ?? window.innerHeight,
              pathLength > 0,
              currentLayer.frames ?? [],
              "readable"
            )
          );
        });
      }
    },
    [currentLayer.frames, currentLayer.nodes, onViewportChange, pathLength, triggerLayerAnim]
  );

  return {
    mobileView,
    theme,
    toast,
    setToast,
    poppedId: poppedTarget?.id ?? null,
    poppedKind: poppedTarget?.kind ?? null,
    layerAnim,
    showToast,
    triggerPop,
    triggerLayerAnim,
    selectTheme,
    toggleTheme,
    handleChangeMobileView,
  };
}
