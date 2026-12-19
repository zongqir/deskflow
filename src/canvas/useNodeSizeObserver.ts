import { useLayoutEffect, useMemo, useRef, useState } from "react";
import type { CardNode } from "../../shared/types.js";

export interface NodeHalfSize {
  hw: number;
  hh: number;
  macroHw?: number;
  macroHh?: number;
}

const COMPACT_MACRO_MIN_H = 64;

function measureNodeEl(el: HTMLElement): NodeHalfSize | null {
  const hw = el.offsetWidth / 2;
  const hh = el.offsetHeight / 2;
  if (hw <= 0 || hh <= 0) return null;
  const isCompact =
    hh * 2 >= COMPACT_MACRO_MIN_H &&
    !el.classList.contains("is-portal") &&
    !el.classList.contains("shape-decision");
  const nextAttr = isCompact ? "true" : "false";
  if (el.dataset.macroCompact !== nextAttr) {
    el.dataset.macroCompact = nextAttr;
  }
  if (!isCompact) return { hw, hh };
  const pill = el.querySelector<HTMLElement>("[data-macro-pill]");
  const pw = pill ? pill.offsetWidth : 0;
  const ph = pill ? pill.offsetHeight : 0;
  if (pw > 0 && ph > 0) {
    return { hw, hh, macroHw: Math.min(hw, pw / 2), macroHh: Math.min(hh, ph / 2) };
  }
  return { hw, hh };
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
 * and compact macro title pill bounds via same-order useLayoutEffect hooks so initial SVG edge
 * routing never collapses (Pitfall P1) and macro LOD edges stay flush on compact title pills.
 */
export function useNodeSizeObserver(
  stageRef: React.RefObject<HTMLDivElement | null>,
  nodes: CardNode[]
): Map<string, NodeHalfSize> {
  const [worldNodeHalfSizes, setWorldNodeHalfSizes] = useState<Map<string, NodeHalfSize>>(
    () => new Map()
  );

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

      const removedIds: string[] = [];
      for (const [id, el] of observed.entries()) {
        if (currentEls.get(id) !== el) {
          ro.unobserve(el);
          observed.delete(id);
          if (!currentEls.has(id)) removedIds.push(id);
        }
      }

      const measuredEntries: Array<[string, NodeHalfSize]> = [];
      for (const [id, el] of currentEls.entries()) {
        if (observed.get(id) !== el) {
          observed.set(id, el);
          ro.observe(el);
        }
        const sz = measureNodeEl(el);
        if (sz) measuredEntries.push([id, sz]);
      }

      if (removedIds.length > 0 || measuredEntries.length > 0) {
        setWorldNodeHalfSizes((prev) => {
          let changed = false;
          const next = new Map(prev);
          for (const id of removedIds) {
            if (next.delete(id)) changed = true;
          }
          for (const [id, sz] of measuredEntries) {
            if (halfSizeChanged(prev.get(id), sz)) {
              next.set(id, sz);
              changed = true;
            }
          }
          return changed ? next : prev;
        });
      }
    };
    syncDomRef.current = syncDom;

    const ro = new ResizeObserver((entries) => {
      setWorldNodeHalfSizes((prev) => {
        let changed = false;
        const next = new Map(prev);
        for (const entry of entries) {
          const el = entry.target as HTMLElement;
          const id = el.dataset.nodeId;
          if (!id) continue;
          const sz = measureNodeEl(el);
          if (!sz) continue;
          if (halfSizeChanged(prev.get(id), sz)) {
            next.set(id, sz);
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
