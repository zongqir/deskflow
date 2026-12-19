import { useLayoutEffect, useRef } from "react";

/**
 * Drives a shared GPU-composited sliding pill indicator (`.df-seg-thumb`) inside any segmented
 * control using unscaled local layout geometry (`offsetLeft/Top/Width/Height`), preventing
 * initial-mount fly-in and staying accurate even inside CSS entrance `scale()` animations.
 */
export function useSegmentedThumb<T extends HTMLElement = HTMLDivElement>(
  activeKey: string,
  layoutDeps = 0
) {
  const containerRef = useRef<T | null>(null);
  const thumbRef = useRef<HTMLSpanElement | null>(null);

  useLayoutEffect(() => {
    const container = containerRef.current;
    const thumb = thumbRef.current;
    if (!container || !thumb) return;

    const sync = () => {
      const activeEl = container.querySelector<HTMLElement>('[data-seg-active="true"]');
      if (!activeEl || activeEl.offsetWidth <= 0) {
        thumb.style.opacity = "0";
        container.removeAttribute("data-thumb-measured");
        return;
      }
      thumb.style.width = `${activeEl.offsetWidth}px`;
      thumb.style.height = `${activeEl.offsetHeight}px`;
      thumb.style.transform = `translate3d(${activeEl.offsetLeft}px, ${activeEl.offsetTop}px, 0)`;
      thumb.style.opacity = "1";
      container.setAttribute("data-thumb-measured", "true");
    };

    sync();

    let rafId = 0;
    if (!container.hasAttribute("data-thumb-ready")) {
      rafId = window.requestAnimationFrame(() => {
        container.setAttribute("data-thumb-ready", "true");
      });
    }

    if (typeof ResizeObserver === "undefined") {
      return () => {
        if (rafId) window.cancelAnimationFrame(rafId);
      };
    }

    const ro = new ResizeObserver(() => {
      sync();
    });
    ro.observe(container);
    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
      ro.disconnect();
    };
  }, [activeKey, layoutDeps]);

  return { containerRef, thumbRef };
}
