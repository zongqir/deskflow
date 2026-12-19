import type { CardNode } from "./types.js";
import { getLocale, t, type Locale } from "./i18n/index.js";

/** Dispatched when the user clicks an inline `#tag` token inside any card surface */
export const INLINE_TAG_SEARCH_EVENT = "deskflow:inline-tag-search";

export interface InlineTagSearchDetail {
  tag: string;
}

export interface InlineTagSpan {
  start: number;
  end: number;
  /** Full token including leading `#`, e.g. `#产品/体验` */
  tag: string;
  /** Tag body without leading `#`, e.g. `产品/体验` */
  label: string;
}

export interface CardCreatedAtView {
  /** Compact display text for T1 subtle footer (`今天 21:40` / `昨天` / `12/15` / `2025/12/15`) */
  shortText: string;
  /** Full local date-time string for tooltip & reader metadata (`2026-12-19 21:40`) */
  fullText: string;
}

const VALID_PREFIX_RE = /[\s([（【{,，、;；:：。！？·"'“‘—–]/u;
const TAG_BODY_CHAR_RE = /[\p{L}\p{N}_/-]/u;
const HAS_NON_DIGIT_RE = /[^\d_/-]/u;
const HEX_ONLY_RE = /^[0-9a-fA-F]+$/;

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

function isLikelyHexColor(body: string): boolean {
  const len = body.length;
  if (len !== 3 && len !== 4 && len !== 6 && len !== 8) return false;
  if (!HEX_ONLY_RE.test(body)) return false;
  // Require a digit or repeated character (e.g. #fff, #000, #f4f5f7, #10b981) so normal words like #add/#cafe still work
  if (/\d/.test(body)) return true;
  if (len === 3 || len === 6) {
    return /^(.)\1+$/i.test(body);
  }
  return false;
}

/**
 * Pure SSOT grammar for flomo-style inline `#tag` tokens inside light-Markdown text nodes.
 * - Requires start-of-string or whitespace/punctuation before `#` (never matches URLs or `foo#bar`)
 * - Rejects Markdown heading `# Title` (space after `#`), pure numbers (`#123`), and CSS hex colors (`#fff`/`#f4f5f7`)
 * - Supports CJK, Latin, digits, `_`, `-`, and `/` for nested tags (`#工作/后端`), max 32 chars
 */
export function findInlineTagSpans(text: string): InlineTagSpan[] {
  if (!text || !text.includes("#")) return [];
  const spans: InlineTagSpan[] = [];
  const len = text.length;
  let i = 0;

  while (i < len) {
    const hashIdx = text.indexOf("#", i);
    if (hashIdx < 0) break;

    const prevChar = hashIdx > 0 ? text[hashIdx - 1] : "";
    if (hashIdx > 0 && !VALID_PREFIX_RE.test(prevChar)) {
      i = hashIdx + 1;
      continue;
    }

    let cursor = hashIdx + 1;
    let bodyChars = 0;
    while (cursor < len && bodyChars < 32) {
      const cp = text.codePointAt(cursor);
      if (cp === undefined) break;
      const ch = String.fromCodePoint(cp);
      if (!TAG_BODY_CHAR_RE.test(ch)) break;
      cursor += ch.length;
      bodyChars += 1;
    }

    let end = cursor;
    // Strip trailing `/` or `-` so `#工作/` or `#工作-` doesn't capture dangling separators
    while (end > hashIdx + 1 && (text[end - 1] === "/" || text[end - 1] === "-")) {
      end -= 1;
    }

    const body = text.slice(hashIdx + 1, end);
    if (
      body.length > 0 &&
      body[0] !== "/" &&
      body[0] !== "-" &&
      !body.includes("//") &&
      HAS_NON_DIGIT_RE.test(body) &&
      !isLikelyHexColor(body)
    ) {
      spans.push({
        start: hashIdx,
        end,
        tag: `#${body}`,
        label: body,
      });
      i = end;
    } else {
      i = hashIdx + 1;
    }
  }

  return spans;
}

/**
 * Formats an optional ISO-8601 `CardNode.createdAt` timestamp into a compact, zero-noise T1 footer label.
 * Legacy cards without `createdAt` (or invalid strings) return `null`.
 */
export function formatCardCreatedAt(
  iso: string | undefined,
  now = new Date(),
  locale: Locale = getLocale()
): CardCreatedAtView | null {
  if (!iso || typeof iso !== "string") return null;
  const trimmed = iso.trim();
  if (!trimmed) return null;
  const dt = new Date(trimmed);
  if (Number.isNaN(dt.getTime())) return null;

  const y = dt.getFullYear();
  const m = dt.getMonth() + 1;
  const d = dt.getDate();
  const hh = pad2(dt.getHours());
  const mm = pad2(dt.getMinutes());
  const fullText = `${y}-${pad2(m)}-${pad2(d)} ${hh}:${mm}`;

  const nowDay = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const targetDay = new Date(y, m - 1, d);
  const diffDays = Math.round((nowDay.getTime() - targetDay.getTime()) / 86_400_000);

  let shortText: string;
  if (diffDays === 0) {
    shortText = t("time.todayAt", { time: `${hh}:${mm}` }, locale);
  } else if (diffDays === 1) {
    shortText = t("time.yesterday", undefined, locale);
  } else if (y === now.getFullYear()) {
    shortText = `${pad2(m)}/${pad2(d)}`;
  } else {
    shortText = `${y}/${pad2(m)}/${pad2(d)}`;
  }

  return { shortText, fullText };
}

/**
 * Single source of truth for T1 footer visibility on canvas cards (shared by NodeCard & estimateCardBox).
 * Yields cleanly when a deadline exists, and stays off empty drafts, portals, receded cards, and compact pill/decision shapes.
 */
export function shouldShowCardCreatedAtFooter(
  node: Pick<CardNode, "createdAt" | "deadline" | "portal" | "weight" | "shape" | "title" | "html">
): boolean {
  if (!node.createdAt || node.portal || node.deadline) return false;
  if (node.weight === -1) return false;
  const shape = node.shape ?? "rect";
  if (shape !== "rect") return false;
  return (
    Boolean(node.title && node.title.trim().length > 0) ||
    Boolean(node.html && node.html.trim() !== "" && node.html.trim() !== "<p></p>")
  );
}
