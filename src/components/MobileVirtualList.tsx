import React, { useEffect, useMemo } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { ChevronDown, ChevronRight } from "lucide-react";
import type { DoneOutlineEntry, MobileLens, OutlineGroup, OutlineRow } from "../domain/mobileOutline.js";
import { filterCollapsedRows } from "../domain/mobileOutline.js";
import { useI18n } from "../hooks/useLocale.js";

/** Virtualize only above 140 visible rows so standard & 120-node stress boards stay fully mounted in DOM. */
export const MOBILE_VIRTUAL_THRESHOLD = 140;

export type MobileVirtualItem =
  | { kind: "sec-head"; key: string; title: string; count: number; tint?: string; stageDepth?: 0 | 1 }
  | {
      kind: "card";
      key: string;
      row: OutlineRow;
      groupId: string;
      isTree: boolean;
      tint?: string;
      stageDepth?: 0 | 1;
      isTreeRoot: boolean;
      showTrail: boolean;
      isFirst: boolean;
      isLast: boolean;
    }
  | { kind: "done-toggle"; key: string; count: number }
  | {
      kind: "done-card";
      key: string;
      row: OutlineRow;
      isFirst: boolean;
      isLast: boolean;
    };

export function flattenMobileOutlineRows(
  groups: OutlineGroup[],
  collapsedIds: ReadonlySet<string>,
  activeLens: MobileLens,
  doneNodes: DoneOutlineEntry[],
  showDone: boolean
): MobileVirtualItem[] {
  const items: MobileVirtualItem[] = [];
  for (const group of groups) {
    const visibleRows = activeLens === "focus" ? group.rows : filterCollapsedRows(group.rows, collapsedIds);
    const isTree = group.kind === "tree";
    const tint = group.tint && group.tint !== "none" ? group.tint : undefined;
    if (!isTree && group.title) {
      items.push({
        kind: "sec-head",
        key: `head:${group.id}`,
        title: group.title,
        count: group.rows.length,
        tint,
        stageDepth: group.stageDepth,
      });
    }
    for (let idx = 0; idx < visibleRows.length; idx += 1) {
      const row = visibleRows[idx];
      items.push({
        kind: "card",
        key: `card:${group.id}:${row.node.id}`,
        row,
        groupId: group.id,
        isTree,
        tint,
        stageDepth: group.stageDepth,
        isTreeRoot: isTree && idx === 0 && row.depth === 0,
        showTrail: activeLens === "focus",
        isFirst: idx === 0,
        isLast: idx === visibleRows.length - 1,
      });
    }
  }
  if (doneNodes.length > 0) {
    items.push({ kind: "done-toggle", key: "done-toggle", count: doneNodes.length });
    if (showDone) {
      for (let idx = 0; idx < doneNodes.length; idx += 1) {
        const { node, parentTitle } = doneNodes[idx];
        items.push({
          kind: "done-card",
          key: `done:${node.id}`,
          row: {
            node,
            depth: 0,
            parentId: null,
            childCount: 0,
            descendantCount: 0,
            extraUpstream: [],
            ancestorTrail: parentTitle ? [parentTitle] : [],
            ancestorHasMore: [],
            isLastChild: true,
          },
          isFirst: idx === 0,
          isLast: idx === doneNodes.length - 1,
        });
      }
    }
  }
  return items;
}

interface MobileVirtualListProps {
  items: MobileVirtualItem[];
  scrollRef: React.RefObject<HTMLDivElement | null>;
  showDone: boolean;
  onToggleDone: () => void;
  renderRow: (row: OutlineRow, opts?: { isTreeRoot?: boolean; showTrail?: boolean }) => React.ReactNode;
  scrollToNodeIdRef: React.MutableRefObject<((nodeId: string) => boolean) | null>;
}

export const MobileVirtualList: React.FC<MobileVirtualListProps> = ({
  items,
  scrollRef,
  showDone,
  onToggleDone,
  renderRow,
  scrollToNodeIdRef,
}) => {
  const { t } = useI18n();
  const virtualizer = useVirtualizer({
    count: items.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: (idx) => {
      const it = items[idx];
      if (!it) return 56;
      if (it.kind === "sec-head" || it.kind === "done-toggle") return 34;
      return 56;
    },
    overscan: 10,
    getItemKey: (idx) => items[idx]?.key ?? idx,
  });

  const indexByNodeId = useMemo(() => {
    const map = new Map<string, number>();
    items.forEach((it, idx) => {
      if (it.kind === "card" || it.kind === "done-card") {
        map.set(it.row.node.id, idx);
      }
    });
    return map;
  }, [items]);

  useEffect(() => {
    scrollToNodeIdRef.current = (nodeId: string) => {
      const idx = indexByNodeId.get(nodeId);
      if (idx === undefined) return false;
      virtualizer.scrollToIndex(idx, { align: "center", behavior: "smooth" });
      return true;
    };
    return () => {
      scrollToNodeIdRef.current = null;
    };
  }, [indexByNodeId, scrollToNodeIdRef, virtualizer]);

  return (
    <div
      className="df-ml-virtual"
      data-testid="mobile-virtual-list"
      style={{
        height: `${virtualizer.getTotalSize()}px`,
        position: "relative",
        width: "100%",
      }}
    >
      {virtualizer.getVirtualItems().map((vItem) => {
        const item = items[vItem.index];
        if (!item) return null;
        return (
          <div
            key={vItem.key}
            data-index={vItem.index}
            ref={virtualizer.measureElement}
            style={{
              position: "absolute",
              top: 0,
              left: 0,
              width: "100%",
              transform: `translateY(${vItem.start}px)`,
            }}
          >
            {item.kind === "sec-head" ? (
              <div
                className={`df-ml-sec-head${item.stageDepth === 1 ? " is-substage" : ""}`}
                style={{ paddingTop: vItem.index > 0 ? 12 : 0, paddingLeft: item.stageDepth === 1 ? 24 : undefined }}
              >
                {item.tint && <span className={`df-ml-stage-dot t-${item.tint}`} aria-hidden="true" />}
                <span className="df-ml-sec-title">{item.title}</span>
                {item.count > 0 && <span className="df-ml-sec-count">{item.count}</span>}
              </div>
            ) : item.kind === "done-toggle" ? (
              <div className="df-ml-done-sec" style={{ paddingTop: 12 }}>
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
                  <span className="df-ml-sec-count">{item.count}</span>
                </button>
              </div>
            ) : item.kind === "done-card" ? (
              <div
                className="df-ml-sheet is-done-sheet"
                style={{
                  borderTopLeftRadius: item.isFirst ? undefined : 0,
                  borderTopRightRadius: item.isFirst ? undefined : 0,
                  borderBottomLeftRadius: item.isLast ? undefined : 0,
                  borderBottomRightRadius: item.isLast ? undefined : 0,
                }}
              >
                {renderRow(item.row, { showTrail: true })}
              </div>
            ) : (
              <div
                className={`df-ml-group${item.isTree ? " is-tree" : ""}${item.tint ? ` tint-${item.tint}` : ""}${item.stageDepth === 1 ? " is-substage" : ""}`}
              >
                <div
                  className="df-ml-sheet"
                  style={{
                    borderTopLeftRadius: item.isFirst ? undefined : 0,
                    borderTopRightRadius: item.isFirst ? undefined : 0,
                    borderBottomLeftRadius: item.isLast ? undefined : 0,
                    borderBottomRightRadius: item.isLast ? undefined : 0,
                    marginBottom: item.isLast ? 10 : 0,
                  }}
                >
                  {renderRow(item.row, { isTreeRoot: item.isTreeRoot, showTrail: item.showTrail })}
                </div>
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
};
