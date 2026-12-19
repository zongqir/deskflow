import React, { useState } from "react";
import {
  ArrowUpRight,
  Check,
  ChevronDown,
  ChevronRight,
  Plus,
  RotateCcw,
  Star,
} from "lucide-react";
import type { CardNode } from "../../shared/types.js";
import type { ResolvedPortalView } from "../domain/portalModel.js";
import type { OutlineRow } from "../domain/mobileOutline.js";
import { computeNestedRadar } from "../domain/layerTree.js";
import { parseIsoDate, resolveCardDeadlineView } from "../../shared/deadline.js";
import { formatCardCreatedAt } from "../../shared/cardMeta.js";
import { isZhLocale } from "../../shared/i18n/index.js";
import { CardEditor } from "../editor/CardEditor.js";
import { snapshotDomRect } from "../hooks/anchorBox.js";
import { useI18n } from "../hooks/useLocale.js";
import { useMobileRowSwipe } from "../hooks/useMobileRowSwipe.js";
import { useDayKey } from "../store/useBoardStore.js";
import { useShowCardTime } from "../store/useBoardPrefsStore.js";
import { useUiTransientStore } from "../store/useUiTransientStore.js";

const MAX_VISUAL_DEPTH = 4;

interface MobileCardItemProps {
  row: OutlineRow;
  isTreeRoot?: boolean;
  isCollapsed?: boolean;
  showAncestorTrail?: boolean;
  isSel: boolean;
  isEdit: boolean;
  editorCommitRef: React.MutableRefObject<(() => void) | null>;
  onCardClick: (node: CardNode) => void;
  onToggleDoneNode: (nodeId: string) => void;
  onToggleCoreNode: (nodeId: string) => void;
  onToggleCollapse?: (nodeId: string) => void;
  onQuickAddChild?: (node: CardNode) => void;
  onCommitEdit: (nodeId: string, html: string) => void;
  onCancelEdit: (nodeId: string) => void;
  onToggleReadCheckbox: (nodeId: string, html: string) => void;
  onEnterSubCanvas: (nodeId: string) => void;
  onOpenDeadline: (node: CardNode, rect: DOMRect) => void;
  onJumpToNode: (nodeId: string) => void;
  portalView?: ResolvedPortalView | null;
  onOpenPortal?: (node: CardNode) => void;
}

const MobileCardItemInner: React.FC<MobileCardItemProps> = ({
  row,
  isTreeRoot = false,
  isCollapsed = false,
  showAncestorTrail = false,
  isSel,
  isEdit,
  editorCommitRef,
  onCardClick,
  onToggleDoneNode,
  onToggleCoreNode,
  onToggleCollapse,
  onQuickAddChild,
  onCommitEdit,
  onCancelEdit,
  onToggleReadCheckbox,
  onEnterSubCanvas,
  onOpenDeadline,
  onJumpToNode,
  portalView = null,
  onOpenPortal,
}) => {
  const { locale, t } = useI18n();
  const { node, depth } = row;
  const dayKey = useDayKey();
  const showCardTime = useShowCardTime();
  const todayDate = parseIsoDate(dayKey) ?? new Date();
  const radar = computeNestedRadar(node.children);
  const dueInfo = resolveCardDeadlineView(node.deadline, node.done, todayDate, locale);
  const createdInfo =
    showCardTime && !dueInfo && !portalView && node.weight !== -1
      ? formatCardCreatedAt(node.createdAt, todayDate, locale)
      : null;
  const isCoreActive = node.weight === 1 && !node.done;
  const canCollapse = Boolean(onToggleCollapse) && row.childCount > 0 && !isEdit;
  const [proseOverflow, setProseOverflow] = useState(false);
  const visualDepth = Math.min(depth, MAX_VISUAL_DEPTH);
  const guideRails = visualDepth > 0 ? row.ancestorHasMore.slice(0, visualDepth - 1) : [];

  const { rowRef, swipeHint, suppressClickRef, bind } = useMobileRowSwipe({
    nodeId: node.id,
    disabled: isEdit,
    onSwipeRight: onToggleDoneNode,
    onSwipeLeft: onToggleCoreNode,
  });

  const hasEyebrow =
    !isEdit && ((showAncestorTrail && row.ancestorTrail.length > 0) || Boolean(row.edgeLabel));

  const rowCls = [
    "df-ml-row",
    isTreeRoot ? "is-tree-root" : "",
    depth > 0 ? "is-branch-child" : "",
    depth === 1 ? "is-depth-1" : "",
    depth >= 2 ? "is-depth-deep" : "",
    `w-${node.weight}`,
    `f-${node.flow}`,
    node.done ? "is-done" : "",
    isSel ? "selected" : "",
    isEdit ? "editing" : "",
  ]
    .filter(Boolean)
    .join(" ");

  const renderStatusDot = () => {
    if (node.done) {
      return (
        <span className="df-ml-dot is-done" aria-hidden="true">
          <Check size={11} strokeWidth={2.7} />
        </span>
      );
    }
    if (node.weight === 1 && node.flow === "none") {
      return <span className="df-ml-dot is-core" aria-hidden="true" />;
    }
    if (node.flow === "active") {
      return <span className="df-ml-dot is-active" aria-hidden="true" />;
    }
    if (node.flow === "fuzzy") {
      return <span className="df-ml-dot is-fuzzy" aria-hidden="true" />;
    }
    if (node.flow === "waiting") {
      return <span className="df-ml-dot is-waiting" aria-hidden="true" />;
    }
    return <span className="df-ml-dot is-plain" aria-hidden="true" />;
  };

  return (
    <div
      className="df-ml-swipe-wrap"
      data-testid="mobile-outline-item"
      data-mobile-card-id={node.id}
      data-depth={String(depth)}
      data-selected={isSel ? "true" : "false"}
      data-weight={String(node.weight)}
      data-flow={node.flow}
      data-done={node.done ? "true" : "false"}
      data-due={node.done ? "done" : (dueInfo?.urgency ?? "none")}
      data-clamped={proseOverflow && !isEdit ? "true" : undefined}
    >
      {(swipeHint === "right" || swipeHint === "right-ready") && (
        <div className={`df-ml-swipe-bg right${swipeHint === "right-ready" ? " ready" : ""}`}>
          {node.done ? <RotateCcw size={13.5} /> : <Check size={14.5} strokeWidth={2.5} />}
          <span>{node.done ? t("mobile.swipeReopen") : t("mobile.swipeDone")}</span>
        </div>
      )}
      {(swipeHint === "left" || swipeHint === "left-ready") && (
        <div className={`df-ml-swipe-bg left${swipeHint === "left-ready" ? " ready" : ""}`}>
          <span>{isCoreActive ? t("mobile.swipeUnsetCore") : t("mobile.swipeSetCore")}</span>
          <Star size={13.5} strokeWidth={2.2} fill={isCoreActive ? "none" : "currentColor"} />
        </div>
      )}

      <div
        ref={rowRef}
        className={rowCls}
        data-testid="mobile-outline-row"
        {...bind()}
        onClick={(e) => {
          e.stopPropagation();
          if (isEdit || suppressClickRef.current) return;
          if (portalView && onOpenPortal) {
            onOpenPortal(node);
            return;
          }
          onCardClick(node);
        }}
      >
        {visualDepth > 0 && (
          <div className="df-ml-guides" aria-hidden="true">
            {guideRails.map((hasMore, idx) => (
              <span key={idx} className={`df-ml-rail${hasMore ? " cont" : ""}`} />
            ))}
            <span
              className={`df-ml-rail current${row.isLastChild ? " last" : ""}${row.edgeDashed ? " dashed" : ""}`}
            />
          </div>
        )}

        <div className="df-ml-row-inner">
          {hasEyebrow && (
            <div className="df-ml-eyebrow-row">
              {showAncestorTrail && row.ancestorTrail.length > 0 && (
                <div className="df-ml-trail-eyebrow">{row.ancestorTrail.join(" › ")}</div>
              )}
              {row.edgeLabel && <div className="df-ml-edge-tag">{row.edgeLabel}</div>}
            </div>
          )}

          <div className="df-ml-main-row">
            {!isEdit && (
              <div className="df-ml-lead">
                {canCollapse ? (
                  <button
                    type="button"
                    className={`df-ml-collapse-btn${isCollapsed ? " is-folded" : ""}`}
                    data-testid="mobile-collapse-btn"
                    aria-expanded={!isCollapsed}
                    aria-label={isCollapsed ? t("mobile.expandBranch") : t("mobile.collapseBranch")}
                    onClick={(e) => {
                      e.stopPropagation();
                      onToggleCollapse?.(node.id);
                    }}
                  >
                    <ChevronDown size={13.5} strokeWidth={2.1} />
                  </button>
                ) : (
                  renderStatusDot()
                )}
              </div>
            )}

            <div className="df-ml-content">
              {portalView && !isEdit ? (
                <div className="df-ml-portal" data-testid="mobile-portal-row">
                  <div className="df-ml-portal-main">
                    <span className="df-ml-portal-title">{portalView.title}</span>
                    <span className="df-ml-portal-sub">
                      {portalView.status === "trashed"
                        ? t("mobile.portalInTrash")
                        : portalView.status === "missing"
                          ? t("mobile.portalRemoved")
                          : portalView.status === "archived"
                            ? t("mobile.portalArchived")
                            : portalView.kind === "card"
                              ? portalView.boardName || t("portal.crossBoardCard")
                              : t("common.itemCount", { count: portalView.totalCount })}
                    </span>
                  </div>
                  <button
                    type="button"
                    className="df-ml-portal-jump"
                    aria-label={t("portal.openTip")}
                    onClick={(e) => {
                      e.stopPropagation();
                      onOpenPortal?.(node);
                    }}
                  >
                    <ArrowUpRight size={13.5} strokeWidth={2.2} />
                  </button>
                </div>
              ) : (
                <div className="df-ml-prose-wrap">
                  <CardEditor
                    html={node.html}
                    editing={isEdit}
                    clamp={!isEdit}
                    layoutKey={`${node.weight}:${depth}`}
                    onOverflowChange={setProseOverflow}
                    commitRef={isEdit ? editorCommitRef : undefined}
                    onCommit={(html) => onCommitEdit(node.id, html)}
                    onCancel={() => onCancelEdit(node.id)}
                    onTabBranch={(html) => onCommitEdit(node.id, html)}
                    onToggleReadCheckbox={(html) => onToggleReadCheckbox(node.id, html)}
                  />
                </div>
              )}

              {!isEdit && proseOverflow && (
                <button
                  type="button"
                  className="df-ml-read-more"
                  data-testid="mobile-read-more"
                  aria-label={t("node.expandFullTextAria")}
                  onClick={(e) => {
                    e.stopPropagation();
                    const rect = (rowRef.current ?? e.currentTarget).getBoundingClientRect();
                    useUiTransientStore.getState().openCardReader(node.id, snapshotDomRect(rect));
                  }}
                >
                  <ChevronDown size={12} strokeWidth={2.2} aria-hidden="true" />
                  <span>{t("node.fullText")}</span>
                </button>
              )}

              {!isEdit && row.extraUpstream.length > 0 && !node.done && (
                <div className="df-ml-meta">
                  <button
                    type="button"
                    className="df-ml-ref"
                    onClick={(e) => {
                      e.stopPropagation();
                      onJumpToNode(row.extraUpstream[0].id);
                    }}
                  >
                    ↗{" "}
                    {row.extraUpstream[0].label
                      ? `${row.extraUpstream[0].label}${isZhLocale(locale) ? "：" : ": "}`
                      : t("mobile.alsoLinkedFrom")}
                    {row.extraUpstream[0].title}
                    {row.extraUpstream.length > 1 ? ` +${row.extraUpstream.length - 1}` : ""}
                  </button>
                </div>
              )}

              {isEdit && (
                <div className="df-ml-edit-bar" onClick={(e) => e.stopPropagation()}>
                  <button
                    type="button"
                    className="df-ml-edit-btn primary"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => {
                      if (editorCommitRef.current) {
                        editorCommitRef.current();
                      } else {
                        (document.activeElement as HTMLElement | null)?.blur();
                      }
                    }}
                  >
                    <Check size={13} strokeWidth={2.3} />
                    <span>{t("common.done")}</span>
                  </button>
                  <button
                    type="button"
                    className="df-ml-edit-btn"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => onCancelEdit(node.id)}
                  >
                    {t("common.cancel")}
                  </button>
                </div>
              )}
            </div>

            {!isEdit && (
              <div className="df-ml-tail">
                {canCollapse && (node.done || node.flow !== "none" || node.weight === 1) && (
                  <span className="df-ml-tail-dot">{renderStatusDot()}</span>
                )}

                {dueInfo ? (
                  <button
                    type="button"
                    className={`df-ml-due ${dueInfo.urgency}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      onOpenDeadline(node, e.currentTarget.getBoundingClientRect());
                    }}
                  >
                    {dueInfo.text}
                  </button>
                ) : createdInfo ? (
                  <span
                    className="df-ml-created"
                    data-testid="mobile-created-at"
                    title={t("time.createdAt", { time: createdInfo.fullText })}
                  >
                    {createdInfo.shortText}
                  </span>
                ) : null}

                {canCollapse && isCollapsed && (
                  <span className="df-ml-count-hint">+{row.descendantCount}</span>
                )}

                {isTreeRoot && onQuickAddChild && (
                  <button
                    type="button"
                    className="df-ml-add-child"
                    data-testid="mobile-root-add-child"
                    title={t("mobile.addUnderBranch", { title: node.title || t("common.thisBranch") })}
                    aria-label={t("mobile.addUnderBranch", { title: node.title || t("common.thisBranch") })}
                    onClick={(e) => {
                      e.stopPropagation();
                      onQuickAddChild(node);
                    }}
                  >
                    <Plus size={14} strokeWidth={2} />
                  </button>
                )}

                {radar.total > 0 && (
                  <button
                    type="button"
                    className="df-ml-sub-link"
                    data-testid="mobile-subcanvas-btn"
                    title={t("mobile.enterSubCanvas")}
                    aria-label={t("mobile.enterSubCanvasCount", { count: radar.total })}
                    onClick={(e) => {
                      e.stopPropagation();
                      onEnterSubCanvas(node.id);
                    }}
                  >
                    {radar.urgent > 0 && <span className="df-radar-dot urgent" />}
                    {radar.core > 0 && <span className="df-radar-dot core" />}
                    {radar.fuzzy > 0 && <span className="df-radar-dot fuzzy" />}
                    <span className="df-ml-sub-num">{radar.total}</span>
                    <ChevronRight size={13.5} strokeWidth={2} />
                  </button>
                )}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};

export const MobileCardItem = React.memo(MobileCardItemInner);
