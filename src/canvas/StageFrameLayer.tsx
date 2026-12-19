import React, { useMemo } from "react";
import { Check, ChevronDown, Lock, Unlock, X } from "lucide-react";
import type { CanvasLayer, FrameTint, StageFrame, ViewportState } from "../../shared/types.js";
import { parseIsoDate } from "../../shared/deadline.js";
import {
  buildFrameMap,
  COMPACT_POSTER_MIN_H,
  COMPACT_POSTER_MIN_W,
  computeStageFrameStats,
  formatWorldTransform,
  getFrameDepth,
  isFrameHiddenByAncestor,
  isStageFrameUntitled,
  resolveStageFrameDisplayTitle,
  sortFramesParentFirst,
  STAGE_FRAME_PAD_TOP,
  type FrameRect,
  type StageFrameStats,
} from "../domain/index.js";
import { useDayKey } from "../store/useBoardStore.js";
import { useUiTransientStore } from "../store/useUiTransientStore.js";
import {
  getFrameTintOptions,
  type FrameResizeDir,
  type FrameResizePreview,
} from "./canvasTypes.js";
import { useI18n } from "../hooks/useLocale.js";
import { isImeComposing } from "../utils/ime.js";
import {
  formatStageFrameCount,
  StageFrameOpticsRow,
  StageFramePoster,
} from "./StageFramePoster.js";

interface StageFrameLayerProps {
  layer: CanvasLayer;
  frames: StageFrame[];
  resolvedFrameRects?: ReadonlyMap<string, FrameRect>;
  viewport: ViewportState;
  stageSize?: { w: number; h: number };
  cullingActive?: boolean;
  framesWorldRef?: React.RefObject<HTMLDivElement | null>;
  dimmed: boolean;
  draggingFrameId: string | null;
  resizingFrameId?: string | null;
  dropHoverFrameId?: string | null;
  frameResizePreview: FrameResizePreview | null;
  editingFrameId: string | null;
  frameDraft: string;
  onStartRename: (frame: StageFrame) => void;
  onDraftChange: (val: string) => void;
  onCommitRename: (frameId: string, fallbackTitle: string) => void;
  onCancelRename: () => void;
  onFrameBarDown: (e: React.PointerEvent, frame: StageFrame, allowTapUnfold?: boolean) => void;
  onFrameResizeDown: (e: React.PointerEvent, frame: StageFrame, dir: FrameResizeDir) => void;
  onFitFrameToContent?: (frameId: string) => void;
  onSetFrameTint: (frameId: string, tint: FrameTint) => void;
  onToggleFramePinned?: (frameId: string) => void;
  onToggleFrameCollapsed?: (frameId: string) => void;
  onFocusFrame?: (frameId: string) => void;
  onDeleteFrame: (frameId: string) => void;
}

const StageFrameLayerInner: React.FC<StageFrameLayerProps> = ({
  layer,
  frames,
  resolvedFrameRects,
  viewport,
  stageSize,
  cullingActive = false,
  framesWorldRef,
  dimmed,
  draggingFrameId,
  resizingFrameId,
  dropHoverFrameId,
  frameResizePreview,
  editingFrameId,
  frameDraft,
  onStartRename,
  onDraftChange,
  onCommitRename,
  onCancelRename,
  onFrameBarDown,
  onFrameResizeDown,
  onFitFrameToContent,
  onSetFrameTint,
  onToggleFramePinned,
  onToggleFrameCollapsed,
  onFocusFrame,
  onDeleteFrame,
}) => {
  const { locale, t } = useI18n();
  const tintOptions = getFrameTintOptions(locale);
  const dayKey = useDayKey();
  const selectedFrameIds = useUiTransientStore((s) => s.selectedFrameIds);
  const todayDate = useMemo(() => parseIsoDate(dayKey) ?? new Date(), [dayKey]);
  const sortedFrames = useMemo(() => sortFramesParentFirst(frames), [frames]);
  const frameById = useMemo(() => buildFrameMap(sortedFrames), [sortedFrames]);

  const statsById = useMemo(() => {
    const map = new Map<string, StageFrameStats>();
    for (const f of sortedFrames) {
      map.set(f.id, computeStageFrameStats(layer, f.id, todayDate));
    }
    return map;
  }, [layer, sortedFrames, todayDate]);

  if (sortedFrames.length === 0) return null;

  return (
    <div
      ref={framesWorldRef}
      className="df-world df-frames-world"
      style={{ transform: formatWorldTransform(viewport, false) }}
    >
      {sortedFrames.map((frame) => {
        if (isFrameHiddenByAncestor(frame.id, frameById)) return null;
        const isEditingTitle = editingFrameId === frame.id;
        const curTint: FrameTint = frame.tint ?? "none";
        const resolvedRect = resolvedFrameRects?.get(frame.id);
        const baseX = resolvedRect?.x ?? frame.x;
        const baseY = resolvedRect?.y ?? frame.y;
        const baseW = resolvedRect?.w ?? frame.w;
        const baseH = resolvedRect?.h ?? frame.h;
        const isDragging = draggingFrameId === frame.id;
        const isResizing = resizingFrameId === frame.id;
        const isSelected = selectedFrameIds.has(frame.id);
        if (
          cullingActive &&
          stageSize &&
          stageSize.w > 0 &&
          stageSize.h > 0 &&
          viewport.scale > 0 &&
          !isEditingTitle &&
          !isDragging &&
          !isResizing &&
          !isSelected &&
          dropHoverFrameId !== frame.id
        ) {
          const margin = 480;
          const inv = 1 / viewport.scale;
          const minX = (-margin - viewport.x - stageSize.w / 2) * inv;
          const maxX = (stageSize.w + margin - viewport.x - stageSize.w / 2) * inv;
          const minY = (-margin - viewport.y - stageSize.h / 2) * inv;
          const maxY = (stageSize.h + margin - viewport.y - stageSize.h / 2) * inv;
          if (baseX + baseW < minX || baseX > maxX || baseY + baseH < minY || baseY > maxY) {
            return null;
          }
        }
        const effX = frameResizePreview?.frameId === frame.id ? frameResizePreview.rect.x : baseX;
        let effY = frameResizePreview?.frameId === frame.id ? frameResizePreview.rect.y : baseY;
        const effW = frameResizePreview?.frameId === frame.id ? frameResizePreview.rect.w : baseW;
        let effH = frameResizePreview?.frameId === frame.id ? frameResizePreview.rect.h : baseH;
        const isPinned = Boolean(frame.pinned);
        const isFolded = Boolean(frame.collapsed);
        const isUntitled = isStageFrameUntitled(frame);
        if (isEditingTitle && isUntitled && !isFolded && !frameResizePreview) {
          let memberMinY = Infinity;
          for (const n of layer.nodes) {
            if (n.frameId === frame.id && n.y < memberMinY) memberMinY = n.y;
          }
          for (const cf of sortedFrames) {
            if (cf.parentFrameId !== frame.id) continue;
            const cy = resolvedFrameRects?.get(cf.id)?.y ?? cf.y;
            if (cy < memberMinY) memberMinY = cy;
          }
          if (Number.isFinite(memberMinY)) {
            const desiredTop = Math.round(memberMinY - STAGE_FRAME_PAD_TOP);
            if (effY > desiredTop) {
              const lift = effY - desiredTop;
              effY = desiredTop;
              effH = Math.round(effH + lift);
            }
          }
        }
        const depth = getFrameDepth(frame.id, frameById);
        const stats = statsById.get(frame.id)!;
        const displayTitle = resolveStageFrameDisplayTitle(frame, stats);
        const hasChildFrames = stats.childFrameCount > 0;
        const hasBlocked = stats.waiting > 0 || stats.overdue > 0;
        const isCompactPoster = effW < COMPACT_POSTER_MIN_W || effH < COMPACT_POSTER_MIN_H;
        const showFoldedBody =
          isFolded && !(stats.isEmpty || stats.allDone || (isUntitled && !stats.hasOptics && !hasChildFrames));
        const isCompactFolded = isFolded && !showFoldedBody;
        const progressPct = stats.total > 0 ? Math.round((stats.done / stats.total) * 100) : 0;

        return (
          <div
            key={frame.id}
            data-testid="stage-frame"
            data-frame-id={frame.id}
            data-depth={String(depth)}
            data-has-children={hasChildFrames ? "true" : "false"}
            data-folded={isFolded ? "true" : "false"}
            data-selected={isSelected ? "true" : "false"}
            data-untitled={isUntitled ? "true" : "false"}
            data-editing-title={isEditingTitle ? "true" : undefined}
            data-pinned={isPinned ? "true" : "false"}
            data-all-done={stats.allDone ? "true" : "false"}
            data-has-blocked={hasBlocked ? "true" : "false"}
            data-poster-layout={isCompactPoster ? "compact" : "normal"}
            className={`df-frame tint-${curTint}${depth > 0 ? " is-nested" : ""}${hasChildFrames ? " is-outer-zone" : ""}${isFolded ? " is-folded" : ""}${isCompactFolded ? " is-compact-folded" : ""}${isUntitled ? " is-untitled" : ""}${isEditingTitle ? " is-editing-title" : ""}${isSelected ? " selected" : ""}${stats.allDone ? " is-all-done" : ""}${stats.isEmpty ? " is-empty" : ""}${hasBlocked ? " has-blocked" : ""}${isPinned ? " is-pinned" : ""}${isDragging ? " is-dragging" : ""}${isResizing ? " is-resizing" : ""}${dropHoverFrameId === frame.id ? " is-drop-hover" : ""}`}
            style={{
              left: `${effX}px`,
              top: `${effY}px`,
              width: `${effW}px`,
              height: `${effH}px`,
              opacity: dimmed ? 0.25 : 1,
            }}
            onPointerDown={
              isFolded
                ? (e) => {
                    if (e.target instanceof Element && e.target.closest(".df-frame-poster")) return;
                    onFrameBarDown(e, frame, true);
                  }
                : undefined
            }
          >
            <div
              data-testid="stage-frame-bar"
              className="df-frame-bar"
              onPointerDown={(e) => onFrameBarDown(e, frame, false)}
              onDoubleClick={(e) => {
                e.stopPropagation();
                onStartRename(frame);
              }}
            >
              <div className="df-frame-head">
                {onToggleFrameCollapsed && (
                  <button
                    type="button"
                    data-testid="stage-frame-fold"
                    className={`df-frame-fold${isFolded ? " is-folded" : ""}`}
                    aria-label={isFolded ? t("frame.expand") : t("frame.collapse")}
                    aria-expanded={!isFolded}
                    title={isFolded ? t("frame.expand") : t("frame.collapse")}
                    onPointerDown={(e) => {
                      if (e.button === 0) e.stopPropagation();
                    }}
                    onDoubleClick={(e) => e.stopPropagation()}
                    onClick={(e) => {
                      e.stopPropagation();
                      onToggleFrameCollapsed(frame.id);
                    }}
                  >
                    <ChevronDown size={11.5} strokeWidth={2.25} aria-hidden="true" />
                  </button>
                )}
                {isEditingTitle ? (
                  <input
                    className="df-frame-edit"
                    data-testid="stage-frame-title-input"
                    autoFocus
                    placeholder={t("frame.titlePlaceholder")}
                    value={frameDraft}
                    onFocus={(e) => e.currentTarget.select()}
                    onPointerDown={(e) => e.stopPropagation()}
                    onChange={(e) => onDraftChange(e.target.value)}
                    onBlur={() => onCommitRename(frame.id, frame.title)}
                    onKeyDown={(e) => {
                      e.stopPropagation();
                      if (isImeComposing(e)) return;
                      if (e.key === "Enter") onCommitRename(frame.id, frame.title);
                      if (e.key === "Escape") onCancelRename();
                    }}
                  />
                ) : (
                  <>
                    {(isFolded || !isUntitled) && (
                      <span className={`df-frame-title${isFolded && displayTitle.isFallback ? " is-fallback" : ""}`}>
                        {isFolded ? displayTitle.text : frame.title}
                      </span>
                    )}
                    {isPinned && (
                      <Lock
                        className="df-frame-pin-badge"
                        size={10.5}
                        strokeWidth={2.2}
                        aria-label={t("frame.pinnedAria")}
                      />
                    )}
                  </>
                )}
              </div>

              {isFolded && (
                <span className={`df-frame-folded-count${stats.allDone ? " is-done" : ""}`}>
                  {stats.allDone && <Check size={10} strokeWidth={2.8} aria-hidden="true" />}
                  <span>{formatStageFrameCount(stats)}</span>
                </span>
              )}

              <div
                className="df-frame-actions"
                onPointerDown={(e) => {
                  if (e.button === 0) e.stopPropagation();
                }}
                onDoubleClick={(e) => e.stopPropagation()}
              >
                <div className="df-tint-dots">
                  {tintOptions.map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      className={`df-tint-dot t-${opt.id}${curTint === opt.id ? " active" : ""}`}
                      title={opt.label}
                      onClick={(e) => {
                        e.stopPropagation();
                        onSetFrameTint(frame.id, opt.id);
                      }}
                    />
                  ))}
                </div>
                {onToggleFramePinned && (
                  <button
                    type="button"
                    data-testid="stage-frame-pin"
                    className={`df-frame-pin${isPinned ? " is-active" : ""}`}
                    aria-label={isPinned ? t("frame.unpinAria") : t("frame.pinAria")}
                    aria-pressed={isPinned}
                    title={isPinned ? t("frame.unpinTip") : t("frame.pinTip")}
                    onClick={(e) => {
                      e.stopPropagation();
                      onToggleFramePinned(frame.id);
                    }}
                  >
                    {isPinned ? <Lock size={11} strokeWidth={2} /> : <Unlock size={11} strokeWidth={2} />}
                  </button>
                )}
                <button
                  type="button"
                  className="df-frame-del"
                  aria-label={t("frame.removeAria")}
                  onClick={(e) => {
                    e.stopPropagation();
                    onDeleteFrame(frame.id);
                  }}
                >
                  <X size={11} strokeWidth={2} />
                </button>
              </div>
            </div>

            {showFoldedBody && (
              <div className="df-frame-folded-body" data-testid="stage-frame-folded-body">
                <StageFrameOpticsRow stats={stats} />
                {stats.done > 0 && (
                  <div className="df-frame-progress-rail" aria-hidden="true">
                    <div className="df-frame-progress-fill" style={{ width: `${progressPct}%` }} />
                  </div>
                )}
              </div>
            )}
            {isFolded && !showFoldedBody && stats.done > 0 && (
              <div className="df-frame-progress-rail" aria-hidden="true">
                <div className="df-frame-progress-fill" style={{ width: `${progressPct}%` }} />
              </div>
            )}

            <StageFramePoster
              frame={frame}
              stats={stats}
              isCompact={isFolded || isCompactPoster}
              onFocusFrame={onFocusFrame}
            />

            {!isFolded && (
              <>
                <div
                  data-testid="stage-frame-edge-n"
                  className="df-frame-edge df-frame-edge-n"
                  onDoubleClick={(e) => e.stopPropagation()}
                  onPointerDown={(e) => onFrameResizeDown(e, frame, "n")}
                />
                <div
                  data-testid="stage-frame-edge-s"
                  className="df-frame-edge df-frame-edge-s"
                  onDoubleClick={(e) => e.stopPropagation()}
                  onPointerDown={(e) => onFrameResizeDown(e, frame, "s")}
                />
                <div
                  data-testid="stage-frame-edge-w"
                  className="df-frame-edge df-frame-edge-w"
                  onDoubleClick={(e) => e.stopPropagation()}
                  onPointerDown={(e) => onFrameResizeDown(e, frame, "w")}
                />
                <div
                  data-testid="stage-frame-edge-e"
                  className="df-frame-edge df-frame-edge-e"
                  onDoubleClick={(e) => e.stopPropagation()}
                  onPointerDown={(e) => onFrameResizeDown(e, frame, "e")}
                />
                <div
                  data-testid="stage-frame-resize"
                  className="df-frame-resize"
                  aria-label={t("frame.resizeAria")}
                  onDoubleClick={(e) => {
                    e.stopPropagation();
                    onFitFrameToContent?.(frame.id);
                  }}
                  onPointerDown={(e) => onFrameResizeDown(e, frame, "se")}
                >
                  <span className="df-frame-resize-mark" aria-hidden="true" />
                </div>
              </>
            )}
          </div>
        );
      })}
    </div>
  );
};

export const StageFrameLayer = React.memo(StageFrameLayerInner);
