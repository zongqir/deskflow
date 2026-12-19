import React, { useCallback, useRef } from "react";
import {
  AlignCenterHorizontal,
  ArrowRightLeft,
  Calendar,
  FolderPlus,
  LayoutGrid,
  SquareDashed,
  Trash2,
} from "lucide-react";
import { CardShapeGlyph } from "../components/CardShapeGlyph.js";
import type { FrameTint } from "../../shared/types.js";
import type { Point } from "../domain/geometry.js";
import { useWarmTooltip } from "../hooks/useWarmTooltip.js";
import { useUiTransientStore } from "../store/useUiTransientStore.js";
import { FRAME_TINT_OPTIONS } from "./canvasTypes.js";

interface MultiSelectBarProps {
  barRef?: React.RefObject<HTMLDivElement | null>;
  pos: Point;
  selectedIds: Set<string>;
  onGroupIntoFrame: (tint?: FrameTint) => void;
  onAutoLayoutBatch: (ids: string[]) => void;
  onAlignNodesBatch: (ids: string[]) => void;
  onWrapNodesIntoParent: (ids: string[]) => void;
  onCycleShapeBatch: (ids: string[]) => void;
  onOpenDeadlineBatch: (ids: string[], rect: DOMRect) => void;
  onTransferNodes?: (ids: string[]) => void;
  onDeleteNodes: (ids: string[]) => void;
}

export const MultiSelectBar: React.FC<MultiSelectBarProps> = ({
  barRef,
  pos,
  selectedIds,
  onGroupIntoFrame,
  onAutoLayoutBatch,
  onAlignNodesBatch,
  onWrapNodesIntoParent,
  onCycleShapeBatch,
  onOpenDeadlineBatch,
  onTransferNodes,
  onDeleteNodes,
}) => {
  const localRef = useRef<HTMLDivElement | null>(null);
  const setRefs = useCallback(
    (el: HTMLDivElement | null) => {
      localRef.current = el;
      if (barRef) barRef.current = el;
    },
    [barRef]
  );
  const barTip = useWarmTooltip(localRef);
  const selectedFrameIds = useUiTransientStore((s) => s.selectedFrameIds);
  const hasFramesSelected = selectedFrameIds.size > 0;
  const totalSelectedCount = selectedIds.size + selectedFrameIds.size;
  const ids = Array.from(selectedIds);
  const frameTip = barTip.bindTip("框成底框");
  const layoutTip = barTip.bindTip("局部整理");
  const alignTip = barTip.bindTip("排齐");
  const wrapTip = barTip.bindTip("收进母卡");
  const shapeTip = barTip.bindTip("统一形态");
  const dueTip = barTip.bindTip("批量截止");
  const moveTip = barTip.bindTip("移至其他盘");
  const delTip = barTip.bindTip("删除选中", "Del");

  return (
    <div
      ref={setRefs}
      className="df-multi-bar"
      style={{ left: `${pos.x}px`, top: `${pos.y}px` }}
      onMouseLeave={barTip.handleLeave}
      onPointerDown={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
    >
      <span className="df-multi-count">{totalSelectedCount}</span>
      <span className="df-act-sep" aria-hidden="true" />
      <button
        type="button"
        className="df-multi-btn"
        data-testid="multi-act-frame"
        {...frameTip}
        onClick={() => onGroupIntoFrame()}
      >
        <SquareDashed size={13} strokeWidth={1.85} />
      </button>
      <div className="df-tint-dots">
        {FRAME_TINT_OPTIONS.filter((t) => t.id !== "none").map((t) => {
          const dotTip = barTip.bindTip(`${t.label}底框`);
          return (
            <button
              key={t.id}
              type="button"
              className={`df-tint-dot t-${t.id}`}
              {...dotTip}
              onClick={() => onGroupIntoFrame(t.id)}
            />
          );
        })}
      </div>
      <span className="df-act-sep" aria-hidden="true" />
      <button
        type="button"
        className="df-multi-btn"
        {...layoutTip}
        onClick={() => onAutoLayoutBatch(ids)}
      >
        <LayoutGrid size={13} strokeWidth={1.85} />
      </button>
      {!hasFramesSelected && (
        <>
          <button
            type="button"
            className="df-multi-btn"
            {...alignTip}
            onClick={() => onAlignNodesBatch(ids)}
          >
            <AlignCenterHorizontal size={13} strokeWidth={1.85} />
          </button>
          <button
            type="button"
            className="df-multi-btn"
            {...wrapTip}
            onClick={() => onWrapNodesIntoParent(ids)}
          >
            <FolderPlus size={13} strokeWidth={1.85} />
          </button>
          <button
            type="button"
            className="df-multi-btn"
            {...shapeTip}
            onClick={() => onCycleShapeBatch(ids)}
          >
            <CardShapeGlyph shape="rect" size={13.5} strokeWidth={1.7} />
          </button>
          <button
            type="button"
            className="df-multi-btn"
            {...dueTip}
            onClick={(e) => onOpenDeadlineBatch(ids, e.currentTarget.getBoundingClientRect())}
          >
            <Calendar size={12.5} strokeWidth={1.85} />
          </button>
          {onTransferNodes && (
            <button
              type="button"
              className="df-multi-btn"
              data-testid="multi-act-transfer"
              {...moveTip}
              onClick={() => onTransferNodes(ids)}
            >
              <ArrowRightLeft size={12.5} strokeWidth={1.85} />
            </button>
          )}
        </>
      )}
      <span className="df-act-sep" aria-hidden="true" />
      <button
        type="button"
        className="df-multi-btn del"
        {...delTip}
        onClick={() => onDeleteNodes(ids)}
      >
        <Trash2 size={12.5} strokeWidth={1.85} />
      </button>

      {barTip.tip && (
        <div
          className="df-nab-tip df-tip-above"
          role="tooltip"
          style={{ left: `${barTip.tip.cx}px` }}
        >
          <span>{barTip.tip.label}</span>
          {barTip.tip.kbd && <kbd className="df-nab-kbd">{barTip.tip.kbd}</kbd>}
        </div>
      )}
    </div>
  );
};
