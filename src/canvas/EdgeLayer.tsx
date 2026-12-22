import React from "react";
import { Trash2 } from "lucide-react";
import type { EdgeItem, ViewportState } from "../../shared/types.js";
import type { Point } from "../domain/index.js";
import type { LiveSpawnGhost, RenderedEdgeItem, RenderedMacroEdgeItem } from "./canvasTypes.js";
import { useI18n } from "../hooks/useLocale.js";

interface EdgeLayerProps {
  renderedEdges: RenderedEdgeItem[];
  renderedMacroEdges?: RenderedMacroEdgeItem[];
  liveCurvePath: string | null;
  liveGhost: LiveSpawnGhost | null;
  viewport: ViewportState;
  stageSize: { w: number; h: number };
  edgeSvgRef?: React.RefObject<SVGSVGElement | null>;
  edgeOverlayRef?: React.RefObject<HTMLDivElement | null>;
  snapGuidesRef?: React.RefObject<SVGGElement | null>;
  selectedEdgeId: string | null;
  draggingEdgeId: string | null;
  editingEdgeId: string | null;
  edgeDraft: string;
  onSelectEdge: (edgeId: string | null) => void;
  onClearCardSelection: () => void;
  onOpenEdgeLabelEdit: (edge: EdgeItem) => void;
  onEdgeDraftChange: (val: string) => void;
  onCommitEdgeLabel: (edgeId: string) => void;
  onCancelEdgeLabel: () => void;
  onEdgeHandleDown: (e: React.PointerEvent, edge: EdgeItem, baseMid: Point) => void;
  onToggleEdgeRouting: (edgeId: string) => void;
  onToggleEdgeDashed: (edgeId: string) => void;
  onResetEdgeBend: (edgeId: string) => void;
  onDeleteEdge: (edgeId: string) => void;
}

export const EdgeLayer: React.FC<EdgeLayerProps> = ({
  renderedEdges,
  renderedMacroEdges = [],
  liveCurvePath,
  liveGhost,
  edgeSvgRef,
  edgeOverlayRef,
  snapGuidesRef,
  selectedEdgeId,
  draggingEdgeId,
  editingEdgeId,
  edgeDraft,
  onSelectEdge,
  onClearCardSelection,
  onOpenEdgeLabelEdit,
  onEdgeDraftChange,
  onCommitEdgeLabel,
  onCancelEdgeLabel,
  onEdgeHandleDown,
  onToggleEdgeRouting,
  onToggleEdgeDashed,
  onResetEdgeBend,
  onDeleteEdge,
}) => {
  const { t } = useI18n();
  const hasActiveEdgeOverlay = Boolean(selectedEdgeId || editingEdgeId);

  return (
    <>
      <svg ref={edgeSvgRef} className="df-edges-svg">
        <defs>
          <marker
            id="df-arr"
            viewBox="0 0 10 10"
            refX="7.5"
            refY="5"
            markerWidth="5.5"
            markerHeight="5.5"
            orient="auto-start-reverse"
          >
            <path
              className="arr-head"
              d="M 1.5 2 L 8 5 L 1.5 8"
              fill="none"
              strokeWidth="1.6"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </marker>
          <marker
            id="df-arr-done"
            viewBox="0 0 10 10"
            refX="7.5"
            refY="5"
            markerWidth="5.5"
            markerHeight="5.5"
            orient="auto-start-reverse"
          >
            <path
              className="arr-done"
              d="M 1.5 2 L 8 5 L 1.5 8"
              fill="none"
              strokeWidth="1.5"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </marker>
          <marker
            id="df-arr-live"
            viewBox="0 0 10 10"
            refX="7.5"
            refY="5"
            markerWidth="6"
            markerHeight="6"
            orient="auto-start-reverse"
          >
            <path
              className="arr-live"
              d="M 1.5 2 L 8 5 L 1.5 8"
              fill="none"
              strokeWidth="1.8"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </marker>
          <marker
            id="df-arr-blocked"
            viewBox="0 0 10 10"
            refX="7.5"
            refY="5"
            markerWidth="5.5"
            markerHeight="5.5"
            orient="auto-start-reverse"
          >
            <path
              className="arr-blocked"
              d="M 1.5 2 L 8 5 L 1.5 8"
              fill="none"
              strokeWidth="1.6"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </marker>
          <marker id="df-tree-dot" viewBox="0 0 8 8" refX="4.5" refY="4" markerWidth="4.2" markerHeight="4.2">
            <circle cx="4" cy="4" r="2.2" className="tree-dot" />
          </marker>
          <marker id="df-tree-dot-done" viewBox="0 0 8 8" refX="4.5" refY="4" markerWidth="4.2" markerHeight="4.2">
            <circle cx="4" cy="4" r="2.1" className="tree-dot-done" />
          </marker>
          <marker id="df-tree-dot-live" viewBox="0 0 8 8" refX="4.5" refY="4" markerWidth="4.8" markerHeight="4.8">
            <circle cx="4" cy="4" r="2.4" className="tree-dot-live" />
          </marker>
        </defs>

        {renderedEdges.map(({ edge, geom, done, dimmed }) => {
          const isSel = selectedEdgeId === edge.id;
          const markerEnd = isSel
            ? "url(#df-arr-live)"
            : done
              ? "url(#df-arr-done)"
              : "url(#df-arr)";
          return (
            <g key={edge.id} data-edge-id={edge.id}>
              <path
                d={geom.path}
                data-edge-kind="free"
                className={`df-edge-vis${done ? " done" : ""}${edge.dashed ? " dashed" : ""}`}
                fill="none"
                strokeLinecap="round"
                strokeWidth={isSel ? 2.2 : 1.55}
                style={{
                  stroke: isSel ? "var(--accent)" : undefined,
                  opacity: dimmed ? 0.14 : undefined,
                }}
                markerEnd={markerEnd}
              />
              <path
                d={geom.path}
                className="df-edge-hit"
                fill="none"
                stroke="transparent"
                strokeWidth="16"
                onPointerDown={(e) => {
                  if (e.button === 0) e.stopPropagation();
                }}
                onClick={(e) => {
                  e.stopPropagation();
                  onClearCardSelection();
                  onSelectEdge(selectedEdgeId === edge.id ? null : edge.id);
                }}
                onDoubleClick={(e) => {
                  e.stopPropagation();
                  onOpenEdgeLabelEdit(edge);
                }}
              />
            </g>
          );
        })}

        {renderedMacroEdges.length > 0 && (
          <g className="df-edges-macro" data-testid="macro-edges-layer">
            {renderedMacroEdges.map((me) => (
              <path
                key={me.id}
                d={me.geom.path}
                data-macro-edge-id={me.id}
                className={`df-edge-vis df-edge-macro${me.done ? " done" : ""}${me.hasBlocked ? " has-blocked" : ""}${me.dashed ? " dashed" : ""}`}
                fill="none"
                strokeLinecap="round"
                strokeWidth={me.count > 1 ? 1.55 : 1.4}
                style={me.dimmed ? { opacity: 0.14 } : undefined}
                markerEnd={me.done ? "url(#df-arr-done)" : me.hasBlocked ? "url(#df-arr-blocked)" : "url(#df-arr)"}
              />
            ))}
          </g>
        )}

        {liveCurvePath && (
          <path
            className="df-edge-live"
            d={liveCurvePath}
            fill="none"
            stroke="var(--accent)"
            strokeWidth="1.8"
            strokeDasharray="4 3"
            markerEnd="url(#df-arr-live)"
          />
        )}

        {liveGhost && (
          <g className="df-live-spawn-ghost" data-testid="live-spawn-ghost">
            <rect
              x={liveGhost.x - liveGhost.hw}
              y={liveGhost.y - liveGhost.hh}
              width={liveGhost.hw * 2}
              height={liveGhost.hh * 2}
              rx={10}
            />
            <line x1={liveGhost.x - 5} y1={liveGhost.y} x2={liveGhost.x + 5} y2={liveGhost.y} />
            <line x1={liveGhost.x} y1={liveGhost.y - 5} x2={liveGhost.x} y2={liveGhost.y + 5} />
          </g>
        )}

        <g ref={snapGuidesRef} className="df-snap-guides" data-testid="snap-guides-layer" />

      </svg>

      <div
        ref={edgeOverlayRef}
        className={`df-edge-overlays${hasActiveEdgeOverlay ? " has-active-edge" : ""}`}
      >
      {renderedMacroEdges.map((me) => {
        if (!me.label) return null;
        return (
          <div
            key={`mlbl-${me.id}`}
            className={`df-edge-label-wrap df-macro-edge-badge-wrap${me.hasBlocked ? " has-blocked" : ""}`}
            data-testid="macro-edge-badge"
            data-macro-badge-id={me.id}
            style={{
              left: `${me.geom.mid.x}px`,
              top: `${me.geom.mid.y}px`,
              ...(me.dimmed ? { opacity: 0.18 } : {}),
            }}
          >
            <span className="df-macro-edge-badge">{me.label}</span>
          </div>
        );
      })}
      {renderedEdges.map(({ edge, geom, dimmed }) => {
        const isEditing = editingEdgeId === edge.id;
        const isSel = selectedEdgeId === edge.id;
        const isDraggingThis = draggingEdgeId === edge.id;
        if (!edge.label && !isEditing && !isSel) return null;

        return (
          <React.Fragment key={`lbl-${edge.id}`}>
            {isSel && !isEditing && (
              <div
                className={`df-edge-handle${isDraggingThis ? " is-dragging" : ""}`}
                data-edge-handle-id={edge.id}
                style={{ left: `${geom.mid.x}px`, top: `${geom.mid.y}px` }}
                aria-label={t("edge.adjustBendAria")}
                onPointerDown={(e) => onEdgeHandleDown(e, edge, geom.baseMid)}
                onDoubleClick={(e) => {
                  e.stopPropagation();
                  if (edge.bend) onResetEdgeBend(edge.id);
                }}
              />
            )}
            {!isDraggingThis && (
              <div
                className={`df-edge-label-wrap${isSel || isEditing ? " active" : ""}${isSel && !isEditing ? " has-handle" : ""}`}
                data-edge-label-id={edge.id}
                style={{
                  left: `${geom.mid.x}px`,
                  top: `${geom.mid.y}px`,
                  opacity: dimmed ? 0.18 : 1,
                }}
                onPointerDown={(e) => {
                  if (e.button === 0) e.stopPropagation();
                }}
                onDoubleClick={(e) => e.stopPropagation()}
              >
                {isEditing ? (
                  <input
                    className="df-edge-label-input"
                    autoFocus
                    maxLength={12}
                    placeholder={t("edge.labelPlaceholder")}
                    value={edgeDraft}
                    onChange={(e) => onEdgeDraftChange(e.target.value)}
                    onBlur={() => onCommitEdgeLabel(edge.id)}
                    onKeyDown={(e) => {
                      e.stopPropagation();
                      if (e.key === "Enter") onCommitEdgeLabel(edge.id);
                      if (e.key === "Escape") onCancelEdgeLabel();
                    }}
                  />
                ) : (
                  <div style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
                    <span
                      className="df-edge-label"
                      title={t("edge.editLabelTip")}
                      onDoubleClick={() => onOpenEdgeLabelEdit(edge)}
                      onClick={() => onOpenEdgeLabelEdit(edge)}
                    >
                      {edge.label || t("edge.addLabel")}
                    </span>
                    {isSel && (
                      <>
                        <button
                          type="button"
                          className="df-mini-pill"
                          title={edge.routing === "ortho" ? t("edge.switchCurvedTip") : t("edge.switchOrthoTip")}
                          onClick={() => onToggleEdgeRouting(edge.id)}
                        >
                          {edge.routing === "ortho" ? t("edge.curved") : t("edge.ortho")}
                        </button>
                        <button
                          type="button"
                          className="df-mini-pill"
                          title={edge.dashed ? t("edge.switchSolidTip") : t("edge.switchDashedTip")}
                          onClick={() => onToggleEdgeDashed(edge.id)}
                        >
                          {edge.dashed ? t("edge.solid") : t("edge.dashed")}
                        </button>
                        {edge.bend && (
                          <button
                            type="button"
                            className="df-mini-pill"
                            title={t("edge.resetTip")}
                            onClick={() => onResetEdgeBend(edge.id)}
                          >
                            {t("edge.reset")}
                          </button>
                        )}
                        <button
                          type="button"
                          className="df-mini-pill del"
                          title={t("edge.deleteTip")}
                          onClick={() => {
                            onDeleteEdge(edge.id);
                            onSelectEdge(null);
                          }}
                        >
                          <Trash2 size={10} strokeWidth={1.9} />
                        </button>
                      </>
                    )}
                  </div>
                )}
              </div>
            )}
          </React.Fragment>
        );
      })}
      </div>
    </>
  );
};
