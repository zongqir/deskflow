import React, { useState } from "react";
import { ChevronDown, ChevronRight, Star } from "lucide-react";
import type { SweptItem } from "../../shared/types.js";
import { useI18n } from "../hooks/useLocale.js";

function formatSweptShortDate(iso: string): string {
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return iso.slice(5, 10);
  return `${dt.getMonth() + 1}/${dt.getDate()}`;
}

export interface BoardSweptLogSectionProps {
  items: SweptItem[];
}

export const BoardSweptLogSection: React.FC<BoardSweptLogSectionProps> = ({ items }) => {
  const { t } = useI18n();
  const [expanded, setExpanded] = useState(false);
  if (items.length === 0) return null;

  return (
    <section className="df-ol-done-sec" data-testid="outline-swept-section">
      <button
        type="button"
        className="df-exec-blocked-toggle"
        data-testid="outline-swept-toggle"
        aria-expanded={expanded}
        onClick={() => setExpanded((v) => !v)}
      >
        {expanded ? (
          <ChevronDown size={12.5} strokeWidth={2} />
        ) : (
          <ChevronRight size={12.5} strokeWidth={2} />
        )}
        <span className="df-exec-section-label">{t("exec.sweptArchive")}</span>
        <span className="df-exec-section-count">{items.length}</span>
      </button>
      {expanded && (
        <div className="df-ol-swept-list">
          {items.map((item, idx) => {
            const trailLabel = item.path.length > 0 ? item.path.join(" › ") : "";
            const dateLabel = formatSweptShortDate(item.sweptAt);
            return (
              <div
                key={`${item.sweptAt}-${idx}`}
                className="df-ol-row is-done is-swept"
                data-testid="outline-swept-row"
                title={trailLabel ? `${trailLabel} › ${item.title}` : item.title}
              >
                <span className="df-ol-toggle-spacer" aria-hidden="true" />
                <span className="df-ol-swept-main">
                  {item.weight === 1 && (
                    <span className="df-exec-core-mark" aria-hidden="true">
                      <Star size={10} fill="currentColor" strokeWidth={1.8} />
                    </span>
                  )}
                  <span className="df-ol-title">{item.title}</span>
                </span>
                {trailLabel && (
                  <span className="df-ol-done-trail">{item.path[item.path.length - 1]}</span>
                )}
                <span className="df-ol-swept-date">{dateLabel}</span>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
};
