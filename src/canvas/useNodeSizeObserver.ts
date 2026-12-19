import { useLayoutEffect, useMemo, useRef, useState } from "react";
import type { CardNode } from "../../shared/types.js";

export interface NodeHalfSize {
  hw: number;
  hh: number;
  macroHw?: number;
  macroHh?: number;
}

const COMPACT_MACRO_MIN_H = 64;

interface PendingMeasure {
  id: string;
  el: HTMLElement;
  nextCompactAttr: "true" | "false";
  size: NodeHalfSize;
}

/** Pure DOM read pass so batched measurements avoid interleaved read-write-read layout thrash. */
function readNodeMetrics(el: HTMLElement): Omit<PendingMeasure, "id"> | null {
  const hw = el.offsetWidth / 2;
  const hh = el.offsetHeight / 2;
  if (hw <= 0 || hh <= 0) return null;
  const isCompact =
    hh * 2 >= COMPACT_MACRO_MIN_H &&
    !el.classList.contains("is-portal") &&
    !el.classList.contains("shape-decision");
  const nextCompactAttr: "true" | "false" = isCompact ? "true" : "false";
  if (!isCompact) return { el, nextCompactAttr, size: { hw, hh } };
  const pill = el.querySelector<HTMLElement>("[data-macro-pill]");
  const pw = pill ? pill.offsetWidth : 0;
  const ph = pill ? pill.offsetHeight : 0;
  if (pw > 0 && ph > 0) {
    return {
      el,
      nextCompactAttr,
      size: { hw, hh, macroHw: Math.min(hw, pw / 2), macroHh: Math.min(hh, ph / 2) },
    };
  }
  return { el, nextCompactAttr, size: { hw, hh } };
}

function halfSizeChanged(a: NodeHalfSize | undefined, b: NodeHalfSize): boolean {
  if (!a) return true;
  if (Math.abs(a.hw - b.hw) > 0.5 || Math.abs(a.hh - b.hh) > 0.5) return true;
  if ((a.macroHw === undefined) !== (b.macroHw === undefined)) return true;
  if (a.macroHw !== undefined && b.macroHw !== undefined && Math.abs(a.macroHw - b.macroHw) > 0.5) return true;
  if (a.macroHh !== undefined && b.macroHh !== undefined && Math.abs(a.macroHh - b.macroHh) > 0.5) return true;
  return false;
}

/**
 * Observes world-space card dimensions (offsetWidth / offsetHeight, invariant under CSS scale)
 * and compact macro title pill bounds via same-order useLayoutEffect hooks:
 * - Preserves cached dimensions for culled/collapsed cards while they stay in `nodes` (only prunes deleted IDs).
 * - Batches DOM reads before dataset writes to avoid layout thrashing on large layers.
 */
export function useNodeSizeObserver(
  stageRef: React.RefObject<HTMLDivElement | null>,
  nodes: CardNode[]
): Map<string, NodeHalfSize> {
  const [worldNodeHalfSizes, setWorldNodeHalfSizes] = useState<Map<string, NodeHalfSize>>(
    () => new Map()
  );

  const liveNodeIdsRef = useRef<Set<string>>(new Set());
  liveNodeIdsRef.current = useMemo(() => new Set(nodes.map((n) => n.id)), [nodes]);
  const observedElsRef = useRef<Map<string, HTMLElement>>(new Map());
  const nodeRoRef = useRef<ResizeObserver | null>(null);
  const syncDomRef = useRef<() => void>(() => {});

  useLayoutEffect(() => {
    const syncDom = () => {
      const stageEl = stageRef.current;
      const ro = nodeRoRef.current;
      if (!stageEl || !ro) return;

      const observed = observedElsRef.current;
      const currentEls = new Map<string, HTMLElement>();
      stageEl.querySelectorAll<HTMLElement>("[data-node-id]").forEach((el) => {
        const id = el.dataset.nodeId;
        if (id) currentEls.set(id, el);
      });

      for (const [id, el] of observed.entries()) {
        if (currentEls.get(id) !== el) {
          ro.unobserve(el);
          observed.delete(id);
        }
      }

      const pending: PendingMeasure[] = [];
      for (const [id, el] of currentEls.entries()) {
        if (observed.get(id) !== el) {
          observed.set(id, el);
          ro.observe(el);
        }
        const m = readNodeMetrics(el);
        if (m) pending.push({ id, ...m });
      }
      // Write phase strictly after all reads
      for (const item of pending) {
        if (item.el.dataset.macroCompact !== item.nextCompactAttr) {
          item.el.dataset.macroCompact = item.nextCompactAttr;
        }
      }

      const liveIds = liveNodeIdsRef.current;
      setWorldNodeHalfSizes((prev) => {
        let changed = false;
        const next = new Map(prev);
        for (const id of prev.keys()) {
          if (!liveIds.has(id)) {
            next.delete(id);
            changed = true;
          }
        }
        for (const item of pending) {
          if (halfSizeChanged(prev.get(item.id), item.size)) {
            next.set(item.id, item.size);
            changed = true;
          }
        }
        return changed ? next : prev;
      });
    };
    syncDomRef.current = syncDom;

    const ro = new ResizeObserver((entries) => {
      const pending: PendingMeasure[] = [];
      for (const entry of entries) {
        const el = entry.target as HTMLElement;
        const id = el.dataset.nodeId;
        if (!id) continue;
        const m = readNodeMetrics(el);
        if (m) pending.push({ id, ...m });
      }
      for (const item of pending) {
        if (item.el.dataset.macroCompact !== item.nextCompactAttr) {
          item.el.dataset.macroCompact = item.nextCompactAttr;
        }
      }
      if (pending.length === 0) return;
      setWorldNodeHalfSizes((prev) => {
        let changed = false;
        const next = new Map(prev);
        for (const item of pending) {
          if (halfSizeChanged(prev.get(item.id), item.size)) {
            next.set(item.id, item.size);
            changed = true;
          }
        }
        return changed ? next : prev;
      });
    });
    nodeRoRef.current = ro;

    // Watch .df-nodes-world childList so cards re-mounted after frame unfold or viewport culling
    // immediately get re-observed and stamped with fresh compact macro pill metrics.
    const worldEl = stageRef.current?.querySelector(".df-nodes-world") ?? stageRef.current;
    let mo: MutationObserver | null = null;
    if (worldEl) {
      mo = new MutationObserver(() => syncDom());
      mo.observe(worldEl, { childList: true });
    }

    const observedMap = observedElsRef.current;
    return () => {
      mo?.disconnect();
      ro.disconnect();
      nodeRoRef.current = null;
      observedMap.clear();
    };
  }, [stageRef]);

  const nodeSigKey = useMemo(
    () => nodes.map((n) => `${n.id}:${n.title}:${n.shape ?? ""}:${n.portal ? 1 : 0}`).join("\0"),
    [nodes]
  );

  useLayoutEffect(() => {
    syncDomRef.current();
  }, [nodeSigKey, stageRef]);

  return worldNodeHalfSizes;
}
