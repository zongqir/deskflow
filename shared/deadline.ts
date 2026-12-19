import { getLocale, isZhLocale, t, type Locale } from "./i18n/index.js";

export type DeadlineUrgency = "overdue" | "urgent" | "soon" | "normal";

export interface DeadlineBadgeInfo {
  text: string;
  urgency: DeadlineUrgency;
  diffDays: number;
}

const CN_WEEKDAYS: Record<string, number> = {
  一: 1,
  二: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  日: 7,
  天: 7,
};

const EN_WEEKDAYS: Record<string, number> = {
  mon: 1, monday: 1,
  tue: 2, tues: 2, tuesday: 2,
  wed: 3, wednesday: 3,
  thu: 4, thur: 4, thurs: 4, thursday: 4,
  fri: 5, friday: 5,
  sat: 6, saturday: 6,
  sun: 7, sunday: 7,
};

const EN_MONTHS: Record<string, number> = {
  jan: 1, january: 1,
  feb: 2, february: 2,
  mar: 3, march: 3,
  apr: 4, april: 4,
  may: 5,
  jun: 6, june: 6,
  jul: 7, july: 7,
  aug: 8, august: 8,
  sep: 9, sept: 9, september: 9,
  oct: 10, october: 10,
  nov: 11, november: 11,
  dec: 12, december: 12,
};

const ZH_WEEKDAY_LABELS = ["", "周一", "周二", "周三", "周四", "周五", "周六", "周日"];
const EN_WEEKDAY_LABELS = ["", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const EN_MONTH_SHORT = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

const EN_WD_PAT = "mon(?:day)?|tue(?:s(?:day)?)?|wed(?:nesday)?|thu(?:r(?:s(?:day)?)?)?|fri(?:day)?|sat(?:urday)?|sun(?:day)?";
const EN_MO_PAT = "jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?";
const RE_EN_NEXT_WD = new RegExp(`\\bnext\\s+(${EN_WD_PAT})\\b`, "i");
const RE_EN_THIS_WD = new RegExp(`\\bthis\\s+(${EN_WD_PAT})\\b`, "i");
const RE_EN_BY_WD = new RegExp(`\\b(?:by|due|before)\\s+(${EN_WD_PAT})\\b`, "i");
const RE_EN_MO_DAY = new RegExp(`\\b(${EN_MO_PAT})\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?\\b`, "i");
const RE_EN_DAY_MO = new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+(${EN_MO_PAT})\\.?\\b`, "i");

export function startOfDay(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate());
}

export function formatIsoDate(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function parseIsoDate(iso: string): Date | null {
  const m = iso.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  const dt = new Date(y, mo - 1, d);
  if (dt.getFullYear() !== y || dt.getMonth() !== mo - 1 || dt.getDate() !== d) {
    return null;
  }
  return dt;
}

export function addDays(base: Date, days: number): Date {
  const next = startOfDay(base);
  next.setDate(next.getDate() + days);
  return next;
}

/** ISO weekday: Mon=1 .. Sun=7 */
function isoWeekday(date: Date): number {
  const day = date.getDay();
  return day === 0 ? 7 : day;
}

function resolveMonthDay(today: Date, mo: number, day: number): string | null {
  if (mo < 1 || mo > 12 || day < 1 || day > 31) return null;
  let dt = new Date(today.getFullYear(), mo - 1, day);
  if (dt.getTime() < today.getTime() - 60 * 86400 * 1000) {
    dt = new Date(today.getFullYear() + 1, mo - 1, day);
  }
  if (dt.getMonth() !== mo - 1 || dt.getDate() !== day) return null;
  return formatIsoDate(dt);
}

/** Extract optional natural-language Chinese, English, or ISO deadline from card text */
export function extractDeadlineFromText(text: string, now = new Date()): string | null {
  const today = startOfDay(now);

  // 1. Explicit YYYY-MM-DD or YYYY/MM/DD (strict calendar validation, rejects 2026-02-31)
  const fullIso = text.match(/\b(20\d{2})[-/](\d{1,2})[-/](\d{1,2})\b/);
  if (fullIso) {
    const y = Number(fullIso[1]);
    const mo = Number(fullIso[2]);
    const d = Number(fullIso[3]);
    const dt = new Date(y, mo - 1, d);
    if (dt.getFullYear() === y && dt.getMonth() === mo - 1 && dt.getDate() === d) {
      return formatIsoDate(dt);
    }
  }

  // 2. Relative Chinese day words
  if (/大后天/.test(text)) return formatIsoDate(addDays(today, 3));
  if (/后天/.test(text)) return formatIsoDate(addDays(today, 2));
  if (/明天|明晚|明日/.test(text)) return formatIsoDate(addDays(today, 1));
  if (/今天|今晚|今日/.test(text)) return formatIsoDate(today);

  // 2b. Relative English day phrases
  if (/\bday\s+after\s+tomorrow\b/i.test(text)) return formatIsoDate(addDays(today, 2));
  const inDays = text.match(/\bin\s+(\d{1,2})\s+days?\b/i);
  if (inDays) {
    const n = Number(inDays[1]);
    if (n >= 0 && n <= 90) return formatIsoDate(addDays(today, n));
  }
  if (/\b(?:tomorrow|tmrw?)\b/i.test(text)) return formatIsoDate(addDays(today, 1));
  if (/\b(?:today|tonight)\b/i.test(text)) return formatIsoDate(today);

  // 3. Chinese weekdays: 下周X / 本周X / 这周X / 周X(前|截止)
  const nextWeek = text.match(/下周([一二三四五六日天])/);
  if (nextWeek) {
    const targetWd = CN_WEEKDAYS[nextWeek[1]];
    return formatIsoDate(addDays(today, 7 - isoWeekday(today) + targetWd));
  }
  const thisWeek = text.match(/(?:本|这)周([一二三四五六日天])/);
  if (thisWeek) {
    const targetWd = CN_WEEKDAYS[thisWeek[1]];
    return formatIsoDate(addDays(today, targetWd - isoWeekday(today)));
  }
  const bareWeek = text.match(/周([一二三四五六日天])(?:前|截止|底|交付|评审)/);
  if (bareWeek) {
    const targetWd = CN_WEEKDAYS[bareWeek[1]];
    let delta = targetWd - isoWeekday(today);
    if (delta < 0) delta += 7;
    return formatIsoDate(addDays(today, delta));
  }

  // 3b. English weekdays: next fri / this fri / by|due|before fri
  const enNextWd = text.match(RE_EN_NEXT_WD);
  if (enNextWd) {
    const targetWd = EN_WEEKDAYS[enNextWd[1].toLowerCase()];
    if (targetWd) return formatIsoDate(addDays(today, 7 - isoWeekday(today) + targetWd));
  }
  const enThisWd = text.match(RE_EN_THIS_WD);
  if (enThisWd) {
    const targetWd = EN_WEEKDAYS[enThisWd[1].toLowerCase()];
    if (targetWd) return formatIsoDate(addDays(today, targetWd - isoWeekday(today)));
  }
  const enByWd = text.match(RE_EN_BY_WD);
  if (enByWd) {
    const targetWd = EN_WEEKDAYS[enByWd[1].toLowerCase()];
    if (targetWd) {
      let delta = targetWd - isoWeekday(today);
      if (delta < 0) delta += 7;
      return formatIsoDate(addDays(today, delta));
    }
  }

  // 4. Chinese M月D日 / M月D号
  const cnMonthDay = text.match(/(\d{1,2})月(\d{1,2})[日号]/);
  if (cnMonthDay) {
    const hit = resolveMonthDay(today, Number(cnMonthDay[1]), Number(cnMonthDay[2]));
    if (hit) return hit;
  }

  // 4b. English Month Day ("Dec 25", "December 25th") or Day Month ("25 Dec")
  const enMoDay = text.match(RE_EN_MO_DAY);
  if (enMoDay) {
    const mo = EN_MONTHS[enMoDay[1].toLowerCase()];
    const hit = mo ? resolveMonthDay(today, mo, Number(enMoDay[2])) : null;
    if (hit) return hit;
  }
  const enDayMo = text.match(RE_EN_DAY_MO);
  if (enDayMo) {
    const mo = EN_MONTHS[enDayMo[2].toLowerCase()];
    const hit = mo ? resolveMonthDay(today, mo, Number(enDayMo[1])) : null;
    if (hit) return hit;
  }

  // 5. Explicit M/D preceded by 截止/due/by or followed by 前/截止
  const slashDate = text.match(
    /(?:截止\s*|\b(?:due|by)\s+)(\d{1,2})\/(\d{1,2})\b|\b(\d{1,2})\/(\d{1,2})(?:\s*(?:前|截止))/i
  );
  if (slashDate) {
    const hit = resolveMonthDay(
      today,
      Number(slashDate[1] ?? slashDate[3]),
      Number(slashDate[2] ?? slashDate[4])
    );
    if (hit) return hit;
  }

  return null;
}

export function describeDeadline(
  iso: string,
  now = new Date(),
  locale: Locale = getLocale()
): DeadlineBadgeInfo | null {
  const dt = parseIsoDate(iso);
  if (!dt) return null;
  const today = startOfDay(now);
  const diffDays = Math.round((dt.getTime() - today.getTime()) / 86400000);

  if (diffDays < 0) {
    return { text: t("time.overdueDays", { days: Math.abs(diffDays) }, locale), urgency: "overdue", diffDays };
  }
  if (diffDays === 0) {
    return { text: t("time.today", undefined, locale), urgency: "urgent", diffDays };
  }
  if (diffDays === 1) {
    return { text: t("time.tomorrow", undefined, locale), urgency: "urgent", diffDays };
  }
  if (diffDays === 2) {
    return { text: t("time.dayAfterTomorrow", undefined, locale), urgency: "soon", diffDays };
  }
  if (diffDays <= 6) {
    const curWd = isoWeekday(today);
    const targetWd = isoWeekday(dt);
    const labels = isZhLocale(locale) ? ZH_WEEKDAY_LABELS : EN_WEEKDAY_LABELS;
    const wdLabel = labels[targetWd];
    const text = targetWd <= curWd ? t("time.nextWeekday", { day: wdLabel }, locale) : wdLabel;
    return { text, urgency: "normal", diffDays };
  }
  return {
    text: `${dt.getMonth() + 1}/${dt.getDate()}`,
    urgency: "normal",
    diffDays,
  };
}

export function formatShortDeadline(iso: string, now = new Date()): string | null {
  const dt = parseIsoDate(iso);
  if (!dt) return null;
  const prefix = dt.getFullYear() === now.getFullYear() ? "" : `${dt.getFullYear()}/`;
  return `${prefix}${dt.getMonth() + 1}/${dt.getDate()}`;
}

/**
 * Single source of truth for displaying a card's deadline across Canvas, Mobile Outline,
 * Masthead, Peek, Action Bars & Command Palette. Settled (done) cards never raise overdue/urgent
 * visual alarms and calmly show their original short date instead.
 */
export function resolveCardDeadlineView(
  iso?: string,
  done = false,
  now = new Date(),
  locale: Locale = getLocale()
): DeadlineBadgeInfo | null {
  if (!iso) return null;
  if (done) {
    const shortText = formatShortDeadline(iso, now);
    if (!shortText) return null;
    const raw = describeDeadline(iso, now, locale);
    return { text: shortText, urgency: "normal", diffDays: raw?.diffDays ?? 0 };
  }
  return describeDeadline(iso, now, locale);
}

export function isDeadlineUrgent(iso?: string, now = new Date()): boolean {
  if (!iso) return false;
  const info = describeDeadline(iso, now);
  return Boolean(info && (info.urgency === "overdue" || info.urgency === "urgent"));
}

export interface QuickDeadlineOption {
  label: string;
  iso: string;
}

export function getQuickDeadlineOptions(
  now = new Date(),
  locale: Locale = getLocale()
): QuickDeadlineOption[] {
  const today = startOfDay(now);
  const wd = isoWeekday(today);
  const toFriday = wd <= 5 ? 5 - wd : 5 + (7 - wd);
  const toNextMon = 8 - wd;
  return [
    { label: t("time.today", undefined, locale), iso: formatIsoDate(today) },
    { label: t("time.tomorrow", undefined, locale), iso: formatIsoDate(addDays(today, 1)) },
    { label: t("time.dayAfterTomorrow", undefined, locale), iso: formatIsoDate(addDays(today, 2)) },
    {
      label: wd <= 5 ? t("time.thisFri", undefined, locale) : t("time.nextFri", undefined, locale),
      iso: formatIsoDate(addDays(today, toFriday)),
    },
    { label: t("time.nextMon", undefined, locale), iso: formatIsoDate(addDays(today, toNextMon)) },
  ];
}

/** Concise weekend-aware date tokens for mobile quick capture (derived from canonical deadline options) */
export function getQuickCaptureDateTokens(now = new Date(), locale: Locale = getLocale()): string[] {
  const opts = getQuickDeadlineOptions(now, locale);
  return [opts[0].label, opts[1].label, opts[3].label];
}

export const CALENDAR_WEEKDAY_HEADERS = ["一", "二", "三", "四", "五", "六", "日"] as const;
const EN_CALENDAR_WEEKDAY_HEADERS = ["Mo", "Tu", "We", "Th", "Fr", "Sa", "Su"] as const;

export function getCalendarWeekdayHeaders(locale: Locale = getLocale()): readonly string[] {
  return isZhLocale(locale) ? CALENDAR_WEEKDAY_HEADERS : EN_CALENDAR_WEEKDAY_HEADERS;
}

export function formatCalendarMonthHeading(
  year: number,
  month0: number,
  locale: Locale = getLocale()
): string {
  if (isZhLocale(locale)) {
    return t("time.monthHeading", { year, month: month0 + 1 }, locale);
  }
  return t("time.monthHeading", { year, month: EN_MONTH_SHORT[month0] ?? String(month0 + 1) }, locale);
}

export interface CalendarCell {
  iso: string;
  day: number;
  inMonth: boolean;
  isToday: boolean;
  isPast: boolean;
  isWeekend: boolean;
}

/** Resolve initial calendar (year, 0-based month) from an ISO deadline or fallback date */
export function getInitialCalendarMonth(
  currentDeadline?: string,
  now = new Date()
): { year: number; month: number } {
  const parsed = currentDeadline ? parseIsoDate(currentDeadline) : null;
  const base = parsed ?? now;
  return { year: base.getFullYear(), month: base.getMonth() };
}

/** Shift (year, 0-based month) by +/- months with clean year rollover */
export function shiftCalendarMonth(
  year: number,
  month: number,
  delta: number
): { year: number; month: number } {
  const dt = new Date(year, month + delta, 1);
  return { year: dt.getFullYear(), month: dt.getMonth() };
}

/**
 * Build a fixed 6x7 (42-cell) Monday-first calendar grid for (year, 0-based month).
 * Fixed 42 cells guarantee zero popover height jump (CLS = 0) when switching months.
 */
export function buildMonthCalendarGrid(
  year: number,
  month: number,
  now = new Date()
): CalendarCell[] {
  const today = startOfDay(now);
  const todayIso = formatIsoDate(today);
  const todayTime = today.getTime();
  const firstOfMonth = new Date(year, month, 1);
  const leadDays = isoWeekday(firstOfMonth) - 1; // Mon=0 .. Sun=6
  const startDate = new Date(year, month, 1 - leadDays);

  const cells: CalendarCell[] = [];
  for (let i = 0; i < 42; i++) {
    const dt = new Date(startDate.getFullYear(), startDate.getMonth(), startDate.getDate() + i);
    const iso = formatIsoDate(dt);
    const wd = isoWeekday(dt);
    cells.push({
      iso,
      day: dt.getDate(),
      inMonth: dt.getFullYear() === year && dt.getMonth() === month,
      isToday: iso === todayIso,
      isPast: dt.getTime() < todayTime,
      isWeekend: wd >= 6,
    });
  }
  return cells;
}
