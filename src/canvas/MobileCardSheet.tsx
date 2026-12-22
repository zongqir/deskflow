import React, { useEffect, useState } from "react";
import {
  ArrowRightLeft,
  Calendar,
  Check,
  Edit3,
  Focus,
  FoldHorizontal,
  GitBranchPlus,
  Layers,
  LocateFixed,
  MoreHorizontal,
  Plus,
  Trash2,
  UnfoldHorizontal,
} from "lucide-react";
import { getMobileOrbSpecs } from "../../shared/orbSpecs.js";
import { resolveCardDeadlineView } from "../../shared/deadline.js";
import { useI18n } from "../hooks/useLocale.js";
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
  canFold?: boolean;
  branchFolded?: boolean;
  isLost?: boolean;
  spotlightNodeId: string | null;
  attachedOrbs?: Set<OrbKind>;
  onClickOrb?: (kind: OrbKind) => void;
  onStartEdit: (id: string) => void;
  onCancelEdit: (id: string) => void;
  onSpawnEditingChild: () => void;
  onEnterSubCanvas: (id: string) => void;
  onToggleSpotlight: (id: string) => void;
  onToggleFold?: (id: string) => void;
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
  canFold = false,
  branchFolded = false,
  isLost = false,
  spotlightNodeId,
  attachedOrbs = EMPTY_ORBS,
  onClickOrb,
  onStartEdit,
  onCancelEdit,
  onSpawnEditingChild,
  onEnterSubCanvas,
  onToggleSpotlight,
  onToggleFold,
  onOpenDeadline,
  onCycleShape,
  onTransferNode,
  onDeleteNode,
  onCreateAtCenter,
  onToggleZoom,
}) => {
  const { locale, t } = useI18n();
  const mobileOrbSpecs = getMobileOrbSpecs(locale);
  const trayPresence = useAnimatedValue(!editingId ? selectedNode : null, 110);
  const [moreOpen, setMoreOpen] = useState(false);
  const activeNodeId = trayPresence.value?.id ?? null;

  useEffect(() => {
    setMoreOpen(false);
  }, [activeNodeId, editingId]);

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
          <span>{t("common.done")}</span>
        </button>
        <button
          type="button"
          className="df-m-act"
          data-testid="mobile-canvas-edit-branch"
          onMouseDown={(e) => e.preventDefault()}
          onClick={onSpawnEditingChild}
        >
          <GitBranchPlus size={13.5} strokeWidth={2} />
          <span>{t("mobile.sheetBranch")}</span>
        </button>
        <button
          type="button"
          className="df-m-act ghost"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => onCancelEdit(editingId)}
        >
          <span>{t("common.cancel")}</span>
        </button>
      </div>
    );
  }

  const activeNode = trayPresence.value;
  if (activeNode) {
    const shape = activeNode.shape ?? "rect";
    const radar = computeNestedRadar(activeNode.children);
    const dueInfo = resolveCardDeadlineView(activeNode.deadline, activeNode.done, undefined, locale);
    const spotlightActive = spotlightNodeId === activeNode.id;

    return (
      <div
        className={`df-presence${trayPresence.exiting ? " is-exiting" : ""}`}
        aria-hidden={trayPresence.exiting || undefined}
      >
        <div
          className="df-msel-wrap"
          onPointerDown={(e) => e.stopPropagation()}
          onDoubleClick={(e) => e.stopPropagation()}
          onClick={(e) => e.stopPropagation()}
        >
          {moreOpen && !trayPresence.exiting && (
            <div
              className="df-msel-more-menu"
              data-testid="mcanvas-more-menu"
              role="menu"
              aria-label={t("mobile.sheetMore")}
            >
              <button
                type="button"
                role="menuitem"
                className="df-msel-more-item"
                data-testid="mcanvas-shape"
                onClick={() => {
                  hapticTap(7);
                  setMoreOpen(false);
                  onCycleShape(activeNode.id);
                }}
              >
                <CardShapeGlyph shape={shape} size={15} strokeWidth={1.75} />
                <span>{t("mobile.sheetToggleShape")}</span>
              </button>
              {onTransferNode && (
                <button
                  type="button"
                  role="menuitem"
                  className="df-msel-more-item"
                  data-testid="mcanvas-transfer"
                  onClick={() => {
                    hapticTap(7);
                    setMoreOpen(false);
                    onTransferNode(activeNode.id);
                  }}
                >
                  <ArrowRightLeft size={14.5} strokeWidth={1.9} />
                  <span>{t("multi.move")}</span>
                </button>
              )}
              <div className="df-msel-more-sep" />
              <button
                type="button"
                role="menuitem"
                className="df-msel-more-item danger"
                data-testid="mcanvas-delete"
                onClick={() => {
                  hapticTap(12);
                  setMoreOpen(false);
                  onDeleteNode(activeNode.id);
                }}
              >
                <Trash2 size={14.5} strokeWidth={1.9} />
                <span>{t("mobile.sheetDeleteCard")}</span>
              </button>
            </div>
          )}
          <div
            className="df-msel-tray"
            data-testid="mobile-canvas-bar"
            role="region"
            aria-label={t("node.actionsAria")}
          >
            <div className="df-msel-actions">
              <button
                type="button"
                className="df-msel-act primary"
                data-testid="mcanvas-edit"
                onClick={() => {
                  setMoreOpen(false);
                  onStartEdit(activeNode.id);
                }}
              >
                <Edit3 size={13.5} strokeWidth={2} />
                <span>{t("common.edit")}</span>
              </button>

              <button
                type="button"
                className="df-msel-act"
                data-testid="mcanvas-subcanvas"
                onClick={() => {
                  hapticTap(7);
                  setMoreOpen(false);
                  onEnterSubCanvas(activeNode.id);
                }}
              >
                <Layers size={13.5} strokeWidth={1.95} />
                <span>{radar.total > 0 ? t("mobile.sheetSubCount", { count: radar.total }) : t("mobile.sheetSub")}</span>
              </button>

              <button
                type="button"
                className={`df-msel-act df-msel-act-due${dueInfo && (dueInfo.urgency === "urgent" || dueInfo.urgency === "overdue") ? " urgent" : ""}`}
                data-testid="mcanvas-deadline"
                onClick={(e) => {
                  hapticTap(7);
                  setMoreOpen(false);
                  onOpenDeadline(activeNode, e.currentTarget.getBoundingClientRect());
                }}
              >
                <Calendar size={13.5} strokeWidth={1.95} />
                <span className="df-msel-act-lbl">{dueInfo ? dueInfo.text : t("mobile.sheetDue")}</span>
              </button>

              <div className="df-msel-end">
                {(canFold || branchFolded) && onToggleFold && (
                  <button
                    type="button"
                    className={`df-msel-ico${branchFolded ? " is-active" : ""}`}
                    data-testid="mcanvas-fold"
                    aria-label={branchFolded ? t("mobile.sheetUnfold") : t("mobile.sheetFold")}
                    aria-pressed={branchFolded}
                    onClick={() => {
                      hapticTap(7);
                      setMoreOpen(false);
                      onToggleFold(activeNode.id);
                    }}
                  >
                    {branchFolded ? (
                      <UnfoldHorizontal size={15} strokeWidth={1.9} />
                    ) : (
                      <FoldHorizontal size={15} strokeWidth={1.9} />
                    )}
                  </button>
                )}
                {hasEdges && (
                  <button
                    type="button"
                    className={`df-msel-ico${spotlightActive ? " is-active" : ""}`}
                    data-testid="mcanvas-spotlight"
                    aria-label={t("node.causalFocus")}
                    aria-pressed={spotlightActive}
                    onClick={() => {
                      hapticTap(7);
                      setMoreOpen(false);
                      onToggleSpotlight(activeNode.id);
                    }}
                  >
                    <Focus size={15} strokeWidth={1.9} />
                  </button>
                )}
                <button
                  type="button"
                  className={`df-msel-ico${moreOpen ? " is-active" : ""}`}
                  data-testid="mcanvas-more"
                  aria-label={t("mobile.sheetMore")}
                  aria-haspopup="menu"
                  aria-expanded={moreOpen}
                  onClick={() => {
                    hapticTap(7);
                    setMoreOpen((v) => !v);
                  }}
                >
                  <MoreHorizontal size={16} strokeWidth={2} />
                </button>
              </div>
            </div>

            <div className="df-msel-orbs">
              {mobileOrbSpecs.map((spec) => {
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
                        setMoreOpen(false);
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
          title={t("mobile.sheetFitToggle")}
          onPointerDown={(e) => e.stopPropagation()}
          onDoubleClick={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation();
            hapticTap(7);
            onToggleZoom();
          }}
        >
          <LocateFixed size={13} strokeWidth={2} />
          <span>{t("mobile.sheetReset")}</span>
          <span className="df-mz-sep" aria-hidden="true">·</span>
          <span data-testid="mobile-zoom-pct">{Math.round(scale * 100)}%</span>
        </button>
      )}
      <button
        type="button"
        className="df-mobile-fab"
        data-testid="mobile-canvas-fab"
        aria-label={t("mobile.sheetAddCard")}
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
