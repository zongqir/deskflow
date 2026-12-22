import React from "react";
import { Check, Plus } from "lucide-react";
import type { CardNode, PortSide } from "../../shared/types.js";
import type { FoldedBranchStats } from "../domain/nodeFold.js";
import { useI18n } from "../hooks/useLocale.js";

export const DecisionShapeBackdrop: React.FC<{
  node: CardNode;
  boxSize: { w: number; h: number };
  highlighted: boolean;
}> = ({ node, boxSize, highlighted }) => {
  const fill = node.done
    ? "var(--done-bg)"
    : node.weight === -1
      ? "var(--recede-bg)"
      : node.weight === 1
        ? "var(--core-bg)"
        : node.flow === "waiting"
          ? "var(--waiting-card-bg)"
          : "var(--card-bg)";

  const stroke = highlighted
    ? "var(--accent)"
    : node.done
      ? "var(--done-bd)"
      : node.weight === -1
        ? "var(--recede-bd)"
        : node.flow === "fuzzy"
          ? node.weight === 1
            ? "var(--core-fuzzy-bd)"
            : "var(--fuzzy-bd)"
          : node.flow === "active"
            ? node.weight === 1
              ? "var(--core-active-bd)"
              : "var(--active-card-bd)"
            : node.flow === "waiting"
              ? node.weight === 1
                ? "var(--core-waiting-ring)"
                : "var(--waiting-card-bd)"
              : node.weight === 1
                ? "var(--core-bd)"
                : "var(--card-bd)";

  const hexCut = Math.min(18, Math.max(11, Math.round(boxSize.h * 0.34)));
  const hexPoints = `${hexCut},1.5 ${boxSize.w - hexCut},1.5 ${boxSize.w - 1.5},${boxSize.h / 2} ${boxSize.w - hexCut},${boxSize.h - 1.5} ${hexCut},${boxSize.h - 1.5} 1.5,${boxSize.h / 2}`;

  return (
    <svg className="df-decision-svg" viewBox={`0 0 ${boxSize.w} ${boxSize.h}`} preserveAspectRatio="none">
      <polygon
        points={hexPoints}
        fill={fill}
        stroke={stroke}
        strokeWidth={highlighted ? 2 : 1.5}
        strokeDasharray={node.flow === "fuzzy" && !node.done ? "5 4" : undefined}
        strokeLinejoin="round"
      />
    </svg>
  );
};

export const NodeLinkPorts: React.FC<{
  node: CardNode;
  isMobile: boolean;
  dropTarget: boolean;
  dropSide?: PortSide | null;
  linkSourceSide?: PortSide | null;
  suppressedSide?: "left" | "right" | null;
  onLinkPortDown: (e: React.PointerEvent, node: CardNode, side: PortSide) => void;
}> = ({ node, isMobile, dropTarget, dropSide, linkSourceSide, suppressedSide = null, onLinkPortDown }) => {
  const { t } = useI18n();
  const baseSides: readonly PortSide[] = dropTarget
    ? ["left", "right", "top", "bottom"]
    : linkSourceSide === "top" || linkSourceSide === "bottom"
      ? ["left", "right", linkSourceSide]
      : ["left", "right"];
  const sides = !dropTarget && suppressedSide
    ? baseSides.filter((s) => s !== suppressedSide || linkSourceSide === s)
    : baseSides;

  return (
    <>
      {sides.map((side) => {
        const isVertical = side === "top" || side === "bottom";
        const label =
          side === "left"
            ? isMobile
              ? t("node.portLeftBranch")
              : t("node.portLeftConnect")
            : side === "right"
              ? isMobile
                ? t("node.portRightBranch")
                : t("node.portRightConnect")
              : side === "top"
                ? t("node.portTop")
                : t("node.portBottom");
        return (
          <div
            key={side}
            data-testid={`node-port-${side}`}
            className={`df-edge-ctrl df-port-link${isMobile && !isVertical ? " df-port-mobile" : ""} df-port-${side}${dropTarget && dropSide === side ? " is-snap-target" : ""}${linkSourceSide === side ? " is-link-source" : ""}`}
            aria-label={label}
            title={!isMobile && !isVertical ? t("node.portTip") : undefined}
            onDoubleClick={(e) => e.stopPropagation()}
            onPointerDown={(e) => onLinkPortDown(e, node, side)}
          >
            {isMobile && !isVertical && <Plus size={12} strokeWidth={2.4} />}
          </div>
        );
      })}
    </>
  );
};

export const NodeFoldBadge: React.FC<{
  nodeId: string;
  stats: FoldedBranchStats;
  onUnfold: (nodeId: string) => void;
}> = ({ nodeId, stats, onUnfold }) => {
  const { t } = useI18n();
  const hasWaiting = !stats.allDone && stats.waiting > 0;
  const cls = [
    "df-fold-pill",
    `df-fold-${stats.badgeSide}`,
    stats.allDone ? "is-all-done" : "",
    hasWaiting ? "has-waiting" : "",
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <button
      type="button"
      className={cls}
      data-testid="node-fold-pill"
      data-fold-side={stats.badgeSide}
      data-fold-count={String(stats.total)}
      aria-label={t("node.foldedBranchAria", { count: stats.total })}
      title={t("node.foldedBranchTip", { count: stats.total })}
      onPointerDown={(e) => {
        if (e.button === 0) e.stopPropagation();
      }}
      onDoubleClick={(e) => e.stopPropagation()}
      onClick={(e) => {
        e.stopPropagation();
        onUnfold(nodeId);
      }}
    >
      {stats.allDone ? (
        <Check size={10} strokeWidth={2.7} aria-hidden="true" />
      ) : (
        <>
          {stats.urgent > 0 && <span className="df-radar-dot urgent" aria-hidden="true" />}
          {stats.waiting > 0 && <span className="df-radar-dot waiting" aria-hidden="true" />}
          {stats.core > 0 && <span className="df-radar-dot core" aria-hidden="true" />}
          {stats.active > 0 && <span className="df-radar-dot active" aria-hidden="true" />}
          {stats.fuzzy > 0 && stats.waiting === 0 && stats.active === 0 && (
            <span className="df-radar-dot fuzzy" aria-hidden="true" />
          )}
        </>
      )}
      <span className="df-fold-count">+{stats.total}</span>
    </button>
  );
};
