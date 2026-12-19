import React from "react";
import { ArrowRightLeft, Calendar, Edit3, GitBranchPlus, Layers, Trash2, X } from "lucide-react";
import type { CardNode, OrbKind } from "../../shared/types.js";
import { getMobileOrbSpecs } from "../../shared/orbSpecs.js";
import { computeNestedRadar } from "../domain/layerTree.js";
import { resolveCardDeadlineView } from "../../shared/deadline.js";
import { useI18n } from "../hooks/useLocale.js";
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
  const { locale, t } = useI18n();
  const radar = computeNestedRadar(node.children);
  const dueInfo = resolveCardDeadlineView(node.deadline, node.done, undefined, locale);
  const orbSpecs = getMobileOrbSpecs(locale);

  return (
    <div
      className="df-msel-tray"
      data-testid="mobile-selection-bar"
      role="region"
      aria-label={t("node.actionsAria")}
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
          <span>{t("common.edit")}</span>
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
          <span>{t("mobile.sheetBranch")}</span>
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
          <span>{radar.total > 0 ? t("mobile.sheetSubCount", { count: radar.total }) : t("mobile.sheetSub")}</span>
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
          <span>{dueInfo ? dueInfo.text : t("mobile.sheetDue")}</span>
        </button>

        <div className="df-msel-end">
          {onTransferNode && (
            <button
              type="button"
              className="df-msel-ico"
              data-testid="msel-transfer"
              title={t("multi.move")}
              aria-label={t("multi.move")}
              onClick={() => onTransferNode(node.id)}
            >
              <ArrowRightLeft size={14} strokeWidth={1.9} />
            </button>
          )}
          <button
            type="button"
            className="df-msel-ico danger"
            data-testid="msel-delete"
            aria-label={t("mobile.sheetDeleteCard")}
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
            aria-label={t("mobile.sheetDeselect")}
            onClick={onClose}
          >
            <X size={15} strokeWidth={2} />
          </button>
        </div>
      </div>

      <div className="df-msel-orbs">
        {orbSpecs.map((spec) => {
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
