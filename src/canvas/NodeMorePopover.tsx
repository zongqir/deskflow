import React, { lazy, Suspense } from "react";
import { createPortal } from "react-dom";
import { ArrowRightLeft, ArrowUpRight, Calendar, ChevronRight, SquareDashed, Trash2 } from "lucide-react";
import type { CardNode, CardShape } from "../../shared/types.js";
import type { resolveCardDeadlineView } from "../../shared/deadline.js";
import { CARD_SHAPE_SPECS, CardShapeGlyph } from "../components/CardShapeGlyph.js";
import { useSegmentedThumb } from "../hooks/useSegmentedThumb.js";

const DeadlinePickerBody = lazy(() =>
  import("../components/DeadlinePopover.js").then((m) => ({ default: m.DeadlinePickerBody }))
);

interface NodeMorePopoverProps {
  popRef: React.RefObject<HTMLDivElement | null>;
  popStyle: React.CSSProperties;
  exiting: boolean;
  moreOpen: boolean;
  moreView: "main" | "deadline";
  node: CardNode;
  shape: CardShape;
  dueInfo: ReturnType<typeof resolveCardDeadlineView>;
  canBindPortal: boolean;
  onChangeView: (view: "main" | "deadline") => void;
  onClose: () => void;
  onSetShape: (nodeId: string, shape: CardShape) => void;
  onSetDeadline: (nodeId: string, iso: string | undefined) => void;
  onGroupIntoFrame?: () => void;
  onOpenPortalPickerForNode?: (nodeId: string) => void;
  onTransfer?: (nodeId: string) => void;
  onDelete: (nodeId: string) => void;
}

export const NodeMorePopover: React.FC<NodeMorePopoverProps> = ({
  popRef,
  popStyle,
  exiting,
  moreOpen,
  moreView,
  node,
  shape,
  dueInfo,
  canBindPortal,
  onChangeView,
  onClose,
  onSetShape,
  onSetDeadline,
  onGroupIntoFrame,
  onOpenPortalPickerForNode,
  onTransfer,
  onDelete,
}) => {
  const shapeSeg = useSegmentedThumb(shape, moreOpen && moreView === "main" ? 1 : 0);

  return createPortal(
    <div
      ref={popRef}
      className={`df-nab-more-pop${exiting ? " is-exiting" : ""}`}
      role="menu"
      aria-label="更多卡片设置"
      aria-hidden={exiting || undefined}
      data-testid="node-more-popover"
      data-more-view={moreView}
      style={popStyle}
      onPointerDown={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
    >
      {moreView === "deadline" ? (
        <div className="df-nab-subview" data-testid="deadline-popover">
          <Suspense fallback={null}>
            <DeadlinePickerBody
              currentDeadline={node.deadline}
              onBack={() => onChangeView("main")}
              onSelect={(iso) => {
                onSetDeadline(node.id, iso);
                onClose();
              }}
            />
          </Suspense>
        </div>
      ) : (
        <>
          <div ref={shapeSeg.containerRef} className="df-nab-shape-seg" role="radiogroup" aria-label="卡片形态">
            <span ref={shapeSeg.thumbRef} className="df-seg-thumb" aria-hidden="true" />
            {CARD_SHAPE_SPECS.map((spec) => {
              const active = shape === spec.id;
              return (
                <button
                  key={spec.id}
                  type="button"
                  role="menuitemradio"
                  aria-checked={active}
                  data-seg-active={active ? "true" : undefined}
                  aria-label={spec.label}
                  data-testid={`shape-opt-${spec.id}`}
                  className={`df-shape-opt${active ? " active" : ""}`}
                  onClick={() => {
                    onSetShape(node.id, spec.id);
                    onClose();
                  }}
                >
                  <CardShapeGlyph shape={spec.id} size={13.5} />
                  <span>{spec.shortLabel}</span>
                </button>
              );
            })}
          </div>

          <div className="df-nab-more-sep" aria-hidden="true" />

          <button
            type="button"
            role="menuitem"
            className="df-nab-more-row"
            data-testid="node-act-deadline"
            onClick={() => onChangeView("deadline")}
          >
            <span className="df-nab-more-row-left">
              <Calendar size={14} strokeWidth={1.75} />
              <span>截止日期</span>
            </span>
            <span className="df-nab-more-row-right">
              {dueInfo && (
                <span className={`df-nab-more-val ${dueInfo.urgency}`}>{dueInfo.text}</span>
              )}
              <ChevronRight size={13} strokeWidth={1.8} className="df-nab-more-chev" aria-hidden="true" />
            </span>
          </button>

          {onGroupIntoFrame && (
            <button
              type="button"
              role="menuitem"
              className="df-nab-more-row"
              data-testid="node-act-frame"
              onClick={() => {
                onClose();
                onGroupIntoFrame();
              }}
            >
              <span className="df-nab-more-row-left">
                <SquareDashed size={14} strokeWidth={1.75} />
                <span>套阶段底框</span>
              </span>
              <kbd className="df-nab-more-kbd">G</kbd>
            </button>
          )}

          {canBindPortal && onOpenPortalPickerForNode && (
            <button
              type="button"
              role="menuitem"
              className="df-nab-more-row"
              data-testid="node-act-bind-portal"
              onClick={() => {
                onClose();
                onOpenPortalPickerForNode(node.id);
              }}
            >
              <span className="df-nab-more-row-left">
                <ArrowUpRight size={14} strokeWidth={1.75} />
                <span>关联画布 / 卡片…</span>
              </span>
            </button>
          )}

          {onTransfer && (
            <button
              type="button"
              role="menuitem"
              className="df-nab-more-row"
              data-testid="node-act-transfer"
              onClick={() => {
                onClose();
                onTransfer(node.id);
              }}
            >
              <span className="df-nab-more-row-left">
                <ArrowRightLeft size={14} strokeWidth={1.75} />
                <span>移至其他盘…</span>
              </span>
            </button>
          )}

          <button
            type="button"
            role="menuitem"
            className="df-nab-more-row is-del"
            data-testid="node-act-delete"
            onClick={() => {
              onClose();
              onDelete(node.id);
            }}
          >
            <span className="df-nab-more-row-left">
              <Trash2 size={14} strokeWidth={1.75} />
              <span>删除</span>
            </span>
            <kbd className="df-nab-more-kbd">Del</kbd>
          </button>
        </>
      )}
    </div>,
    document.querySelector(".df-app") ?? document.body
  );
};
