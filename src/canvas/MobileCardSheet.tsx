import React from "react";
import {
  ArrowRightLeft,
  Calendar,
  Check,
  Edit3,
  Focus,
  GitBranchPlus,
  Layers,
  LocateFixed,
  Plus,
  Trash2,
} from "lucide-react";
import { MOBILE_ORB_SPECS } from "../../shared/orbSpecs.js";
import { resolveCardDeadlineView } from "../../shared/deadline.js";
import type { CardNode, OrbKind } from "../../shared/types.js";
import { computeNestedRadar } from "../domain/layerTree.js";
import { useAnimatedValue } from "../hooks/useAnimatedMount.js";
import { hapticTap } from "../hooks/useMobileRowSwipe.js";
import { CardShapeGlyph } from "../components/CardShapeGlyph.js";
import { OrbIcon } from "../components/OrbIcon.js";

const EMPTY_ORBS = new Set<OrbKind>();

interface MobileCardSheetProps {
  selectedNode: CardNode | null;
  editingId: string | null;
  showFab: boolean;
  scale: number;
  hasNodes: boolean;
  hasEdges?: boolean;
  isLost?: boolean;
  spotlightNodeId: string | null;
  attachedOrbs?: Set<OrbKind>;
  onClickOrb?: (kind: OrbKind) => void;
  onStartEdit: (id: string) => void;
  onCancelEdit: (id: string) => void;
  onSpawnEditingChild: () => void;
  onEnterSubCanvas: (id: string) => void;
  onToggleSpotlight: (id: string) => void;
  onOpenDeadline: (node: CardNode, rect: DOMRect) => void;
  onCycleShape: (id: string) => void;
  onTransferNode?: (id: string) => void;
  onDeleteNode: (id: string) => void;
  onCreateAtCenter: () => void;
  onToggleZoom: () => void;
}

export const MobileCardSheet: React.FC<MobileCardSheetProps> = ({
  selectedNode,
  editingId,
  showFab,
  scale,
  hasNodes,
  hasEdges = false,
  isLost = false,
  spotlightNodeId,
  attachedOrbs = EMPTY_ORBS,
  onClickOrb,
  onStartEdit,
  onCancelEdit,
  onSpawnEditingChild,
  onEnterSubCanvas,
  onToggleSpotlight,
  onOpenDeadline,
  onCycleShape,
  onTransferNode,
  onDeleteNode,
  onCreateAtCenter,
  onToggleZoom,
}) => {
  const trayPresence = useAnimatedValue(!editingId ? selectedNode : null, 110);

  if (editingId) {
    return (
      <div
        className="df-m-canvas-bar is-editing"
        data-testid="mobile-canvas-edit-bar"
        onPointerDown={(e) => e.stopPropagation()}
        onDoubleClick={(e) => e.stopPropagation()}
      >
        <button
          type="button"
          className="df-m-act primary"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => (document.activeElement as HTMLElement | null)?.blur()}
        >
          <Check size={13.5} strokeWidth={2.3} />
          <span>完成</span>
        </button>
        <button
          type="button"
          className="df-m-act"
          data-testid="mobile-canvas-edit-branch"
          onMouseDown={(e) => e.preventDefault()}
          onClick={onSpawnEditingChild}
        >
          <GitBranchPlus size={13.5} strokeWidth={2} />
          <span>生子</span>
        </button>
        <button
          type="button"
          className="df-m-act ghost"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => onCancelEdit(editingId)}
        >
          <span>取消</span>
        </button>
      </div>
    );
  }

  const activeNode = trayPresence.value;
  if (activeNode) {
    const shape = activeNode.shape ?? "rect";
    const radar = computeNestedRadar(activeNode.children);
    const dueInfo = resolveCardDeadlineView(activeNode.deadline, activeNode.done);
    const spotlightActive = spotlightNodeId === activeNode.id;

    return (
      <div
        className={`df-presence${trayPresence.exiting ? " is-exiting" : ""}`}
        aria-hidden={trayPresence.exiting || undefined}
      >
        <div
          className="df-msel-tray"
          data-testid="mobile-canvas-bar"
          role="region"
          aria-label="当前选中卡片操作"
          onPointerDown={(e) => e.stopPropagation()}
          onDoubleClick={(e) => e.stopPropagation()}
          onClick={(e) => e.stopPropagation()}
        >
          <div className="df-msel-actions">
            <button
              type="button"
              className="df-msel-act primary"
              data-testid="mcanvas-edit"
              onClick={() => onStartEdit(activeNode.id)}
            >
              <Edit3 size={13.5} strokeWidth={2} />
              <span>编辑</span>
            </button>

            <button
              type="button"
              className="df-msel-act"
              data-testid="mcanvas-subcanvas"
              onClick={() => {
                hapticTap(7);
                onEnterSubCanvas(activeNode.id);
              }}
            >
              <Layers size={13.5} strokeWidth={1.95} />
              <span>{radar.total > 0 ? `子空间 ${radar.total}` : "子空间"}</span>
            </button>

            <button
              type="button"
              className={`df-msel-act${dueInfo && (dueInfo.urgency === "urgent" || dueInfo.urgency === "overdue") ? " urgent" : ""}`}
              data-testid="mcanvas-deadline"
              onClick={(e) => {
                hapticTap(7);
                onOpenDeadline(activeNode, e.currentTarget.getBoundingClientRect());
              }}
            >
              <Calendar size={13.5} strokeWidth={1.95} />
              <span>{dueInfo ? dueInfo.text : "截止"}</span>
            </button>

            <div className="df-msel-end">
              {hasEdges && (
                <button
                  type="button"
                  className={`df-msel-ico${spotlightActive ? " is-active" : ""}`}
                  data-testid="mcanvas-spotlight"
                  aria-label="因果聚焦"
                  aria-pressed={spotlightActive}
                  onClick={() => {
                    hapticTap(7);
                    onToggleSpotlight(activeNode.id);
                  }}
                >
                  <Focus size={15} strokeWidth={1.9} />
                </button>
              )}
              <button
                type="button"
                className="df-msel-ico"
                data-testid="mcanvas-shape"
                aria-label="切换卡片形态"
                onClick={() => {
                  hapticTap(7);
                  onCycleShape(activeNode.id);
                }}
              >
                <CardShapeGlyph shape={shape} size={15} strokeWidth={1.75} />
              </button>
              {onTransferNode && (
                <button
                  type="button"
                  className="df-msel-ico"
                  data-testid="mcanvas-transfer"
                  aria-label="移至其他盘"
                  onClick={() => {
                    hapticTap(7);
                    onTransferNode(activeNode.id);
                  }}
                >
                  <ArrowRightLeft size={14.5} strokeWidth={1.9} />
                </button>
              )}
              <button
                type="button"
                className="df-msel-ico danger"
                data-testid="mcanvas-delete"
                aria-label="删除卡片"
                onClick={() => {
                  hapticTap(12);
                  onDeleteNode(activeNode.id);
                }}
              >
                <Trash2 size={14.5} strokeWidth={1.9} />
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
                      onClickOrb?.(spec.kind);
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
      </div>
    );
  }

  if (!showFab) return null;

  return (
    <>
      {hasNodes && (
        <button
          type="button"
          className={`df-mobile-zoom-pill${isLost ? " is-lost" : ""}`}
          data-testid="mobile-canvas-zoom-btn"
          data-lost={isLost ? "1" : "0"}
          title="一键复位居中 / 切换适读缩放"
          onPointerDown={(e) => e.stopPropagation()}
          onDoubleClick={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation();
            hapticTap(7);
            onToggleZoom();
          }}
        >
          <LocateFixed size={13} strokeWidth={2} />
          <span>复位</span>
          <span className="df-mz-sep" aria-hidden="true">·</span>
          <span data-testid="mobile-zoom-pct">{Math.round(scale * 100)}%</span>
        </button>
      )}
      <button
        type="button"
        className="df-mobile-fab"
        data-testid="mobile-canvas-fab"
        aria-label="新增卡片"
        onPointerDown={(e) => e.stopPropagation()}
        onDoubleClick={(e) => e.stopPropagation()}
        onClick={(e) => {
          e.stopPropagation();
          hapticTap(9);
          onCreateAtCenter();
        }}
      >
        <Plus size={20} strokeWidth={2.2} />
      </button>
    </>
  );
};
