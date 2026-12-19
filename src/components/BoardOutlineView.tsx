import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Check, ChevronDown, ChevronRight, CornerDownRight, Star } from "lucide-react";
import type { SweptItem } from "../../shared/types.js";
import {
  computeCollapsedIdsForDepth,
  computeInitialOutlineCollapsed,
  filterVisibleOutlineRows,
  makeOutlineCardKey,
  resolveActiveOutlinePreset,
  type BoardOutlineDoneItem,
  type BoardOutlineModel,
  type BoardOutlineRow,
} from "../domain/boardOutline.js";
import { BoardSweptLogSection } from "./BoardSweptLogSection.js";
import { joinList } from "../../shared/i18n/index.js";
import { useI18n } from "../hooks/useLocale.js";

interface BoardOutlineViewProps {
  boardId: string;
  model: BoardOutlineModel;
  sweptLog?: SweptItem[];
  currentPath: string[];
  selectedIds: Set<string>;
  onJumpToNode: (path: string[], nodeId: string) => void;
  onJumpToStage: (path: string[], frameId: string) => void;
  onEnterSubCanvasAtPath: (path: string[], nodeId: string) => void;
  onToggleDone: (path: string[], nodeId: string) => void;
}

function samePath(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

export const BoardOutlineView: React.FC<BoardOutlineViewProps> = ({
  boardId,
  model,
  sweptLog = [],
  currentPath,
  selectedIds,
  onJumpToNode,
  onJumpToStage,
  onEnterSubCanvasAtPath,
  onToggleDone,
}) => {
  const { locale, t } = useI18n();
  const [collapsedByBoard, setCollapsedByBoard] = useState<Record<string, Set<string>>>(() => ({
    [boardId]: computeInitialOutlineCollapsed(model),
  }));
  const [doneExpanded, setDoneExpanded] = useState(false);
  const scrollRef = useRef<HTMLDivElement | null>(null);

  // Initialize collapse set once per board without overwriting user adjustments on edits
  useEffect(() => {
    setCollapsedByBoard((prev) => {
      if (prev[boardId]) return prev;
      return { ...prev, [boardId]: computeInitialOutlineCollapsed(model) };
    });
  }, [boardId, model]);

  const rawCollapsedIds = useMemo(
    () => collapsedByBoard[boardId] ?? computeInitialOutlineCollapsed(model),
    [boardId, collapsedByBoard, model]
  );

  // Normalize against currently collapsible row IDs so deleted/flattened rows never poison preset state
  const collapsibleIdSet = useMemo(() => {
    const s = new Set<string>();
    for (const r of model.rows) {
      if (r.hasChildren) s.add(r.id);
    }
    return s;
  }, [model.rows]);

  const collapsedIds = useMemo(() => {
    const clean = new Set<string>();
    rawCollapsedIds.forEach((id) => {
      if (collapsibleIdSet.has(id)) clean.add(id);
    });
    return clean;
  }, [collapsibleIdSet, rawCollapsedIds]);

  const activePreset = useMemo(
    () => resolveActiveOutlinePreset(model, collapsedIds),
    [collapsedIds, model]
  );

  const visibleRows = useMemo(
    () => filterVisibleOutlineRows(model.rows, collapsedIds),
    [collapsedIds, model.rows]
  );

  const singleSelectedId = selectedIds.size === 1 ? Array.from(selectedIds)[0] : null;
  const activeCardKey = singleSelectedId
    ? makeOutlineCardKey(currentPath, singleSelectedId)
    : null;
  const currentLayerOwnerRow =
    currentPath.length > 0
      ? model.subCanvasOwnerByPathKey.get(currentPath.join("/")) ?? null
      : null;

  // Bidirectional sync: canvas selection or sub-canvas drill reveals ancestors & scrolls row into view
  const syncTargetRow = useMemo(() => {
    if (activeCardKey) {
      const cardRow = model.rowByCardKey.get(activeCardKey);
      if (cardRow) return cardRow;
    }
    return currentLayerOwnerRow;
  }, [activeCardKey, currentLayerOwnerRow, model.rowByCardKey]);

  const lastSyncKeyRef = useRef<string>("");
  useEffect(() => {
    if (!syncTargetRow) {
      lastSyncKeyRef.current = "";
      return;
    }
    const syncKey = `${boardId}:${syncTargetRow.id}`;
    if (syncKey === lastSyncKeyRef.current) return;
    lastSyncKeyRef.current = syncKey;

    const blockedAncestors = syncTargetRow.ancestorRowIds.filter((aid) => collapsedIds.has(aid));
    if (blockedAncestors.length > 0) {
      setCollapsedByBoard((prev) => {
        const cur = new Set(prev[boardId] ?? collapsedIds);
        for (const aid of blockedAncestors) cur.delete(aid);
        return { ...prev, [boardId]: cur };
      });
    }

    const rafId = window.requestAnimationFrame(() => {
      const targetEl = scrollRef.current?.querySelector<HTMLElement>(
        `[data-row-id="${CSS.escape(syncTargetRow.id)}"]`
      );
      targetEl?.scrollIntoView({ block: "nearest", behavior: "smooth" });
    });
    return () => window.cancelAnimationFrame(rafId);
  }, [boardId, collapsedIds, syncTargetRow]);

  const handleToggleRow = useCallback(
    (rowId: string) => {
      setCollapsedByBoard((prev) => {
        const cur = new Set(prev[boardId] ?? collapsedIds);
        if (cur.has(rowId)) cur.delete(rowId);
        else cur.add(rowId);
        return { ...prev, [boardId]: cur };
      });
    },
    [boardId, collapsedIds]
  );

  const handleApplyPreset = useCallback(
    (maxOpenDepth: number) => {
      const next = computeCollapsedIdsForDepth(model.rows, maxOpenDepth);
      setCollapsedByBoard((prev) => ({ ...prev, [boardId]: next }));
    },
    [boardId, model.rows]
  );

  const renderRow = (row: BoardOutlineRow) => {
    const isCollapsed = collapsedIds.has(row.id);
    const isSelected =
      row.kind === "card" &&
      Boolean(row.nodeId) &&
      selectedIds.has(row.nodeId!) &&
      samePath(row.path, currentPath);
    const isCurrentLayer = currentLayerOwnerRow?.id === row.id;

    if (row.kind === "stage") {
      return (
        <div
          key={row.id}
          className="df-ol-row is-stage"
          data-testid="outline-row"
          data-row-id={row.id}
          data-row-kind="stage"
          data-origin={row.origin}
          data-depth={String(row.depth)}
          data-expanded={row.hasChildren ? (isCollapsed ? "false" : "true") : "leaf"}
        >
          {row.depth > 0 && (
            <span className="df-ol-guides" aria-hidden="true">
              {Array.from({ length: row.depth }, (_, idx) => (
                <span key={idx} className="df-ol-indent-slot" />
              ))}
            </span>
          )}
          {row.hasChildren ? (
            <button
              type="button"
              className="df-ol-toggle"
              data-testid="outline-toggle-btn"
              aria-label={isCollapsed ? t("outline.expandAria", { title: row.title }) : t("outline.collapseAria", { title: row.title })}
              aria-expanded={!isCollapsed}
              onClick={(e) => {
                e.stopPropagation();
                handleToggleRow(row.id);
              }}
            >
              {isCollapsed ? (
                <ChevronRight size={13} strokeWidth={2.1} />
              ) : (
                <ChevronDown size={13} strokeWidth={2.1} />
              )}
            </button>
          ) : (
            <span className="df-ol-toggle-spacer" aria-hidden="true" />
          )}

          <button
            type="button"
            className="df-ol-main"
            title={row.frameId ? t("outline.locateStage", { title: row.title }) : row.title}
            onClick={() => {
              if (row.frameId) onJumpToStage(row.path, row.frameId);
              else if (row.hasChildren) handleToggleRow(row.id);
            }}
            onDoubleClick={() => {
              if (row.hasChildren) handleToggleRow(row.id);
            }}
          >
            <span className={`df-ol-stage-dot t-${row.tint ?? "none"}`} aria-hidden="true" />
            <span className="df-ol-stage-title">{row.title}</span>
          </button>

          {row.hasChildren && isCollapsed ? (
            <span className="df-ol-count is-folded">+{row.descendantCardCount}</span>
          ) : (
            <span className="df-ol-count">{row.stageCardCount ?? 0}</span>
          )}
        </div>
      );
    }

    const rowCls = [
      "df-ol-row",
      isSelected ? "is-active" : "",
      isCurrentLayer ? "is-current-layer" : "",
      row.weight === 1 && !row.done ? "is-core" : "",
      row.weight === -1 && !row.done ? "is-recede" : "",
      row.done ? "is-done" : "",
    ]
      .filter(Boolean)
      .join(" ");

    const firstExtra = row.extraUpstream?.[0];

    return (
      <div
        key={row.id}
        className={rowCls}
        data-testid="outline-row"
        data-row-id={row.id}
        data-row-kind="card"
        data-node-id={row.nodeId}
        data-origin={row.origin}
        data-depth={String(row.depth)}
        data-selected={isSelected ? "true" : "false"}
        data-expanded={row.hasChildren ? (isCollapsed ? "false" : "true") : "leaf"}
      >
        {row.depth > 0 && (
          <span className="df-ol-guides" aria-hidden="true">
            {Array.from({ length: row.depth }, (_, idx) => (
              <span key={idx} className="df-ol-indent-slot" />
            ))}
          </span>
        )}

        {row.hasChildren ? (
          <button
            type="button"
            className="df-ol-toggle"
            data-testid="outline-toggle-btn"
            aria-label={
              isCollapsed
                ? t("outline.expandAria", { title: row.title })
                : t("outline.collapseAria", { title: row.title })
            }
            aria-expanded={!isCollapsed}
            onClick={(e) => {
              e.stopPropagation();
              handleToggleRow(row.id);
            }}
          >
            {isCollapsed ? (
              <ChevronRight size={13} strokeWidth={2.1} />
            ) : (
              <ChevronDown size={13} strokeWidth={2.1} />
            )}
          </button>
        ) : (
          <span className="df-ol-toggle-spacer" aria-hidden="true" />
        )}

        <button
          type="button"
          className="df-ol-main"
          title={row.hasSubCanvas ? t("outline.enterSubHint", { title: row.title }) : row.title}
          onClick={() => row.nodeId && onJumpToNode(row.path, row.nodeId)}
          onDoubleClick={() => {
            if (row.hasSubCanvas && row.nodeId) onEnterSubCanvasAtPath(row.path, row.nodeId);
          }}
        >
          {row.origin === "subcanvas" && (
            <span className="df-ol-sub-mark" aria-hidden="true">
              <CornerDownRight size={10.5} strokeWidth={2} />
            </span>
          )}
          {row.weight === 1 && !row.done && (
            <span className="df-exec-core-mark" aria-hidden="true">
              <Star size={10} fill="currentColor" strokeWidth={1.8} />
            </span>
          )}
          {!row.done && row.flow === "active" && (
            <span className="df-exec-dot is-active" aria-hidden="true" />
          )}
          {!row.done && row.flow === "fuzzy" && (
            <span className="df-exec-dot is-fuzzy" aria-hidden="true" />
          )}
          {!row.done && row.flow === "waiting" && (
            <span className="df-exec-dot is-waiting" aria-hidden="true" />
          )}
          <span className="df-ol-title">{row.title}</span>
        </button>

        <span className="df-ol-trail-meta">
          {firstExtra && (
            <span
              className="df-ol-ref"
              title={t("outline.alsoLinked", { titles: joinList(row.extraUpstream!.map((u) => u.title), locale) })}
            >
              ←{firstExtra.title}
            </span>
          )}
          {row.deadlineText && !row.done && (
            <span
              className={`df-exec-date${
                row.deadlineUrgency === "overdue"
                  ? " is-overdue"
                  : row.deadlineUrgency === "urgent"
                    ? " is-urgent"
                    : ""
              }`}
            >
              {row.deadlineText}
            </span>
          )}
          {row.hasChildren && isCollapsed && (
            <span className="df-ol-count is-folded">+{row.descendantCardCount}</span>
          )}
          {row.nodeId && (
            <button
              type="button"
              className="df-ol-check"
              data-testid="outline-done-btn"
              title={row.done ? t("exec.reopenAria", { title: row.title }) : t("exec.markDoneAria", { title: row.title })}
              aria-label={row.done ? t("exec.reopenAria", { title: row.title }) : t("exec.markDoneAria", { title: row.title })}
              onClick={(e) => {
                e.stopPropagation();
                onToggleDone(row.path, row.nodeId!);
              }}
            >
              <Check size={10} strokeWidth={2.5} />
            </button>
          )}
        </span>
      </div>
    );
  };

  const renderDoneItem = (item: BoardOutlineDoneItem) => (
    <div
      key={item.id}
      className="df-ol-row is-done"
      data-testid="outline-done-row"
      data-node-id={item.nodeId}
    >
      <span className="df-ol-toggle-spacer" aria-hidden="true" />
      <button
        type="button"
        className="df-ol-main"
        title={item.trail.length > 0 ? `${item.trail.join(" › ")} › ${item.title}` : item.title}
        onClick={() => onJumpToNode(item.path, item.nodeId)}
      >
        <span className="df-ol-title">{item.title}</span>
      </button>
      {item.trail.length > 0 && (
        <span className="df-ol-done-trail">{item.trail[item.trail.length - 1]}</span>
      )}
      <button
        type="button"
        className="df-ol-check"
        data-testid="outline-done-btn"
        title={t("exec.reopenAria", { title: item.title })}
        aria-label={t("exec.reopenAria", { title: item.title })}
        onClick={(e) => {
          e.stopPropagation();
          onToggleDone(item.path, item.nodeId);
        }}
      >
        <Check size={10} strokeWidth={2.5} />
      </button>
    </div>
  );

  const isEmpty = model.rows.length === 0 && model.doneItems.length === 0 && sweptLog.length === 0;

  return (
    <div className="df-ol-wrap" data-testid="outline-tree">
      {model.presets.length > 0 && (
        <div className="df-ol-toolbar" data-testid="outline-fold-bar">
          <div className="df-ol-presets" role="group" aria-label={t("outline.depthAria")}>
            {model.presets.map((preset) => (
              <button
                key={preset.id}
                type="button"
                className={`df-ol-preset-btn${activePreset === preset.id ? " is-active" : ""}`}
                data-testid={`outline-fold-${preset.id}`}
                aria-pressed={activePreset === preset.id}
                onClick={() => handleApplyPreset(preset.maxOpenDepth)}
              >
                {preset.label}
              </button>
            ))}
          </div>
          <span className="df-ol-toolbar-meta">
            {visibleRows.length}/{model.rows.length}
          </span>
        </div>
      )}

      <div ref={scrollRef} className="df-ol-scroll">
        {isEmpty ? (
          <div className="df-exec-empty" data-testid="outline-empty">
            {t("outline.emptyBoard")}
          </div>
        ) : (
          <>
            {visibleRows.map(renderRow)}

            {model.doneItems.length > 0 && (
              <section className="df-ol-done-sec">
                <button
                  type="button"
                  className="df-exec-blocked-toggle"
                  data-testid="outline-done-toggle"
                  aria-expanded={doneExpanded}
                  onClick={() => setDoneExpanded((v) => !v)}
                >
                  {doneExpanded ? (
                    <ChevronDown size={12.5} strokeWidth={2} />
                  ) : (
                    <ChevronRight size={12.5} strokeWidth={2} />
                  )}
                  <span className="df-exec-section-label">{t("mobile.doneSection")}</span>
                  <span className="df-exec-section-count">{model.doneItems.length}</span>
                </button>
                {doneExpanded && model.doneItems.map(renderDoneItem)}
              </section>
            )}

            <BoardSweptLogSection items={sweptLog} />
          </>
        )}
      </div>
    </div>
  );
};
