import React, { useMemo, useState } from "react";
import { ArrowRight, Check, ChevronDown, ChevronRight, CornerDownRight, Layers, Star, X } from "lucide-react";
import type { Board } from "../../shared/types.js";
import { buildBoardOutline, type RightPanelMode } from "../domain/boardOutline.js";
import type {
  BoardExecutionPlan,
  ExecutionBucket,
  ExecutionItem,
} from "../domain/boardExecution.js";
import { joinList } from "../../shared/i18n/index.js";
import { BoardOutlineView } from "./BoardOutlineView.js";
import { useI18n } from "../hooks/useLocale.js";
import { useSegmentedThumb } from "../hooks/useSegmentedThumb.js";

interface ExecutionPanelProps {
  scope: RightPanelMode;
  board: Board | null;
  plan: BoardExecutionPlan;
  loading?: boolean;
  activeBoardId: string | null;
  currentPath: string[];
  selectedIds: Set<string>;
  onChangeScope: (scope: RightPanelMode) => void;
  onJumpToItem: (item: ExecutionItem) => void;
  onJumpToOutlineNode: (path: string[], nodeId: string) => void;
  onJumpToOutlineStage: (path: string[], frameId: string) => void;
  onEnterSubCanvasAtPath: (path: string[], nodeId: string) => void;
  onToggleDone: (item: ExecutionItem) => void;
  onToggleOutlineDone: (path: string[], nodeId: string) => void;
  onClose: () => void;
}

function samePath(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

interface BucketMeta {
  key: ExecutionBucket;
  label: string;
  items: ExecutionItem[];
}

export const ExecutionPanel: React.FC<ExecutionPanelProps> = ({
  scope,
  board,
  plan,
  loading = false,
  activeBoardId,
  currentPath,
  selectedIds,
  onChangeScope,
  onJumpToItem,
  onJumpToOutlineNode,
  onJumpToOutlineStage,
  onEnterSubCanvasAtPath,
  onToggleDone,
  onToggleOutlineDone,
  onClose,
}) => {
  const { locale, t } = useI18n();
  const [blockedExpanded, setBlockedExpanded] = useState(false);
  const scopeSeg = useSegmentedThumb(`${scope}:${locale}`);

  const outlineModel = useMemo(() => {
    void locale;
    if (scope !== "outline" || !board) return null;
    return buildBoardOutline(board);
  }, [board, locale, scope]);

  const primaryBuckets = useMemo<BucketMeta[]>(
    () =>
      [
        { key: "clarify" as const, label: t("exec.clarify"), items: plan.clarify },
        { key: "urgent" as const, label: t("exec.urgent"), items: plan.urgent },
        { key: "actionable" as const, label: t("exec.actionable"), items: plan.actionable },
      ].filter((b) => b.items.length > 0),
    [plan.actionable, plan.clarify, plan.urgent, t]
  );

  const summaryText = useMemo(() => {
    if (scope === "outline") {
      if (!outlineModel) return t("exec.outlinePrefix");
      const { summary } = outlineModel;
      if (summary.totalActive === 0 && summary.totalDone === 0) return t("exec.outlineEmpty");
      const parts: string[] = [];
      if (summary.totalActive > 0) parts.push(t("exec.outlineActive", { count: summary.totalActive }));
      if (summary.stageCount > 0) parts.push(t("exec.outlineStages", { count: summary.stageCount }));
      if (summary.nestedActiveCount > 0) parts.push(t("exec.outlineNested", { count: summary.nestedActiveCount }));
      if (summary.totalActive === 0 && summary.totalDone > 0) parts.push(t("exec.outlineDone", { count: summary.totalDone }));
      return `${t("exec.outlinePrefix")} · ${parts.join(" · ")}`;
    }
    if (loading && plan.totalActive === 0) return t("exec.loadingAll");
    const prefix =
      scope === "workspace"
        ? t("exec.allBoardsPrefix", { count: plan.boardCount ?? 0 })
        : t("exec.thisBoardPrefix");
    if (plan.totalActive === 0) return t("exec.allClear", { prefix });
    const parts: string[] = [];
    if (plan.actionable.length > 0) parts.push(t("exec.statReady", { count: plan.actionable.length }));
    if (plan.clarify.length > 0) parts.push(t("exec.statClarify", { count: plan.clarify.length }));
    if (plan.urgent.length > 0) parts.push(t("exec.statUrgent", { count: plan.urgent.length }));
    if (parts.length === 0 && plan.blocked.length > 0) {
      parts.push(t("exec.statBlocked", { count: plan.blocked.length }));
    }
    return `${prefix} · ${parts.join(" · ")}`;
  }, [
    loading,
    outlineModel,
    plan.actionable.length,
    plan.blocked.length,
    plan.boardCount,
    plan.clarify.length,
    plan.totalActive,
    plan.urgent.length,
    scope,
    t,
  ]);

  const renderRow = (item: ExecutionItem) => {
    const isSameBoard = !activeBoardId || item.boardId === activeBoardId;
    const isSelected = isSameBoard && selectedIds.has(item.nodeId) && samePath(item.path, currentPath);
    const showBlockerHint =
      item.blockerTitles.length > 0 && (item.bucket === "blocked" || item.bucket === "urgent");
    const blockerSummary = showBlockerHint
      ? t("exec.waitingOn", {
          titles: `${joinList(item.blockerTitles.slice(0, 2), locale)}${item.blockerTitles.length > 2 ? "…" : ""}`,
        })
      : null;

    const showScopeTrail = scope === "workspace" || item.nested;
    const scopeTrailText =
      scope === "workspace"
        ? item.trail.length > 0
          ? `${item.boardName} › ${item.trail.join(" › ")}`
          : item.boardName
        : item.trail.join(" › ");

    return (
      <div
        key={item.key}
        className={`df-exec-row${isSelected ? " is-active" : ""}${item.bucket === "blocked" ? " is-blocked" : ""}${item.weight === 1 ? " is-core" : ""}`}
        data-testid="exec-item"
        data-board-id={item.boardId}
        data-node-id={item.nodeId}
        data-bucket={item.bucket}
        data-nested={item.nested ? "true" : "false"}
      >
        <button
          type="button"
          className="df-exec-check"
          data-testid="exec-done-btn"
          title={t("exec.markDoneAria", { title: item.title })}
          aria-label={t("exec.markDoneAria", { title: item.title })}
          onClick={(e) => {
            e.stopPropagation();
            onToggleDone(item);
          }}
        >
          <Check size={11} strokeWidth={2.5} />
        </button>

        <button
          type="button"
          className="df-exec-main"
          onClick={() => onJumpToItem(item)}
        >
          <div className="df-exec-line">
            <span className="df-exec-title-wrap">
              {item.weight === 1 && (
                <span className="df-exec-core-mark" aria-hidden="true">
                  <Star size={10} fill="currentColor" strokeWidth={1.8} />
                </span>
              )}
              {item.flow === "active" && (
                <span className="df-exec-dot is-active" aria-hidden="true" />
              )}
              {item.flow === "fuzzy" && (
                <span className="df-exec-dot is-fuzzy" aria-hidden="true" />
              )}
              {item.flow === "waiting" && (
                <span className="df-exec-dot is-waiting" aria-hidden="true" />
              )}
              <span className="df-exec-title">{item.title}</span>
            </span>

            <span className="df-exec-meta">
              {item.isBottleneck && (
                <span
                  className={`df-exec-gate${item.flow === "fuzzy" ? " is-fuzzy" : item.flow === "waiting" ? " is-waiting" : ""}`}
                  title={t("exec.blockingDownstream", { count: item.blockedDownstream })}
                >
                  <ArrowRight size={9.5} strokeWidth={2.3} />
                  <span>{item.blockedDownstream}</span>
                </span>
              )}
              {item.deadlineText && (
                <span
                  className={`df-exec-date${
                    item.deadlineUrgency === "overdue"
                      ? " is-overdue"
                      : item.deadlineUrgency === "urgent"
                        ? " is-urgent"
                        : ""
                  }`}
                >
                  {item.deadlineText}
                </span>
              )}
            </span>
          </div>

          {(showScopeTrail || blockerSummary || item.activeSubCount > 0) && (
            <div className="df-exec-sub">
              {showScopeTrail && (
                <span className="df-exec-trail" title={scopeTrailText}>
                  {scope === "workspace" && !item.nested ? (
                    <Layers size={10.5} strokeWidth={1.9} />
                  ) : (
                    <CornerDownRight size={10.5} strokeWidth={2} />
                  )}
                  <span>{scopeTrailText}</span>
                </span>
              )}
              {blockerSummary && <span className="df-exec-wait">{blockerSummary}</span>}
              {!blockerSummary && item.activeSubCount > 0 && (
                <span className="df-exec-wait">{t("exec.hasSubtasks", { count: item.activeSubCount })}</span>
              )}
            </div>
          )}
        </button>
      </div>
    );
  };

  return (
    <aside
      className="df-exec-panel"
      data-testid="execution-panel"
      data-scope={scope}
      aria-label={t("exec.panelAria")}
      onPointerDown={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onWheel={(e) => e.stopPropagation()}
    >
      <header className="df-exec-head">
        <div className="df-exec-head-top">
          <div ref={scopeSeg.containerRef} className="df-exec-scope-seg" role="tablist" aria-label={t("exec.scopeAria")}>
            <span ref={scopeSeg.thumbRef} className="df-seg-thumb" aria-hidden="true" />
            <button
              type="button"
              role="tab"
              aria-selected={scope === "outline"}
              data-seg-active={scope === "outline" ? "true" : undefined}
              className={`df-exec-scope-btn${scope === "outline" ? " is-active" : ""}`}
              data-testid="exec-scope-outline"
              onClick={() => onChangeScope("outline")}
            >
              {t("exec.tabOutline")}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={scope === "board"}
              data-seg-active={scope === "board" ? "true" : undefined}
              className={`df-exec-scope-btn${scope === "board" ? " is-active" : ""}`}
              data-testid="exec-scope-board"
              onClick={() => onChangeScope("board")}
            >
              {t("exec.tabNext")}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={scope === "workspace"}
              data-seg-active={scope === "workspace" ? "true" : undefined}
              className={`df-exec-scope-btn${scope === "workspace" ? " is-active" : ""}`}
              data-testid="exec-scope-workspace"
              onClick={() => onChangeScope("workspace")}
            >
              {t("exec.tabAll")}
            </button>
          </div>
          <button
            type="button"
            className="df-icon-btn df-exec-close"
            data-testid="execution-panel-close"
            title={t("exec.hidePanel")}
            aria-label={t("exec.hidePanel")}
            onClick={onClose}
          >
            <X size={14} strokeWidth={1.9} />
          </button>
        </div>
        <div className="df-exec-summary" data-testid="exec-summary">
          {summaryText}
        </div>
      </header>

      {scope === "outline" && board && outlineModel ? (
        <BoardOutlineView
          boardId={board.id}
          model={outlineModel}
          sweptLog={board.sweptLog}
          currentPath={currentPath}
          selectedIds={selectedIds}
          onJumpToNode={onJumpToOutlineNode}
          onJumpToStage={onJumpToOutlineStage}
          onEnterSubCanvasAtPath={onEnterSubCanvasAtPath}
          onToggleDone={onToggleOutlineDone}
        />
      ) : (
        <div className="df-exec-body">
        {plan.totalActive === 0 ? (
          <div className="df-exec-empty" data-testid="exec-empty">
            {loading
              ? t("exec.loadingFrontier")
              : scope === "workspace"
                ? t("exec.emptyAllBoards")
                : t("exec.emptyThisBoard")}
          </div>
        ) : (
          <>
            {primaryBuckets.map((bucket) => (
              <section
                key={bucket.key}
                className="df-exec-section"
                data-exec-bucket={bucket.key}
              >
                <div className="df-exec-section-head">
                  <span className={`df-exec-section-dot is-${bucket.key}`} aria-hidden="true" />
                  <span className="df-exec-section-label">{bucket.label}</span>
                  <span className="df-exec-section-count">{bucket.items.length}</span>
                </div>
                <div className="df-exec-list">{bucket.items.map(renderRow)}</div>
              </section>
            ))}

            {plan.blocked.length > 0 && (
              <section className="df-exec-section is-blocked-section" data-exec-bucket="blocked">
                <button
                  type="button"
                  className="df-exec-blocked-toggle"
                  data-testid="exec-blocked-toggle"
                  aria-expanded={blockedExpanded}
                  onClick={() => setBlockedExpanded((v) => !v)}
                >
                  {blockedExpanded ? (
                    <ChevronDown size={12.5} strokeWidth={2} />
                  ) : (
                    <ChevronRight size={12.5} strokeWidth={2} />
                  )}
                  <span className="df-exec-section-label">{t("exec.blocked")}</span>
                  <span className="df-exec-section-count">{plan.blocked.length}</span>
                </button>
                {blockedExpanded && (
                  <div className="df-exec-list">{plan.blocked.map(renderRow)}</div>
                )}
              </section>
            )}
          </>
        )}

        {scope === "workspace" && (plan.omittedLowSignalCount ?? 0) > 0 && (
          <div className="df-exec-valve-note" data-testid="exec-valve-note">
            {t("exec.omittedLowSignal", { count: plan.omittedLowSignalCount ?? 0 })}
          </div>
        )}
        </div>
      )}
    </aside>
  );
};
