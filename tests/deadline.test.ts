import { describe, expect, it } from "vitest";
import {
  buildMonthCalendarGrid,
  describeDeadline,
  extractDeadlineFromText,
  formatShortDeadline,
  getInitialCalendarMonth,
  isDeadlineUrgent,
  resolveCardDeadlineView,
  shiftCalendarMonth,
} from "../shared/deadline.js";

describe("deadline parsing & urgency", () => {
  // 2026-12-16 is a Wednesday
  const refNow = new Date(2026, 11, 16, 10, 0, 0);

  it("extracts relative Chinese, English, and explicit ISO deadlines", () => {
    expect(extractDeadlineFromText("今天搞定报错", refNow)).toBe("2026-12-16");
    expect(extractDeadlineFromText("明天提交评审", refNow)).toBe("2026-12-17");
    expect(extractDeadlineFromText("本周五对齐边界", refNow)).toBe("2026-12-18");
    expect(extractDeadlineFromText("下周三架构评审", refNow)).toBe("2026-12-23");
    expect(extractDeadlineFromText("12月25日前交付", refNow)).toBe("2026-12-25");
    expect(extractDeadlineFromText("2026-12-30 上线", refNow)).toBe("2026-12-30");
    expect(extractDeadlineFromText("2026-02-31 非法日期", refNow)).toBeNull();
    expect(extractDeadlineFromText("随手调一下告警阈值", refNow)).toBeNull();

    // English natural date expressions
    expect(extractDeadlineFromText("Ship patch today", refNow)).toBe("2026-12-16");
    expect(extractDeadlineFromText("Deploy tonight", refNow)).toBe("2026-12-16");
    expect(extractDeadlineFromText("Review PR tomorrow", refNow)).toBe("2026-12-17");
    expect(extractDeadlineFromText("Sync tmr morning", refNow)).toBe("2026-12-17");
    expect(extractDeadlineFromText("QA day after tomorrow", refNow)).toBe("2026-12-18");
    expect(extractDeadlineFromText("Follow up in 3 days", refNow)).toBe("2026-12-19");
    expect(extractDeadlineFromText("Finalize spec this fri", refNow)).toBe("2026-12-18");
    expect(extractDeadlineFromText("Design review next wed", refNow)).toBe("2026-12-23");
    expect(extractDeadlineFromText("Due Friday launch", refNow)).toBe("2026-12-18");
    expect(extractDeadlineFromText("Release by Dec 25", refNow)).toBe("2026-12-25");
    expect(extractDeadlineFromText("Target 25 Dec", refNow)).toBe("2026-12-25");
    expect(extractDeadlineFromText("Wrap up due 12/28", refNow)).toBe("2026-12-28");
    expect(extractDeadlineFromText("Refactor auth middleware", refNow)).toBeNull();
  });

  it("classifies urgency accurately and renders localized labels for en and zh-CN", () => {
    expect(describeDeadline("2026-12-15", refNow, "en")).toMatchObject({ text: "1d overdue", urgency: "overdue" });
    expect(describeDeadline("2026-12-16", refNow, "en")).toMatchObject({ text: "Today", urgency: "urgent" });
    expect(describeDeadline("2026-12-17", refNow, "en")).toMatchObject({ text: "Tomorrow", urgency: "urgent" });
    expect(describeDeadline("2026-12-18", refNow, "en")).toMatchObject({ text: "In 2d", urgency: "soon" });
    expect(describeDeadline("2026-12-25", refNow, "en")?.urgency).toBe("normal");
    expect(describeDeadline("2026-12-15", refNow, "zh-CN")).toMatchObject({ text: "超期 1 天", urgency: "overdue" });
    expect(describeDeadline("2026-12-16", refNow, "zh-CN")).toMatchObject({ text: "今天", urgency: "urgent" });
    expect(isDeadlineUrgent("2026-12-17", refNow)).toBe(true);
    expect(isDeadlineUrgent("2026-12-25", refNow)).toBe(false);
  });

  it("suppresses overdue/urgent alarm for done cards via resolveCardDeadlineView", () => {
    expect(resolveCardDeadlineView("2026-12-14", false, refNow, "zh-CN")).toEqual({
      text: "超期 2 天",
      urgency: "overdue",
      diffDays: -2,
    });
    expect(resolveCardDeadlineView("2026-12-14", false, refNow, "en")).toEqual({
      text: "2d overdue",
      urgency: "overdue",
      diffDays: -2,
    });
    expect(resolveCardDeadlineView("2026-12-14", true, refNow)).toEqual({
      text: "12/14",
      urgency: "normal",
      diffDays: -2,
    });
    expect(resolveCardDeadlineView("2025-11-08", true, refNow)).toEqual({
      text: "2025/11/8",
      urgency: "normal",
      diffDays: -403,
    });
    expect(formatShortDeadline("invalid", refNow)).toBeNull();
    expect(resolveCardDeadlineView(undefined, false, refNow)).toBeNull();
    expect(resolveCardDeadlineView("invalid", true, refNow)).toBeNull();
  });

  it("builds a fixed 42-cell Monday-first calendar grid with accurate month/year rollover", () => {
    // Dec 2026 starts on Tuesday (1 leading day: Mon Nov 30)
    const decGrid = buildMonthCalendarGrid(2026, 11, refNow);
    expect(decGrid).toHaveLength(42);
    expect(decGrid[0]).toMatchObject({ iso: "2026-11-30", day: 30, inMonth: false, isPast: true, isWeekend: false });
    expect(decGrid[1]).toMatchObject({ iso: "2026-12-01", day: 1, inMonth: true, isToday: false, isPast: true });
    const todayCell = decGrid.find((c) => c.iso === "2026-12-16");
    expect(todayCell).toMatchObject({ inMonth: true, isToday: true, isPast: false, isWeekend: false });
    const sunCell = decGrid[6]; // 2026-12-06 Sunday
    expect(sunCell).toMatchObject({ iso: "2026-12-06", isWeekend: true });
    expect(decGrid[32]).toMatchObject({ iso: "2027-01-01", inMonth: false, isPast: false });

    // Year rollover & leap February 2028
    expect(shiftCalendarMonth(2026, 11, 1)).toEqual({ year: 2027, month: 0 });
    expect(shiftCalendarMonth(2026, 0, -1)).toEqual({ year: 2025, month: 11 });
    const feb2028 = buildMonthCalendarGrid(2028, 1, refNow);
    expect(feb2028).toHaveLength(42);
    expect(feb2028.some((c) => c.iso === "2028-02-29" && c.inMonth)).toBe(true);

    // Initial calendar month follows current deadline when valid, else falls back to now
    expect(getInitialCalendarMonth("2027-03-14", refNow)).toEqual({ year: 2027, month: 2 });
    expect(getInitialCalendarMonth("bad-date", refNow)).toEqual({ year: 2026, month: 11 });
    expect(getInitialCalendarMonth(undefined, refNow)).toEqual({ year: 2026, month: 11 });
  });
});
