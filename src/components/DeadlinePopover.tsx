import React, { useEffect, useMemo, useRef, useState } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import {
  buildMonthCalendarGrid,
  formatCalendarMonthHeading,
  getCalendarWeekdayHeaders,
  getInitialCalendarMonth,
  getQuickDeadlineOptions,
  shiftCalendarMonth,
} from "../../shared/deadline.js";
import { useFloatingAnchor, type AnchorBox } from "../hooks/useFloatingAnchor.js";
import { useI18n } from "../hooks/useLocale.js";
import { usePresenceExiting } from "../hooks/useAnimatedMount.js";
import { useSheetSwipeDismiss } from "../hooks/useSheetSwipeDismiss.js";

function formatShortMd(iso: string): string {
  const m = Number(iso.slice(5, 7));
  const d = Number(iso.slice(8, 10));
  return m && d ? `${m}/${d}` : iso;
}

export interface DeadlinePickerBodyProps {
  currentDeadline?: string;
  onSelect: (iso: string | undefined) => void;
  onBack?: () => void;
}

export const DeadlinePickerBody: React.FC<DeadlinePickerBodyProps> = ({
  currentDeadline,
  onSelect,
  onBack,
}) => {
  const { locale, t } = useI18n();
  const quickOptions = useMemo(() => {
    const seen = new Set<string>();
    return getQuickDeadlineOptions(undefined, locale)
      .filter((opt) => {
        if (seen.has(opt.iso)) return false;
        seen.add(opt.iso);
        return true;
      })
      .slice(0, 4);
  }, [locale]);

  const [viewMonth, setViewMonth] = useState(() => getInitialCalendarMonth(currentDeadline));

  useEffect(() => {
    setViewMonth(getInitialCalendarMonth(currentDeadline));
  }, [currentDeadline]);

  const nowDate = useMemo(() => new Date(), []);
  const isCurrentMonth =
    viewMonth.year === nowDate.getFullYear() && viewMonth.month === nowDate.getMonth();

  const cells = useMemo(
    () => buildMonthCalendarGrid(viewMonth.year, viewMonth.month, nowDate),
    [viewMonth.year, viewMonth.month, nowDate]
  );

  return (
    <div className="df-due-body">
      <div className="df-due-head">
        {onBack ? (
          <button
            type="button"
            className="df-due-back"
            data-testid="deadline-back-btn"
            onClick={onBack}
          >
            <ChevronLeft size={14} strokeWidth={1.9} />
            <span>{t("time.deadline")}</span>
          </button>
        ) : (
          <span className="df-due-title">
            {t("time.deadline")}
            {currentDeadline && (
              <span className="df-due-title-val">{formatShortMd(currentDeadline)}</span>
            )}
          </span>
        )}
        {currentDeadline && (
          <button
            type="button"
            className="df-due-clear"
            data-testid="deadline-clear-btn"
            onClick={() => onSelect(undefined)}
          >
            {t("common.clear")}
          </button>
        )}
      </div>

      <div className="df-due-chips" role="group" aria-label={t("time.quickDeadlines")}>
        {quickOptions.map((opt) => {
          const active = currentDeadline === opt.iso;
          return (
            <button
              key={opt.iso}
              type="button"
              className={`df-due-chip${active ? " active" : ""}`}
              title={`${opt.label} (${formatShortMd(opt.iso)})`}
              onClick={() => onSelect(opt.iso)}
            >
              {opt.label}
            </button>
          );
        })}
      </div>

      <div className="df-nab-more-sep" aria-hidden="true" />

      <div className="df-cal-head">
        <button
          type="button"
          className={`df-cal-month${isCurrentMonth ? " is-current" : ""}`}
          data-testid="deadline-month-label"
          disabled={isCurrentMonth}
          title={isCurrentMonth ? undefined : t("time.backToThisMonth")}
          onClick={() => setViewMonth({ year: nowDate.getFullYear(), month: nowDate.getMonth() })}
        >
          {formatCalendarMonthHeading(viewMonth.year, viewMonth.month, locale)}
        </button>
        <div className="df-cal-nav">
          <button
            type="button"
            className="df-cal-nav-btn"
            data-testid="deadline-prev-month"
            aria-label={t("time.prevMonth")}
            onClick={() => setViewMonth((m) => shiftCalendarMonth(m.year, m.month, -1))}
          >
            <ChevronLeft size={14} strokeWidth={1.9} />
          </button>
          <button
            type="button"
            className="df-cal-nav-btn"
            data-testid="deadline-next-month"
            aria-label={t("time.nextMonth")}
            onClick={() => setViewMonth((m) => shiftCalendarMonth(m.year, m.month, 1))}
          >
            <ChevronRight size={14} strokeWidth={1.9} />
          </button>
        </div>
      </div>

      <div className="df-cal-weekdays" aria-hidden="true">
        {getCalendarWeekdayHeaders(locale).map((wd, idx) => (
          <span key={wd} className={idx >= 5 ? "is-weekend" : undefined}>
            {wd}
          </span>
        ))}
      </div>

      <div className="df-cal-grid" role="grid" aria-label={t("time.pickDateGrid")}>
        {cells.map((cell) => {
          const isSelected = currentDeadline === cell.iso;
          const cls = [
            "df-cal-day",
            !cell.inMonth ? "is-outside" : "",
            cell.isPast && cell.inMonth ? "is-past" : "",
            cell.isWeekend && cell.inMonth ? "is-weekend" : "",
            cell.isToday ? "is-today" : "",
            isSelected ? "is-selected" : "",
          ]
            .filter(Boolean)
            .join(" ");
          return (
            <button
              key={cell.iso}
              type="button"
              className={cls}
              data-testid="deadline-day-cell"
              data-iso={cell.iso}
              aria-label={cell.iso}
              aria-pressed={isSelected}
              onClick={() => onSelect(cell.iso)}
            >
              <span>{cell.day}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
};

interface DeadlinePopoverProps {
  anchor: AnchorBox;
  currentDeadline?: string;
  isMobile?: boolean;
  onSelect: (iso: string | undefined) => void;
  onClose: () => void;
}

export const DeadlinePopover: React.FC<DeadlinePopoverProps> = ({
  anchor,
  currentDeadline,
  isMobile = false,
  onSelect,
  onClose,
}) => {
  const { t } = useI18n();
  const exiting = usePresenceExiting();
  const scrimRef = useRef<HTMLDivElement | null>(null);
  const { floatingRef, style } = useFloatingAnchor<HTMLDivElement>({
    anchor,
    placement: "bottom-start",
    offsetPx: 8,
    padding: { top: 56, bottom: 12, left: 12, right: 12 },
  });
  const bindSheetSwipe = useSheetSwipeDismiss({
    enabled: isMobile && !exiting,
    direction: "down",
    panelRef: floatingRef,
    scrimRef,
    onDismiss: onClose,
  });

  useEffect(() => {
    if (exiting) return;
    const onDown = (e: PointerEvent) => {
      if (floatingRef.current && !floatingRef.current.contains(e.target as Node)) {
        onClose();
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("pointerdown", onDown, true);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("pointerdown", onDown, true);
      window.removeEventListener("keydown", onKey);
    };
  }, [exiting, floatingRef, onClose]);

  if (isMobile) {
    const sheetSwipeProps = bindSheetSwipe();
    return (
      <>
        <div
          ref={scrimRef}
          className="df-sheet-scrim"
          data-testid="deadline-sheet-scrim"
          onPointerDown={(e) => e.stopPropagation()}
          onClick={onClose}
        />
        <div
          ref={floatingRef}
          className="df-deadline-pop is-mobile-sheet"
          data-testid="deadline-popover"
          data-sheet="mobile"
          role="dialog"
          aria-modal="true"
          aria-label={t("time.pickDeadlineAria")}
          {...sheetSwipeProps}
          onPointerDown={(e) => {
            e.stopPropagation();
            sheetSwipeProps.onPointerDown?.(e);
          }}
          onClick={(e) => e.stopPropagation()}
          onDoubleClick={(e) => e.stopPropagation()}
        >
          <div className="df-sheet-handle" aria-hidden="true" />
          <DeadlinePickerBody
            currentDeadline={currentDeadline}
            onSelect={(iso) => {
              onSelect(iso);
              onClose();
            }}
          />
        </div>
      </>
    );
  }

  return (
    <div
      ref={floatingRef}
      className="df-deadline-pop"
      data-testid="deadline-popover"
      style={style}
      onPointerDown={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
    >
      <DeadlinePickerBody
        currentDeadline={currentDeadline}
        onSelect={(iso) => {
          onSelect(iso);
          onClose();
        }}
      />
    </div>
  );
};
