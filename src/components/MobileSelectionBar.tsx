import React from "react";
import { ArrowRightLeft, Calendar, Edit3, GitBranchPlus, Layers, Trash2, X } from "lucide-react";
import type { CardNode, OrbKind } from "../../shared/types.js";
import { MOBILE_ORB_SPECS } from "../../shared/orbSpecs.js";
import { computeNestedRadar } from "../domain/layerTree.js";
import { resolveCardDeadlineView } from "../../shared/deadline.js";
import { hapticTap } from "../hooks/useMobileRowSwipe.js";
import { OrbIcon } from "./OrbIcon.js";

interface MobileSelectionBarProps {
  node: CardNode;
  attachedOrbs: Set<OrbKind>;
  onClickOrb: (kind: OrbKind) => void;
  onStartEdit: (nodeId: string) => void;
  onAddChildUnder: (node: CardNode) => void;
  onEnterSubCanvas: (nodeId: string) => void;
  onOpenDeadline: (node: CardNode, rect: DOMRect) => void;
  onTransferNode?: (nodeId: string) => void;
  onDeleteNode: (nodeId: string) => void;
  onClose: () => void;
}

export const MobileSelectionBar: React.FC<MobileSelectionBarProps> = ({
  node,
  attachedOrbs,
  onClickOrb,
  onStartEdit,
  onAddChildUnder,
  onEnterSubCanvas,
  onOpenDeadline,
  onTransferNode,
  onDeleteNode,
  onClose,
}) => {
  const radar = computeNestedRadar(node.children);
  const dueInfo = resolveCardDeadlineView(node.deadline, node.done);

  return (
    <div
      className="df-msel-tray"
      data-testid="mobile-selection-bar"
      role="region"
      aria-label="当前选中卡片操作"
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
    >
      <div className="df-msel-actions">
        <button
          type="button"
          className="df-msel-act primary"
          data-testid="msel-edit"
          onClick={() => onStartEdit(node.id)}
        >
          <Edit3 size={13.5} strokeWidth={2} />
          <span>编辑</span>
        </button>

        <button
          type="button"
          className="df-msel-act"
          data-testid="msel-branch"
          onClick={() => {
            hapticTap(7);
            onAddChildUnder(node);
          }}
        >
          <GitBranchPlus size={13.5} strokeWidth={1.95} />
          <span>分支</span>
        </button>

        <button
          type="button"
          className="df-msel-act"
          data-testid="msel-subcanvas"
          onClick={() => {
            hapticTap(7);
            onEnterSubCanvas(node.id);
          }}
        >
          <Layers size={13.5} strokeWidth={1.95} />
          <span>{radar.total > 0 ? `子空间 ${radar.total}` : "子空间"}</span>
        </button>

        <button
          type="button"
          className={`df-msel-act${dueInfo && (dueInfo.urgency === "urgent" || dueInfo.urgency === "overdue") ? " urgent" : ""}`}
          data-testid="msel-deadline"
          onClick={(e) => {
            hapticTap(7);
            onOpenDeadline(node, e.currentTarget.getBoundingClientRect());
          }}
        >
          <Calendar size={13.5} strokeWidth={1.95} />
          <span>{dueInfo ? dueInfo.text : "截止"}</span>
        </button>

        <div className="df-msel-end">
          {onTransferNode && (
            <button
              type="button"
              className="df-msel-ico"
              data-testid="msel-transfer"
              title="移至其他盘"
              aria-label="移至其他盘"
              onClick={() => onTransferNode(node.id)}
            >
              <ArrowRightLeft size={14} strokeWidth={1.9} />
            </button>
          )}
          <button
            type="button"
            className="df-msel-ico danger"
            data-testid="msel-delete"
            aria-label="删除卡片"
            onClick={() => {
              hapticTap(12);
              onDeleteNode(node.id);
            }}
          >
            <Trash2 size={14.5} strokeWidth={1.9} />
          </button>
          <button
            type="button"
            className="df-msel-ico"
            data-testid="msel-close"
            aria-label="取消选中"
            onClick={onClose}
          >
            <X size={15} strokeWidth={2} />
          </button>
        </div>
      </div>

      <div className="df-msel-orbs">
        {MOBILE_ORB_SPECS.map((spec) => {
          const isAttached = attachedOrbs.has(spec.kind);
          return (
            <React.Fragment key={spec.kind}>
              {spec.dividerBefore && <div className="df-msel-orb-sep" />}
              <button
                type="button"
                data-testid={`msel-orb-${spec.kind}`}
                data-attached={isAttached ? "true" : "false"}
                aria-pressed={isAttached}
                className={`df-msel-orb${isAttached ? " attached" : ""}`}
                onClick={() => {
                  hapticTap(spec.kind === "core" || spec.kind === "done" ? 12 : 7);
                  onClickOrb(spec.kind);
                }}
              >
                <span className={`df-tok df-tok-${spec.kind}`}>
                  <OrbIcon kind={spec.kind} active={isAttached} size={14} />
                </span>
                <span className="df-msel-orb-lbl">{spec.shortLabel}</span>
              </button>
            </React.Fragment>
          );
        })}
      </div>
    </div>
  );
};
