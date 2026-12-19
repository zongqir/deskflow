import React, { useMemo } from "react";
import { createPortal } from "react-dom";
import type { CardNode } from "../../shared/types.js";
import { resolveCardDeadlineView } from "../../shared/deadline.js";
import { useFloatingAnchor, type AnchorBox } from "../hooks/useFloatingAnchor.js";
import { useI18n } from "../hooks/useLocale.js";

export interface NodeSubCanvasPeekProps {
  anchor: AnchorBox;
  node: CardNode;
  todayDate: Date;
}

/** Mounted only while hovering a card's sub-canvas chip so idle cards register zero floating listeners. */
export const NodeSubCanvasPeek: React.FC<NodeSubCanvasPeekProps> = ({
  anchor,
  node,
  todayDate,
}) => {
  const { locale, t } = useI18n();
  const { floatingRef, style } = useFloatingAnchor<HTMLDivElement>({
    anchor,
    placement: "bottom-start",
    offsetPx: 10,
    paddingPx: 12,
  });

  const firstLayerPreview = useMemo(() => {
    if (!node.children?.nodes?.length) return [];
    return [...node.children.nodes]
      .sort((a, b) => {
        if (a.done !== b.done) return a.done ? 1 : -1;
        if (a.weight !== b.weight) return b.weight - a.weight;
        return a.y - b.y;
      })
      .slice(0, 6);
  }, [node.children]);

  if (firstLayerPreview.length === 0) return null;

  return createPortal(
    <div ref={floatingRef} className="df-peek-card" style={style}>
      <div className="df-peek-head">
        <span>{t("peek.header")}</span>
        <span>{t("peek.countClick", { count: node.children.nodes.length })}</span>
      </div>
      <div className="df-peek-list">
        {firstLayerPreview.map((child) => {
          const cDue = resolveCardDeadlineView(child.deadline, child.done, todayDate, locale);
          return (
            <div
              key={child.id}
              className={`df-peek-item${child.weight === 1 && !child.done ? " is-core" : ""}${child.flow === "fuzzy" && !child.done ? " is-fuzzy" : ""}${child.done ? " is-done" : ""}`}
            >
              {child.done ? (
                <span style={{ color: "var(--clear-dot)", fontSize: 10 }}>✓</span>
              ) : child.flow === "active" ? (
                <span className="df-glyph df-glyph-active" style={{ marginTop: 0 }} />
              ) : child.flow === "fuzzy" ? (
                <span className="df-glyph df-glyph-fuzzy" style={{ marginTop: 0 }} />
              ) : child.flow === "waiting" ? (
                <span className="df-glyph df-glyph-waiting" style={{ marginTop: 0 }} />
              ) : null}
              <span className="df-peek-title">{child.title || t("common.blankCard")}</span>
              {cDue && (
                <span
                  className={`df-peek-due${cDue.urgency === "overdue" ? " overdue" : cDue.urgency === "urgent" ? " urgent" : ""}`}
                >
                  {cDue.text}
                </span>
              )}
            </div>
          );
        })}
      </div>
      {node.children.nodes.length > firstLayerPreview.length && (
        <div className="df-peek-more">
          {t("peek.moreItems", { count: node.children.nodes.length - firstLayerPreview.length })}
        </div>
      )}
    </div>,
    document.querySelector(".df-app") ?? document.body
  );
};
