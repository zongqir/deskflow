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
  suppressedSides?: ReadonlyArray<"left" | "right"> | null;
  onLinkPortDown: (e: React.PointerEvent, node: CardNode, side: PortSide) => void;
}> = ({ node, isMobile, dropTarget, dropSide, linkSourceSide, suppressedSides = null, onLinkPortDown }) => {
  const { t } = useI18n();
  const suppressed = !dropTarget && suppressedSides && suppressedSides.length > 0
    ? new Set<"left" | "right">(suppressedSides)
    : null;
  let sides: PortSide[];
  if (dropTarget) {
    sides = ["left", "right", "top", "bottom"];
  } else {
    sides = [];
    for (const h of ["left", "right"] as const) {
      if (!suppressed?.has(h) || linkSourceSide === h) sides.push(h);
    }
    // Keep vertical fallback port(s) available whenever a horizontal side is occupied by a fold pill
    if (suppressed && suppressed.size > 0) {
      sides.push("bottom");
      if (suppressed.size >= 2) sides.push("top");
    }
    if ((linkSourceSide === "top" || linkSourceSide === "bottom") && !sides.includes(linkSourceSide)) {
      sides.push(linkSourceSide);
    }
  }

  return (
    <>
      {sides.map((side) => {
        const isVertical = side === "top" || side === "bottom";
        const useMobilePlus = isMobile && (!isVertical || Boolean(suppressed && suppressed.size >= 2));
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
            className={`df-edge-ctrl df-port-link${useMobilePlus ? " df-port-mobile" : ""} df-port-${side}${dropTarget && dropSide === side ? " is-snap-target" : ""}${linkSourceSide === side ? " is-link-source" : ""}`}
            aria-label={label}
            title={!isMobile && !isVertical ? t("node.portTip") : undefined}
            onDoubleClick={(e) => e.stopPropagation()}
            onPointerDown={(e) => onLinkPortDown(e, node, side)}
          >
            {useMobilePlus && <Plus size={12} strokeWidth={2.4} />}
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
  return (
    <>
      {stats.sides.map((badge) => {
        const hasWaiting = !badge.allDone && badge.waiting > 0;
        const cls = [
          "df-fold-pill",
          `df-fold-${badge.side}`,
          badge.allDone ? "is-all-done" : "",
          hasWaiting ? "has-waiting" : "",
        ]
          .filter(Boolean)
          .join(" ");

        return (
          <button
            key={badge.side}
            type="button"
            className={cls}
            data-testid="node-fold-pill"
            data-fold-side={badge.side}
            data-fold-count={String(badge.total)}
            aria-label={t("node.foldedBranchAria", { count: badge.total })}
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
            {badge.allDone ? (
              <Check size={10} strokeWidth={2.7} aria-hidden="true" />
            ) : (
              <>
                {badge.urgent > 0 && <span className="df-radar-dot urgent" aria-hidden="true" />}
                {badge.waiting > 0 && <span className="df-radar-dot waiting" aria-hidden="true" />}
                {badge.core > 0 && <span className="df-radar-dot core" aria-hidden="true" />}
                {badge.active > 0 && <span className="df-radar-dot active" aria-hidden="true" />}
                {badge.fuzzy > 0 && badge.waiting === 0 && badge.active === 0 && (
                  <span className="df-radar-dot fuzzy" aria-hidden="true" />
                )}
              </>
            )}
            <span className="df-fold-count">+{badge.total}</span>
          </button>
        );
      })}
    </>
  );
};
