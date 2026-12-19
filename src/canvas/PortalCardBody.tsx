import React from "react";
import { Archive, ArrowUpRight, Check, Link2, Link2Off, RotateCcw, Trash2, Unlink } from "lucide-react";
import type { CardNode } from "../../shared/types.js";
import type { ResolvedPortalView } from "../domain/index.js";
import type { SingleBarLayout } from "./canvasGeometry.js";
import { useI18n } from "../hooks/useLocale.js";

export const NodeOpticalGlyph: React.FC<{ node: CardNode; decorative?: boolean }> = ({
  node,
  decorative = false,
}) => {
  const { t } = useI18n();
  if (node.done) {
    return (
      <span className="df-glyph df-glyph-done" aria-label={decorative ? undefined : t("orb.done.label")}>
        <Check size={10.5} strokeWidth={2.8} aria-hidden="true" />
      </span>
    );
  }
  if (node.flow === "active") return <span className="df-glyph df-glyph-active" aria-label={decorative ? undefined : t("orb.active.short")} />;
  if (node.flow === "fuzzy") return <span className="df-glyph df-glyph-fuzzy" aria-label={decorative ? undefined : t("orb.fuzzy.short")} />;
  if (node.flow === "waiting") return <span className="df-glyph df-glyph-waiting" aria-label={decorative ? undefined : t("orb.waiting.short")} />;
  if (node.weight === 1) return <span className="df-glyph df-glyph-core" aria-label={decorative ? undefined : t("orb.core.short")} />;
  return null;
};

export interface PortalActionBarProps {
  barRef: React.RefObject<HTMLDivElement | null>;
  node: CardNode;
  layout: SingleBarLayout;
  portalView: ResolvedPortalView | null;
  onOpenPortal?: (node: CardNode) => void;
  onRebindPortal?: (nodeId: string) => void;
  onConvertPortalToCard?: (nodeId: string) => void;
  onRestorePortalTrash?: (trashId: string, nodeId: string) => void;
  onDelete: (nodeId: string) => void;
}

export const PortalActionBar: React.FC<PortalActionBarProps> = ({
  barRef,
  node,
  layout,
  portalView,
  onOpenPortal,
  onRebindPortal,
  onConvertPortalToCard,
  onRestorePortalTrash,
  onDelete,
}) => {
  const { t } = useI18n();
  const canJump = portalView && (portalView.status === "live" || portalView.status === "archived");
  const canRestore = portalView?.status === "trashed" && Boolean(portalView.trashId);
  return (
    <div
      ref={barRef}
      className="df-node-bar"
      data-testid="node-action-bar"
      data-placement={layout.placement}
      style={{
        left: `${layout.x}px`,
        top: `${layout.y}px`,
        visibility: layout.visible ? "visible" : "hidden",
        pointerEvents: layout.visible ? "auto" : "none",
      }}
      onPointerDown={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
    >
      {canJump && onOpenPortal && (
        <button type="button" className="df-nab-btn" data-testid="portal-act-open" title={t("portal.openTip")} aria-label={t("portal.openTip")} onClick={() => onOpenPortal(node)}>
          <ArrowUpRight size={14} strokeWidth={1.75} />
        </button>
      )}
      {canRestore && onRestorePortalTrash && portalView?.trashId && (
        <button type="button" className="df-nab-btn" data-testid="portal-act-restore" title={t("portal.restoreTip")} aria-label={t("portal.restoreTip")} onClick={() => onRestorePortalTrash(portalView.trashId!, node.id)}>
          <RotateCcw size={14} strokeWidth={1.75} />
        </button>
      )}
      {onRebindPortal && (
        <button type="button" className="df-nab-btn" data-testid="portal-act-rebind" title={t("portal.rebindTip")} aria-label={t("portal.rebindTip")} onClick={() => onRebindPortal(node.id)}>
          <Link2 size={14} strokeWidth={1.75} />
        </button>
      )}
      {onConvertPortalToCard && (
        <button type="button" className="df-nab-btn" data-testid="portal-act-convert" title={t("portal.convertTip")} aria-label={t("portal.convertTip")} onClick={() => onConvertPortalToCard(node.id)}>
          <Unlink size={14} strokeWidth={1.75} />
        </button>
      )}
      <button type="button" className="df-nab-btn" data-testid="node-act-delete" title={t("portal.removeTip")} aria-label={t("portal.removeTip")} onClick={() => onDelete(node.id)}>
        <Trash2 size={14} strokeWidth={1.75} />
      </button>
    </div>
  );
};

interface PortalCardBodyProps {
  node: CardNode;
  view: ResolvedPortalView;
  onOpenPortal?: (node: CardNode) => void;
}

export const PortalCardBody: React.FC<PortalCardBodyProps> = ({ node, view, onOpenPortal }) => {
  const { t } = useI18n();
  const isBroken = view.status === "missing" || view.status === "trashed";
  const isArchived = view.status === "archived";
  const isAllDone =
    view.kind === "board"
      ? view.totalCount > 0 && view.doneCount === view.totalCount
      : Boolean(view.cardDone);
  const progressPct =
    view.kind === "board" && view.totalCount > 0
      ? Math.round((view.doneCount / view.totalCount) * 100)
      : 0;
  const hasBoardOptics =
    view.kind === "board" &&
    !isBroken &&
    (view.waitingCount > 0 || view.activeCount > 0 || view.fuzzyCount > 0 || view.coreCount > 0);

  const countText =
    view.status === "trashed"
      ? t("portal.inTrash")
      : view.status === "missing"
        ? t("portal.removed")
        : isArchived
          ? t("common.archived")
          : view.kind === "board"
            ? view.totalCount === 0
              ? t("portal.emptyBoard")
              : view.doneCount > 0
                ? `${view.doneCount}/${view.totalCount}`
                : t("common.itemCount", { count: view.totalCount })
            : view.boardName || "";

  return (
    <div
      className={`df-portal-card${isBroken ? " is-broken" : ""}${isArchived ? " is-archived" : ""}${isAllDone ? " is-all-done" : ""}${view.kind === "card" ? " is-card-ref" : ""}`}
      data-testid="portal-card-body"
      data-portal-kind={view.kind}
      data-portal-status={view.status}
    >
      <div className="df-portal-head">
        <span className="df-portal-head-left">
          {view.kind === "card" && !isBroken ? (
            view.cardDone ? (
              <span className="df-glyph df-glyph-done" aria-hidden="true">
                <Check size={10} strokeWidth={2.8} />
              </span>
            ) : view.cardFlow === "active" ? (
              <span className="df-glyph df-glyph-active" aria-hidden="true" />
            ) : view.cardFlow === "waiting" ? (
              <span className="df-glyph df-glyph-waiting" aria-hidden="true" />
            ) : view.cardFlow === "fuzzy" ? (
              <span className="df-glyph df-glyph-fuzzy" aria-hidden="true" />
            ) : view.cardWeight === 1 ? (
              <span className="df-glyph df-glyph-core df-fo-core" aria-hidden="true" />
            ) : null
          ) : null}
          <span className="df-portal-title">{view.title}</span>
        </span>

        <button
          type="button"
          className="df-portal-jump"
          data-testid="portal-card-jump"
          aria-label={isBroken ? t("portal.brokenAria") : t("portal.goToAria", { title: view.title })}
          title={isBroken ? t("portal.brokenTip") : t("portal.jumpTip")}
          onPointerDown={(e) => {
            if (e.button === 0) e.stopPropagation();
          }}
          onDoubleClick={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation();
            onOpenPortal?.(node);
          }}
        >
          {view.status === "trashed" ? (
            <RotateCcw size={12} strokeWidth={2} aria-hidden="true" />
          ) : view.status === "missing" ? (
            <Link2Off size={12} strokeWidth={2} aria-hidden="true" />
          ) : isArchived ? (
            <Archive size={12} strokeWidth={2} aria-hidden="true" />
          ) : (
            <ArrowUpRight size={13} strokeWidth={2.2} aria-hidden="true" />
          )}
        </button>
      </div>

      <div className="df-portal-meta">
        {hasBoardOptics ? (
          <span className="df-portal-optics">
            {view.waitingCount > 0 && (
              <span className="df-fo-item">
                <span className="df-glyph df-glyph-waiting" />
                <span>{view.waitingCount}</span>
              </span>
            )}
            {view.activeCount > 0 && (
              <span className="df-fo-item">
                <span className="df-glyph df-glyph-active" />
                <span>{view.activeCount}</span>
              </span>
            )}
            {view.fuzzyCount > 0 && (
              <span className="df-fo-item">
                <span className="df-glyph df-glyph-fuzzy" />
                <span>{view.fuzzyCount}</span>
              </span>
            )}
            {view.coreCount > 0 && (
              <span className="df-fo-item">
                <span className="df-glyph df-glyph-core df-fo-core" />
                <span>{view.coreCount}</span>
              </span>
            )}
          </span>
        ) : (
          <span className="df-portal-sub">
            {view.kind === "card"
              ? isBroken
                ? view.status === "trashed"
                  ? t("portal.cardBoardInTrash")
                  : t("portal.cardRemoved")
                : `${view.boardName ?? ""}${view.cardTrail?.length ? ` › ${view.cardTrail.join(" › ")}` : ""}`
              : isBroken
                ? view.status === "trashed"
                  ? t("portal.boardInTrash")
                  : t("portal.boardRemoved")
                : isArchived
                  ? t("portal.archivedBoard")
                  : t("portal.crossBoardPortal")}
          </span>
        )}
        {countText && (
          <span className={`df-portal-count${isAllDone ? " is-done" : ""}${isBroken ? " is-broken" : ""}`}>
            {isAllDone && !isBroken && <Check size={9.5} strokeWidth={2.8} aria-hidden="true" />}
            <span>{countText}</span>
          </span>
        )}
      </div>

      {view.kind === "board" && !isBroken && view.doneCount > 0 && (
        <div className="df-frame-progress-rail df-portal-rail" aria-hidden="true">
          <div className="df-frame-progress-fill" style={{ width: `${progressPct}%` }} />
        </div>
      )}
    </div>
  );
};
