import type { CanvasLayer } from "../../shared/types.js";
import { buildLayerExportScene, type ExportLegendLayout } from "../domain/exportBounds.js";
import type { CardBoxSize } from "../domain/index.js";

const SVG_NS = "http://www.w3.org/2000/svg";

const TRANSIENT_NODE_CLASSES = [
  "selected",
  "multi-selected",
  "is-dragging",
  "orb-target",
  "drop-target",
  "absorb-target",
  "is-spotlight-anchor",
  "popped",
  "editing",
];

function createSvgEl<K extends keyof SVGElementTagNameMap>(
  tag: K,
  attrs: Record<string, string | number>
): SVGElementTagNameMap[K] {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    el.setAttribute(k, String(v));
  }
  return el;
}

function measureLiveNodeBoxes(stageEl: HTMLElement): Map<string, CardBoxSize> {
  const sizes = new Map<string, CardBoxSize>();
  stageEl.querySelectorAll<HTMLElement>("[data-node-id]").forEach((el) => {
    const id = el.dataset.nodeId;
    if (id && el.offsetWidth > 0 && el.offsetHeight > 0) {
      sizes.set(id, { w: el.offsetWidth, h: el.offsetHeight });
    }
  });
  return sizes;
}

function resolveSvgColorProbe(host: HTMLElement, className: string, prop: "stroke" | "fill", fallback: string): string {
  const svg = createSvgEl("svg", { width: 1, height: 1 });
  const path = createSvgEl("path", { class: className, d: "M 0 0 L 1 1" });
  svg.appendChild(path);
  host.appendChild(svg);
  const val = getComputedStyle(path)[prop];
  svg.remove();
  return val && val !== "none" ? val : fallback;
}

function buildEdgeDefs(
  edgeColor: string,
  treeColor: string,
  macroColor: string,
  blockedColor: string
): SVGDefsElement {
  const defs = createSvgEl("defs", {});

  const makeArrowMarker = (id: string, stroke: string, opacity?: number) => {
    const m = createSvgEl("marker", {
      id,
      viewBox: "0 0 10 10",
      refX: "7.5",
      refY: "5",
      markerWidth: "5.5",
      markerHeight: "5.5",
      orient: "auto-start-reverse",
    });
    const p = createSvgEl("path", {
      d: "M 1.5 2 L 8 5 L 1.5 8",
      fill: "none",
      stroke,
      "stroke-width": opacity !== undefined ? "1.5" : "1.6",
      "stroke-linecap": "round",
      "stroke-linejoin": "round",
    });
    if (opacity !== undefined) p.setAttribute("opacity", String(opacity));
    m.appendChild(p);
    return m;
  };

  const makeTreeDotMarker = (id: string, fill: string, r: string, opacity?: number) => {
    const m = createSvgEl("marker", {
      id,
      viewBox: "0 0 8 8",
      refX: "4.5",
      refY: "4",
      markerWidth: "4.2",
      markerHeight: "4.2",
    });
    const c = createSvgEl("circle", { cx: "4", cy: "4", r, fill });
    if (opacity !== undefined) c.setAttribute("opacity", String(opacity));
    m.appendChild(c);
    return m;
  };

  defs.appendChild(makeArrowMarker("df-exp-arr", edgeColor));
  defs.appendChild(makeArrowMarker("df-exp-arr-done", edgeColor, 0.35));
  defs.appendChild(makeArrowMarker("df-exp-arr-macro", macroColor));
  defs.appendChild(makeArrowMarker("df-exp-arr-blocked", blockedColor));
  defs.appendChild(makeTreeDotMarker("df-exp-tree-dot", treeColor, "2.2"));
  defs.appendChild(makeTreeDotMarker("df-exp-tree-dot-done", edgeColor, "2.1", 0.35));
  return defs;
}

function cloneCleanFrame(
  stageEl: HTMLElement,
  frameId: string,
  title: string,
  tint: string,
  x: number,
  y: number,
  w: number,
  h: number,
  dimmed: boolean
): HTMLElement {
  const live = stageEl.querySelector<HTMLElement>(`[data-frame-id="${CSS.escape(frameId)}"]`);
  const el = live ? (live.cloneNode(true) as HTMLElement) : document.createElement("div");

  if (live) {
    el.classList.remove("is-dragging", "is-resizing", "is-drop-hover");
    el.querySelectorAll(".df-frame-actions, .df-frame-edge, .df-frame-resize, .df-frame-edit, .df-frame-grip").forEach((c) =>
      c.remove()
    );
    const liveCs = getComputedStyle(live);
    el.style.backgroundColor = liveCs.backgroundColor;
    el.style.borderColor = liveCs.borderColor;
  } else {
    el.className = `df-frame tint-${tint}`;
    const bar = document.createElement("div");
    bar.className = "df-frame-bar";
    const span = document.createElement("span");
    span.className = "df-frame-title";
    span.textContent = title;
    bar.appendChild(span);
    el.appendChild(bar);
  }

  el.style.left = `${x}px`;
  el.style.top = `${y}px`;
  el.style.width = `${w}px`;
  el.style.height = `${h}px`;
  el.style.opacity = dimmed ? "0.25" : "1";
  el.style.transition = "none";
  return el;
}

function cloneCleanNode(
  stageEl: HTMLElement,
  nodeId: string,
  x: number,
  y: number,
  dimmed: boolean
): HTMLElement | null {
  const live = stageEl.querySelector<HTMLElement>(`[data-node-id="${CSS.escape(nodeId)}"]`);
  if (!live) return null;

  const clone = live.cloneNode(true) as HTMLElement;
  clone.classList.remove(...TRANSIENT_NODE_CLASSES);
  clone.classList.toggle("dimmed", dimmed);
  clone.removeAttribute("data-selected");
  clone.querySelectorAll(".df-edge-ctrl, .df-peek-card").forEach((c) => c.remove());

  // Preserve runtime checkbox states across DOM cloning
  const liveCheckboxes = live.querySelectorAll<HTMLInputElement>('input[type="checkbox"]');
  const cloneCheckboxes = clone.querySelectorAll<HTMLInputElement>('input[type="checkbox"]');
  liveCheckboxes.forEach((cb, i) => {
    const target = cloneCheckboxes[i];
    if (!target) return;
    target.checked = cb.checked;
    if (cb.checked) target.setAttribute("checked", "");
    else target.removeAttribute("checked");
  });

  // Inline resolved SVG polygon colors for decision cards so CSS vars never drop inside foreignObject
  const livePoly = live.querySelector<SVGPolygonElement>(".df-decision-svg polygon");
  const clonePoly = clone.querySelector<SVGPolygonElement>(".df-decision-svg polygon");
  if (livePoly && clonePoly) {
    const polyCs = getComputedStyle(livePoly);
    if (polyCs.fill) clonePoly.setAttribute("fill", polyCs.fill);
    if (polyCs.stroke) clonePoly.setAttribute("stroke", polyCs.stroke);
  }

  clone.style.left = `${x}px`;
  clone.style.top = `${y}px`;
  clone.style.transition = "none";
  return clone;
}

export interface RenderCanvasImageParams {
  stageEl: HTMLElement;
  layer: CanvasLayer;
  focusOnly: boolean;
  spotlightChain: { nodeIds: Set<string>; edgeIds: Set<string> } | null;
}

function buildExportLegendBar(legend: ExportLegendLayout): HTMLElement {
  const bar = document.createElement("div");
  bar.style.cssText = [
    "position:absolute",
    `top:${legend.y}px`,
    "left:16px",
    "right:16px",
    "z-index:12",
    "display:flex",
    "flex-wrap:wrap",
    "align-items:center",
    "justify-content:flex-end",
    "gap:6px 14px",
    "padding-top:8px",
    "border-top:1px solid color-mix(in srgb, var(--ink) 8%, transparent)",
    "font-size:11px",
    "line-height:14px",
    "color:var(--ink-muted)",
    "pointer-events:none",
  ].join(";");

  for (const item of legend.items) {
    const chip = document.createElement("span");
    chip.style.cssText = "display:inline-flex;align-items:center;gap:5px;white-space:nowrap;";

    const glyph = document.createElement("span");
    if (item.kind === "recede") {
      glyph.style.cssText =
        "width:7px;height:7px;border-radius:50%;border:1.25px dashed var(--ink-muted);opacity:0.65;display:inline-block;";
    } else if (item.kind === "done") {
      glyph.className = "df-glyph df-glyph-done";
      glyph.style.cssText = "margin:0;width:13px;height:13px;animation:none;";
      const svg = createSvgEl("svg", {
        width: 9.5,
        height: 9.5,
        viewBox: "0 0 24 24",
        fill: "none",
        stroke: "currentColor",
        "stroke-width": 3,
        "stroke-linecap": "round",
        "stroke-linejoin": "round",
      });
      svg.appendChild(createSvgEl("path", { d: "M20 6 9 17l-5-5" }));
      glyph.appendChild(svg);
    } else {
      glyph.className = `df-glyph df-glyph-${item.kind}`;
      glyph.style.cssText =
        item.kind === "core"
          ? "margin:0 1px;background:var(--ink);box-shadow:0 0 0 2px color-mix(in srgb, var(--ink) 14%, transparent);"
          : "margin:0;animation:none;";
    }

    const txt = document.createElement("span");
    txt.textContent = item.label;
    chip.appendChild(glyph);
    chip.appendChild(txt);
    bar.appendChild(chip);
  }

  return bar;
}

/**
 * Assemble an offscreen scale=1, dot-free, chrome-free stage matching the full
 * current layer bounding box and rasterize it to a crisp PNG Blob via lazy-loaded modern-screenshot.
 */
export async function renderCanvasLayerPngBlob({
  stageEl,
  layer,
  focusOnly,
  spotlightChain,
}: RenderCanvasImageParams): Promise<Blob> {
  const measuredSizes = measureLiveNodeBoxes(stageEl);
  const scene = buildLayerExportScene({
    layer,
    measuredSizes,
    focusOnly,
    spotlightChain,
    targetDpr: typeof window !== "undefined" ? window.devicePixelRatio || 2 : 2,
  });
  if (!scene) {
    throw new Error("EMPTY_LAYER");
  }

  const appEl = (stageEl.closest(".df-app") as HTMLElement | null) ?? document.body;
  const appCs = getComputedStyle(appEl);
  const bgColor = appCs.getPropertyValue("--canvas-bg").trim() || "#f4f5f7";
  const edgeFallback = appCs.getPropertyValue("--edge-color").trim() || "#c4c8d1";

  const host = document.createElement("div");
  host.setAttribute("aria-hidden", "true");
  host.style.cssText =
    "position:fixed;left:-100000px;top:0;width:0;height:0;overflow:visible;pointer-events:none;z-index:-1;";
  appEl.appendChild(host);

  try {
    const resolvedEdgeColor = resolveSvgColorProbe(host, "df-edge-vis", "stroke", edgeFallback);
    const resolvedTreeColor = resolveSvgColorProbe(host, "df-edge-vis tree", "stroke", resolvedEdgeColor);
    const resolvedMacroColor = resolveSvgColorProbe(host, "df-edge-macro", "stroke", resolvedEdgeColor);
    const resolvedBlockedColor = resolveSvgColorProbe(
      host,
      "df-edge-macro has-blocked",
      "stroke",
      appCs.getPropertyValue("--waiting-dot").trim() || "#d97706"
    );

    const root = document.createElement("div");
    root.style.cssText = [
      "position:relative",
      `width:${scene.bounds.width}px`,
      `height:${scene.bounds.height}px`,
      "overflow:hidden",
      `background:${bgColor}`,
      `font-family:${appCs.fontFamily}`,
    ].join(";");
    host.appendChild(root);

    // 1. Stage frames layer
    if (scene.frames.length > 0) {
      const framesWrap = document.createElement("div");
      framesWrap.style.cssText = "position:absolute;inset:0;z-index:2;pointer-events:none;";
      for (const item of scene.frames) {
        framesWrap.appendChild(
          cloneCleanFrame(
            stageEl,
            item.frame.id,
            item.frame.title,
            item.frame.tint ?? "none",
            item.x,
            item.y,
            item.w,
            item.h,
            item.dimmed
          )
        );
      }
      root.appendChild(framesWrap);
    }

    // 2. World-space SVG edges layer + edge labels
    if (scene.edges.length > 0) {
      const svg = createSvgEl("svg", {
        width: scene.bounds.width,
        height: scene.bounds.height,
        viewBox: `0 0 ${scene.bounds.width} ${scene.bounds.height}`,
      });
      svg.style.cssText =
        "position:absolute;inset:0;width:100%;height:100%;z-index:6;pointer-events:none;overflow:visible;";
      svg.appendChild(buildEdgeDefs(resolvedEdgeColor, resolvedTreeColor, resolvedMacroColor, resolvedBlockedColor));

      const labelsWrap = document.createElement("div");
      labelsWrap.style.cssText = "position:absolute;inset:0;z-index:8;pointer-events:none;";
      let hasLabels = false;

      for (const item of scene.edges) {
        const strokeColor = item.isMacro
          ? item.done
            ? resolvedEdgeColor
            : item.hasBlocked
              ? resolvedBlockedColor
              : resolvedMacroColor
          : item.isTree
            ? resolvedTreeColor
            : resolvedEdgeColor;
        const markerEnd = item.isMacro
          ? item.done
            ? "url(#df-exp-arr-done)"
            : item.hasBlocked
              ? "url(#df-exp-arr-blocked)"
              : "url(#df-exp-arr-macro)"
          : item.isTree
            ? item.done
              ? "url(#df-exp-tree-dot-done)"
              : "url(#df-exp-tree-dot)"
            : item.done
              ? "url(#df-exp-arr-done)"
              : "url(#df-exp-arr)";
        const strokeWidth = item.isMacro
          ? item.done
            ? "1.6"
            : String(Number(Math.min(3.4, 1.85 + Math.log2(Math.max(1, item.macroCount ?? 1)) * 0.7).toFixed(2)))
          : item.isTree
            ? "1.7"
            : "1.55";

        const pathEl = createSvgEl("path", {
          d: item.path,
          fill: "none",
          stroke: strokeColor,
          "stroke-linecap": "round",
          "stroke-width": strokeWidth,
          "marker-end": markerEnd,
        });
        if (item.done) {
          pathEl.setAttribute("stroke-dasharray", "4 4");
          pathEl.setAttribute("opacity", item.dimmed ? "0.14" : "0.32");
        } else {
          if (item.edge.dashed) pathEl.setAttribute("stroke-dasharray", "6 4");
          if (item.dimmed) pathEl.setAttribute("opacity", "0.14");
          else if (item.isMacro) pathEl.setAttribute("opacity", item.hasBlocked ? "0.88" : "0.82");
        }
        svg.appendChild(pathEl);

        if (item.edge.label) {
          hasLabels = true;
          const wrap = document.createElement("div");
          wrap.className = item.isMacro
            ? `df-edge-label-wrap df-macro-edge-badge-wrap${item.hasBlocked && !item.done ? " has-blocked" : ""}`
            : "df-edge-label-wrap";
          wrap.style.left = `${item.mid.x}px`;
          wrap.style.top = `${item.mid.y}px`;
          wrap.style.opacity = item.dimmed ? "0.18" : "1";
          const lbl = document.createElement("span");
          lbl.className = item.isMacro ? "df-macro-edge-badge" : "df-edge-label";
          lbl.textContent = item.edge.label;
          wrap.appendChild(lbl);
          labelsWrap.appendChild(wrap);
        }
      }

      root.appendChild(svg);
      if (hasLabels) root.appendChild(labelsWrap);
    }

    // 3. Cards layer
    const nodesWrap = document.createElement("div");
    nodesWrap.style.cssText = "position:absolute;inset:0;z-index:10;pointer-events:none;";
    for (const item of scene.nodes) {
      const cloned = cloneCleanNode(stageEl, item.node.id, item.x, item.y, item.dimmed);
      if (cloned) nodesWrap.appendChild(cloned);
    }
    root.appendChild(nodesWrap);

    if (scene.legend) {
      root.appendChild(buildExportLegendBar(scene.legend));
    }

    const { domToBlob } = await import("modern-screenshot");
    const blob = await domToBlob(root, {
      width: scene.bounds.width,
      height: scene.bounds.height,
      scale: scene.pixelRatio,
      backgroundColor: bgColor,
      type: "image/png",
      font: false,
      maximumCanvasSize: 4096,
    });
    if (!blob || blob.size === 0) {
      throw new Error("EMPTY_PNG_BLOB");
    }
    return blob;
  } finally {
    host.remove();
  }
}
