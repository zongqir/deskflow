import React from "react";
import { ChevronDown, ChevronRight, Sparkles } from "lucide-react";
import { filterCollapsedRows, type MobileLens, type OutlineGroup, type OutlineRow, type DoneOutlineEntry } from "../domain/mobileOutline.js";
import { useI18n } from "../hooks/useLocale.js";

export interface MobileOutlineGroupListProps {
  groups: OutlineGroup[];
  doneNodes: DoneOutlineEntry[];
  activeLens: MobileLens;
  collapsedIds: ReadonlySet<string>;
  showDone: boolean;
  canInlineAi: boolean;
  aiCaptureMode: boolean;
  aiBusy: boolean;
  aiIsExpand: boolean;
  onToggleDone: () => void;
  onTriggerEmptyAi: () => void;
  renderRow: (row: OutlineRow, opts?: { isTreeRoot?: boolean; showTrail?: boolean }) => React.ReactNode;
}

export const MobileOutlineGroupList: React.FC<MobileOutlineGroupListProps> = ({
  groups,
  doneNodes,
  activeLens,
  collapsedIds,
  showDone,
  canInlineAi,
  aiCaptureMode,
  aiBusy,
  aiIsExpand,
  onToggleDone,
  onTriggerEmptyAi,
  renderRow,
}) => {
  const { t } = useI18n();

  if (groups.length === 0 && doneNodes.length === 0) {
    return (
      <div className="df-m-empty" data-testid="mobile-empty-state">
        <div>{activeLens === "focus" ? t("mobile.emptyFocus") : t("mobile.emptyDesk")}</div>
        {activeLens !== "focus" && canInlineAi && !aiCaptureMode && !aiBusy && (
          <button
            type="button"
            className="df-m-empty-ai-btn"
            data-testid="mobile-empty-ai-trigger"
            onClick={(e) => {
              e.stopPropagation();
              onTriggerEmptyAi();
            }}
          >
            <Sparkles size={13} strokeWidth={1.9} />
            <span>{aiIsExpand ? t("mobile.aiExpandSub") : t("mobile.aiDraftBoard")}</span>
          </button>
        )}
      </div>
    );
  }

  return (
    <div className="df-ml-groups">
      {groups.map((group) => {
        const visibleRows = activeLens === "focus" ? group.rows : filterCollapsedRows(group.rows, collapsedIds);
        const isTree = group.kind === "tree";
        const isSubStage = group.stageDepth === 1;
        return (
          <section
            key={group.id}
            data-testid="mobile-outline-group"
            data-group-kind={group.kind}
            data-stage-depth={group.stageDepth !== undefined ? String(group.stageDepth) : undefined}
            className={`df-ml-group${isTree ? " is-tree" : ""}${isSubStage ? " is-substage" : ""}${group.tint && group.tint !== "none" ? ` tint-${group.tint}` : ""}`}
          >
            {!isTree && group.title && (
              <div className="df-ml-sec-head">
                {group.tint && group.tint !== "none" && <span className={`df-ml-stage-dot t-${group.tint}`} aria-hidden="true" />}
                <span className="df-ml-sec-title">{group.title}</span>
                {group.rows.length > 0 && <span className="df-ml-sec-count">{group.rows.length}</span>}
              </div>
            )}
            {visibleRows.length > 0 && (
              <div className="df-ml-sheet">
                {visibleRows.map((row, idx) =>
                  renderRow(row, { isTreeRoot: isTree && idx === 0 && row.depth === 0, showTrail: activeLens === "focus" })
                )}
              </div>
            )}
          </section>
        );
      })}

      {doneNodes.length > 0 && (
        <section className="df-ml-done-sec">
          <button
            type="button"
            className="df-ml-done-toggle"
            data-testid="mobile-done-toggle"
            onClick={(e) => {
              e.stopPropagation();
              onToggleDone();
            }}
          >
            {showDone ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
            <span>{t("mobile.doneSection")}</span>
            <span className="df-ml-sec-count">{doneNodes.length}</span>
          </button>
          {showDone && (
            <div className="df-ml-sheet is-done-sheet">
              {doneNodes.map(({ node, parentTitle }) =>
                renderRow(
                  {
                    node, depth: 0, parentId: null, childCount: 0, descendantCount: 0,
                    extraUpstream: [], ancestorTrail: parentTitle ? [parentTitle] : [],
                    ancestorHasMore: [], isLastChild: true,
                  },
                  { showTrail: true }
                )
              )}
            </div>
          )}
        </section>
      )}
    </div>
  );
};
