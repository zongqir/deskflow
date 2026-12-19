import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Board, CanvasLayer, OrbKind } from "../../shared/types.js";
import { applyOrbMutation, nodeHasOrb, toggleOrbOnNodes, updateLayerAtPath } from "../domain/index.js";
import { getOrbLabel } from "../../shared/orbSpecs.js";
import { t } from "../../shared/i18n/index.js";
import { useUiTransientStore } from "../store/useUiTransientStore.js";

export interface UseOrbInteractionParams {
  stageRef: React.MutableRefObject<HTMLDivElement | null>;
  path: string[];
  currentLayer: CanvasLayer;
  selectedIds: Set<string>;
  mutateBoard: (updater: (draft: Board) => Board) => void;
  triggerPop: (id: string, kind?: OrbKind) => void;
  showToast: (text: string) => void;
}

export function useOrbInteraction({
  stageRef,
  path,
  currentLayer,
  selectedIds,
  mutateBoard,
  triggerPop,
  showToast,
}: UseOrbInteractionParams) {
  const [activeOrb, setActiveOrb] = useState<OrbKind | null>(null);

  const toggleOrbOnIds = useCallback(
    (ids: string[], kind: OrbKind) => {
      if (ids.length === 0) return;
      const set = new Set(ids);
      const nonPortalIds = currentLayer.nodes
        .filter((n) => set.has(n.id) && !n.portal)
        .map((n) => n.id);
      if (nonPortalIds.length === 0) {
        showToast(t("toast.portalReadOnly"));
        return;
      }
      const allowedSet = new Set(nonPortalIds);
      mutateBoard((prev) =>
        updateLayerAtPath(prev, path, (layer) => {
          const targets = layer.nodes.filter((n) => allowedSet.has(n.id));
          toggleOrbOnNodes(targets, kind);
        })
      );
      if (nonPortalIds.length === 1) triggerPop(nonPortalIds[0], kind);
    },
    [currentLayer.nodes, mutateBoard, path, showToast, triggerPop]
  );

  const handleClickDockOrb = useCallback(
    (kind: OrbKind) => {
      if (selectedIds.size > 0 && !activeOrb) {
        toggleOrbOnIds(Array.from(selectedIds), kind);
        return;
      }
      setActiveOrb((cur) => (cur === kind ? null : kind));
    },
    [activeOrb, selectedIds, toggleOrbOnIds]
  );

  const attachedOrbs = useMemo(() => {
    const res = new Set<OrbKind>();
    if (selectedIds.size === 0) return res;
    const selectedNodes = currentLayer.nodes.filter((n) => selectedIds.has(n.id));
    if (selectedNodes.length === 0) return res;
    const checkKinds: OrbKind[] = ["core", "recede", "active", "fuzzy", "waiting", "done"];
    for (const k of checkKinds) {
      if (selectedNodes.every((n) => nodeHasOrb(n, k))) res.add(k);
    }
    return res;
  }, [currentLayer.nodes, selectedIds]);

  const applyOrbToIds = useCallback(
    (ids: string[], kind: OrbKind) => {
      if (ids.length === 0) return;
      const set = new Set(ids);
      const nonPortalIds = currentLayer.nodes
        .filter((n) => set.has(n.id) && !n.portal)
        .map((n) => n.id);
      if (nonPortalIds.length === 0) {
        showToast(t("toast.portalReadOnly"));
        return;
      }
      const allowedSet = new Set(nonPortalIds);
      mutateBoard((prev) =>
        updateLayerAtPath(prev, path, (layer) => {
          layer.nodes.forEach((n) => {
            if (allowedSet.has(n.id)) applyOrbMutation(n, kind);
          });
        })
      );
      if (nonPortalIds.length === 1) triggerPop(nonPortalIds[0], kind);
    },
    [currentLayer.nodes, mutateBoard, path, showToast, triggerPop]
  );

  const applyOrbToCurrentSubCanvas = useCallback(
    (kind: OrbKind) => {
      if (path.length === 0) return;
      mutateBoard((prev) =>
        updateLayerAtPath(prev, path, (_layer, parentNode) => {
          if (parentNode) applyOrbMutation(parentNode, kind);
        })
      );
      showToast(t("toast.crumbOrbAttached", { orb: getOrbLabel(kind) }));
    },
    [mutateBoard, path, showToast]
  );

  const hitTestOrb = useCallback(
    (clientX: number, clientY: number) => {
      let foundNode: string | null = null;
      const stageEl = stageRef.current;
      if (stageEl) {
        stageEl.querySelectorAll<HTMLElement>("[data-node-id]").forEach((el) => {
          const r = el.getBoundingClientRect();
          if (
            clientX >= r.left - 8 &&
            clientX <= r.right + 8 &&
            clientY >= r.top - 8 &&
            clientY <= r.bottom + 8
          ) {
            foundNode = el.dataset.nodeId ?? null;
          }
        });
      }
      let foundCrumb = false;
      const crumbEl = document.querySelector<HTMLElement>('[data-crumb-current="1"]');
      if (crumbEl) {
        const r = crumbEl.getBoundingClientRect();
        if (
          clientX >= r.left - 8 &&
          clientX <= r.right + 8 &&
          clientY >= r.top - 8 &&
          clientY <= r.bottom + 8
        ) {
          foundCrumb = true;
        }
      }
      let foundFocal = false;
      const focalEl = document.querySelector<HTMLElement>('[data-focal-header="1"]');
      if (focalEl) {
        const r = focalEl.getBoundingClientRect();
        if (
          clientX >= r.left - 10 &&
          clientX <= r.right + 10 &&
          clientY >= r.top - 10 &&
          clientY <= r.bottom + 10
        ) {
          foundFocal = true;
        }
      }
      return { foundNode, foundCrumb, foundFocal };
    },
    [stageRef]
  );

  const hoverRafRef = useRef<number>(0);
  const pendingHoverPtRef = useRef<{ x: number; y: number } | null>(null);

  const cancelPendingHoverRaf = useCallback(() => {
    if (hoverRafRef.current) {
      window.cancelAnimationFrame(hoverRafRef.current);
      hoverRafRef.current = 0;
    }
    pendingHoverPtRef.current = null;
  }, []);

  useEffect(() => cancelPendingHoverRaf, [cancelPendingHoverRaf]);

  const handleOrbDragHover = useCallback(
    (clientX: number, clientY: number) => {
      pendingHoverPtRef.current = { x: clientX, y: clientY };
      if (hoverRafRef.current) return;
      hoverRafRef.current = window.requestAnimationFrame(() => {
        hoverRafRef.current = 0;
        const pt = pendingHoverPtRef.current;
        pendingHoverPtRef.current = null;
        if (!pt) return;
        const { foundNode, foundCrumb, foundFocal } = hitTestOrb(pt.x, pt.y);
        const ui = useUiTransientStore.getState();
        ui.setOrbTargetId(foundNode);
        ui.setCrumbOrbTarget(foundCrumb);
        ui.setFocalOrbTarget(foundFocal);
      });
    },
    [hitTestOrb]
  );

  const handleOrbDragDrop = useCallback(
    (kind: OrbKind, clientX: number, clientY: number) => {
      cancelPendingHoverRaf();
      const { foundNode, foundCrumb, foundFocal } = hitTestOrb(clientX, clientY);
      useUiTransientStore.getState().resetOrbTargets();
      if (foundNode) {
        const targets = selectedIds.has(foundNode) ? Array.from(selectedIds) : [foundNode];
        applyOrbToIds(targets, kind);
      } else if (foundCrumb || foundFocal) {
        applyOrbToCurrentSubCanvas(kind);
      }
    },
    [applyOrbToCurrentSubCanvas, applyOrbToIds, cancelPendingHoverRaf, hitTestOrb, selectedIds]
  );

  const handleOrbDragCancel = useCallback(() => {
    cancelPendingHoverRaf();
    useUiTransientStore.getState().resetOrbTargets();
  }, [cancelPendingHoverRaf]);

  const handleStampSingleNode = useCallback(
    (id: string) => {
      if (activeOrb) toggleOrbOnIds([id], activeOrb);
    },
    [activeOrb, toggleOrbOnIds]
  );

  const handleClearStamp = useCallback(() => {
    setActiveOrb(null);
  }, []);

  return {
    activeOrb,
    setActiveOrb,
    attachedOrbs,
    toggleOrbOnIds,
    handleClickDockOrb,
    applyOrbToIds,
    applyOrbToCurrentSubCanvas,
    handleOrbDragHover,
    handleOrbDragDrop,
    handleOrbDragCancel,
    handleStampSingleNode,
    handleClearStamp,
  };
}
