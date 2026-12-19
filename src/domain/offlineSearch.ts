import type { Board, CanvasLayer, SearchHit } from "../../shared/types.js";
import { describeDeadline } from "../../shared/deadline.js";
import { extractTitleFromHtml, htmlToPlainText } from "../../shared/markdown.js";
import { t } from "../../shared/i18n/index.js";
import { loadOfflineBoard, loadOfflineSession } from "./offlineCache.js";

export function tokenizeSearchQuery(query: string): string[] {
  return query
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);
}

export function extractAnchoredSnippet(
  plain: string,
  title: string,
  tokens: string[],
  maxChars = 96
): string {
  const lines = plain
    .split("\n")
    .map((s) => s.trim())
    .filter(Boolean);
  if (lines.length === 0) return "";

  let bestIdx = -1;
  let bestHits = 0;
  const titleLower = title.toLowerCase();
  for (let i = 0; i < lines.length; i += 1) {
    const low = lines[i].toLowerCase();
    let hitCount = 0;
    for (const tok of tokens) {
      if (low.includes(tok)) hitCount += 1;
    }
    if (
      hitCount > bestHits ||
      (hitCount > 0 && hitCount === bestHits && bestIdx === 0 && lines[0].toLowerCase() === titleLower)
    ) {
      bestHits = hitCount;
      bestIdx = i;
    }
  }
  if (bestIdx < 0) {
    const fallback = lines.slice(0, 2).join(" · ");
    const chars = Array.from(fallback);
    return chars.length > maxChars ? chars.slice(0, maxChars).join("") + "…" : fallback;
  }
  const line = lines[bestIdx];
  const chars = Array.from(line);
  if (chars.length <= maxChars) return line;
  const lowChars = Array.from(line.toLowerCase());
  let earliest = lowChars.length;
  for (const tok of tokens) {
    const tChars = Array.from(tok);
    for (let i = 0; i <= lowChars.length - tChars.length; i += 1) {
      let ok = true;
      for (let j = 0; j < tChars.length; j += 1) {
        if (lowChars[i + j] !== tChars[j]) {
          ok = false;
          break;
        }
      }
      if (ok) {
        if (i < earliest) earliest = i;
        break;
      }
    }
  }
  let start = earliest < chars.length && earliest > 20 ? earliest - 20 : 0;
  let end = start + maxChars;
  if (end > chars.length) {
    end = chars.length;
    start = Math.max(0, end - maxChars);
  }
  return `${start > 0 ? "…" : ""}${chars.slice(start, end).join("")}${end < chars.length ? "…" : ""}`;
}

/** Pure multi-board search & daily triage scorer shared by offline cache and local demo sandbox. */
export function searchBoardsList(boards: Board[], query = "", now = new Date()): SearchHit[] {
  const q = query.trim().toLowerCase();
  const tokens = tokenizeSearchQuery(query);
  const hits: Array<SearchHit & { _score: number }> = [];

  const walk = (board: Board, layer: CanvasLayer, idPath: string[], titleTrail: string[]) => {
    for (const n of layer.nodes) {
      const plain = htmlToPlainText(n.html);
      const title = n.title || extractTitleFromHtml(n.html, t("common.blankCard"));
      const dueInfo = n.deadline ? describeDeadline(n.deadline, now) : null;
      const overdue = dueInfo?.urgency === "overdue";
      const urgent = Boolean(dueInfo && (dueInfo.urgency === "overdue" || dueInfo.urgency === "urgent"));

      if (tokens.length > 0) {
        const hayTitle = title.toLowerCase();
        const hayBody = plain.toLowerCase();
        const hayMeta = `${board.name} ${titleTrail.join(" ")}`.toLowerCase();
        const combined = `${hayTitle}\n${hayBody}\n${hayMeta}`;
        let allMatched = true;
        let titleHits = 0;
        for (const tok of tokens) {
          if (!combined.includes(tok)) {
            allMatched = false;
            break;
          }
          if (hayTitle.includes(tok)) titleHits += 1;
        }
        if (allMatched) {
          let score = 0;
          if (!board.archived) score += 20;
          if (!n.done) score += 15;
          if (titleHits === tokens.length) score += 35;
          else if (titleHits > 0) score += 18;
          if (tokens.length > 1 && (hayTitle.includes(q) || hayBody.includes(q))) score += 12;
          if (overdue) score += 12;
          else if (urgent) score += 8;
          if (n.weight === 1) score += 6;
          hits.push({
            boardId: board.id,
            boardName: board.name,
            archived: board.archived,
            nodeId: n.id,
            path: idPath,
            trail: titleTrail,
            title,
            snippet: extractAnchoredSnippet(plain, title, tokens, 96),
            weight: n.weight,
            flow: n.flow,
            done: n.done,
            deadline: n.deadline,
            urgent,
            overdue,
            _score: score,
          });
        }
      } else if (
        !board.archived &&
        !n.done &&
        n.weight !== -1 &&
        (urgent || n.weight === 1 || n.flow === "active" || n.flow === "fuzzy" || n.flow === "waiting")
      ) {
        let score = 0;
        if (overdue) score += 100;
        else if (urgent) score += 80;
        if (n.weight === 1) score += 40;
        if (n.flow === "active") score += 35;
        else if (n.flow === "fuzzy") score += 20;
        else if (n.flow === "waiting") score += 15;
        const snippetLine = plain
          .split("\n")
          .map((s) => s.trim())
          .filter(Boolean)
          .slice(1, 2)
          .join(" ");
        hits.push({
          boardId: board.id,
          boardName: board.name,
          archived: board.archived,
          nodeId: n.id,
          path: idPath,
          trail: titleTrail,
          title,
          snippet: snippetLine.length > 80 ? snippetLine.slice(0, 80) + "…" : snippetLine,
          weight: n.weight,
          flow: n.flow,
          done: n.done,
          deadline: n.deadline,
          urgent,
          overdue,
          _score: score,
        });
      }

      if (n.children && n.children.nodes.length > 0 && (q || (!n.done && n.weight !== -1))) {
        walk(board, n.children, [...idPath, n.id], [...titleTrail, title]);
      }
    }
  };

  for (const board of boards) {
    walk(board, board.root, [], []);
  }

  hits.sort((a, b) => b._score - a._score);
  return hits.slice(0, 50).map(({ _score: _unused, ...rest }) => rest);
}

/** Local offline mirror of /api/search so Cmd+K search & daily triage still work on the subway */
export function searchOfflineBoards(query = "", now = new Date()): SearchHit[] {
  const meta = loadOfflineSession();
  if (!meta) return [];
  const boards: Board[] = [];
  for (const summary of meta.boards) {
    const board = loadOfflineBoard(summary.id);
    if (board) boards.push(board);
  }
  return searchBoardsList(boards, query, now);
}
