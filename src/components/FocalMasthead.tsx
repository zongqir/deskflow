import React, { useEffect, useMemo, useState } from "react";
import { Check, Star } from "lucide-react";
import type { CardNode, OrbKind } from "../../shared/types.js";
import { resolveCardDeadlineView } from "../../shared/deadline.js";
import { computeNestedRadar, type LayerBreadcrumb } from "../domain/layerTree.js";
import { useI18n } from "../hooks/useLocale.js";
import { useUiTransientStore } from "../store/useUiTransientStore.js";

interface FocalMastheadProps {
  currentCrumb: LayerBreadcrumb;
  parentCrumbTitle: string;
  backDepth: number;
  activeOrb: OrbKind | null;
  onJumpDepth: (depth: number) => void;
  onApplyOrbToCurrentSubCanvas: (kind: OrbKind) => void;
  onRenameFocalTitle: (nextTitle: string) => void;
  onOpenFocalDeadline: (node: CardNode, rect: DOMRect) => void;
}

export const FocalMasthead: React.FC<FocalMastheadProps> = ({
  currentCrumb,
  parentCrumbTitle,
  backDepth,
  activeOrb,
  onJumpDepth,
  onApplyOrbToCurrentSubCanvas,
  onRenameFocalTitle,
  onOpenFocalDeadline,
}) => {
  const { locale, t } = useI18n();
  const focalOrbTarget = useUiTransientStore((s) => s.focalOrbTarget);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const node = currentCrumb.node;

  useEffect(() => {
    setEditing(false);
  }, [currentCrumb.id]);

  const radar = useMemo(
    () => (node ? computeNestedRadar(currentCrumb.layer) : null),
    [currentCrumb.layer, node]
  );
  const dueInfo = useMemo(
    () => resolveCardDeadlineView(node?.deadline, node?.done, undefined, locale),
    [locale, node?.deadline, node?.done]
  );

  if (!node) return null;

  const commit = () => {
    setEditing(false);
    onRenameFocalTitle(draft);
  };

  return (
    <div className="df-focal-header-wrap">
      <div
        className="df-focal-eyebrow"
        onPointerDown={(e) => e.stopPropagation()}
        onDoubleClick={(e) => e.stopPropagation()}
      >
        <button
          type="button"
          className="df-focal-back"
          onClick={() => onJumpDepth(backDepth)}
        >
          ← {parentCrumbTitle}
        </button>
      </div>

      <div
        data-focal-header="1"
        className={`df-focal-header${node.flow === "fuzzy" && !node.done ? " is-fuzzy" : ""}${focalOrbTarget ? " orb-target" : ""}`}
        onPointerDown={(e) => e.stopPropagation()}
        onClick={() => {
          if (activeOrb) onApplyOrbToCurrentSubCanvas(activeOrb);
        }}
        onDoubleClick={(e) => {
          e.stopPropagation();
          setDraft(node.title || "");
          setEditing(true);
        }}
      >
        {node.done ? (
          <Check size={16} strokeWidth={2.5} style={{ color: "var(--clear-dot)", flexShrink: 0 }} />
        ) : node.flow === "active" ? (
          <span className="df-glyph df-glyph-active" style={{ marginTop: 0, width: 9, height: 9 }} />
        ) : node.flow === "fuzzy" ? (
          <span className="df-glyph df-glyph-fuzzy" style={{ marginTop: 0, width: 10, height: 10 }} />
        ) : node.flow === "waiting" ? (
          <span className="df-glyph df-glyph-waiting" style={{ marginTop: 0, width: 9, height: 9 }} />
        ) : null}
        {node.weight === 1 && !node.done && (
          <Star size={15} fill="currentColor" strokeWidth={1.8} style={{ flexShrink: 0 }} aria-hidden="true" />
        )}

        {editing ? (
          <input
            className="df-focal-edit"
            autoFocus
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onBlur={commit}
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.key === "Enter") commit();
              if (e.key === "Escape") setEditing(false);
            }}
          />
        ) : (
          <h1 className={`df-focal-title${node.done ? " is-done" : ""}`}>
            {node.title || t("masthead.blankTopic")}
          </h1>
        )}
      </div>

      <div
        className="df-focal-meta"
        onPointerDown={(e) => e.stopPropagation()}
        onDoubleClick={(e) => e.stopPropagation()}
      >
        {radar && (
          <span>
            {t("masthead.activeCount", { count: radar.active })}
            {radar.core > 0 ? t("masthead.coreSuffix", { count: radar.core }) : ""}
            {radar.fuzzy > 0 ? t("masthead.fuzzySuffix", { count: radar.fuzzy }) : ""}
          </span>
        )}
        {dueInfo && (
          <button
            type="button"
            className={`df-due ${dueInfo.urgency}`}
            onClick={(e) => onOpenFocalDeadline(node, e.currentTarget.getBoundingClientRect())}
          >
            {dueInfo.urgency === "overdue" ? dueInfo.text : t("time.duePrefix", { text: dueInfo.text })}
          </button>
        )}
      </div>
      <div className="df-focal-rule" />
    </div>
  );
};
