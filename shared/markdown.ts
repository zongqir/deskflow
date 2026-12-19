import type { Board, CanvasLayer, CardNode } from "./types.js";

/** Strip HTML tags cleanly into readable plain text lines (works in both Node & Browser) */
export function htmlToPlainText(html: string): string {
  if (!html) return "";
  return html
    .replace(/<li[^>]*data-checked="true"[^>]*>/gi, "\n[x] ")
    .replace(/<li[^>]*data-checked="false"[^>]*>/gi, "\n[ ] ")
    .replace(/<li[^>]*>/gi, "\n- ")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|h[1-6]|blockquote)>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function extractTitleFromHtml(html: string, fallback = "未命名"): string {
  const plain = htmlToPlainText(html);
  const firstLine = plain
    .split("\n")
    .map((s) => s.replace(/^(\[[ xX]\]|-)\s*/, "").trim())
    .find((s) => s.length > 0);
  if (!firstLine) return fallback;
  return firstLine.length > 48 ? firstLine.slice(0, 48) + "…" : firstLine;
}

/** Convert restricted inline Tiptap HTML to clean Markdown lines */
export function htmlToMarkdown(html: string): string {
  if (!html) return "";
  const out = html
    .replace(/<h1[^>]*>([\s\S]*?)<\/h1>/gi, "# $1\n")
    .replace(/<h2[^>]*>([\s\S]*?)<\/h2>/gi, "## $1\n")
    .replace(/<h3[^>]*>([\s\S]*?)<\/h3>/gi, "### $1\n")
    .replace(/<blockquote[^>]*>([\s\S]*?)<\/blockquote>/gi, "> $1\n")
    .replace(/<strong[^>]*>([\s\S]*?)<\/strong>/gi, "**$1**")
    .replace(/<b[^>]*>([\s\S]*?)<\/b>/gi, "**$1**")
    .replace(/<em[^>]*>([\s\S]*?)<\/em>/gi, "*$1*")
    .replace(/<s[^>]*>([\s\S]*?)<\/s>/gi, "~~$1~~")
    .replace(/<del[^>]*>([\s\S]*?)<\/del>/gi, "~~$1~~")
    .replace(/<mark[^>]*>([\s\S]*?)<\/mark>/gi, "==$1==")
    .replace(/<code[^>]*>([\s\S]*?)<\/code>/gi, "`$1`")
    .replace(/<a[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi, "[$2]($1)")
    .replace(/<li[^>]*data-checked="true"[^>]*>([\s\S]*?)<\/li>/gi, "\n- [x] $1")
    .replace(/<li[^>]*data-checked="false"[^>]*>([\s\S]*?)<\/li>/gi, "\n- [ ] $1")
    .replace(/<li[^>]*>([\s\S]*?)<\/li>/gi, "\n- $1")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/p>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");

  return out
    .split("\n")
    .map((l) => l.trimEnd())
    .filter((l, idx, arr) => l.length > 0 || (idx > 0 && arr[idx - 1].length > 0))
    .join("\n")
    .trim();
}

function formatStageFramePath(frame: { title: string; parentFrameId?: string }, frames: NonNullable<CanvasLayer["frames"]>): string {
  const label = frame.title.trim() || "未命名阶段";
  if (frame.parentFrameId) {
    const parent = frames.find((pf) => pf.id === frame.parentFrameId);
    const parentLabel = parent?.title.trim();
    if (parentLabel) return `${parentLabel} / ${label}`;
  }
  return label;
}

function findContainingFrameTitle(node: CardNode, layer: CanvasLayer): string | null {
  const frames = layer.frames;
  if (!frames || frames.length === 0) return null;
  if (node.frameId) {
    const explicit = frames.find((f) => f.id === node.frameId);
    if (explicit) return formatStageFramePath(explicit, frames);
  }
  for (const f of frames) {
    if (node.x >= f.x && node.x <= f.x + f.w && node.y >= f.y && node.y <= f.y + f.h) {
      return formatStageFramePath(f, frames);
    }
  }
  return null;
}

function formatNodeFlags(node: CardNode, frameTitle?: string | null): string {
  const tags: string[] = [];
  if (frameTitle) tags.push(`阶段:${frameTitle}`);
  if (node.portal?.boardId) {
    const ref = node.portal.nodeId ? `${node.portal.boardId}#${node.portal.nodeId}` : node.portal.boardId;
    tags.push(`传送门:${ref}`);
  }
  if (node.weight === 1) tags.push("核心");
  if (node.weight === -1) tags.push("弱化");
  if (node.flow === "active") tags.push("在推");
  if (node.flow === "fuzzy") tags.push("模糊");
  if (node.flow === "waiting") tags.push("阻塞");
  if (node.deadline) tags.push(`截止 ${node.deadline}`);
  return tags.length > 0 ? ` (${tags.join(" · ")})` : "";
}

function renderLayerMarkdown(layer: CanvasLayer, depth: number, lines: string[]): void {
  const indent = "  ".repeat(depth);
  const sorted = [...layer.nodes].sort((a, b) => {
    if (a.done !== b.done) return a.done ? 1 : -1;
    if (a.weight !== b.weight) return b.weight - a.weight;
    return a.y - b.y;
  });

  for (const node of sorted) {
    const check = node.done ? "x" : " ";
    const mdBody = htmlToMarkdown(node.html) || node.title || "未命名";
    const bodyLines = mdBody.split("\n");
    const frameTitle = findContainingFrameTitle(node, layer);
    lines.push(`${indent}- [${check}] ${bodyLines[0]}${formatNodeFlags(node, frameTitle)}`);
    for (let i = 1; i < bodyLines.length; i++) {
      lines.push(`${indent}  ${bodyLines[i]}`);
    }
    if (node.children && node.children.nodes.length > 0) {
      renderLayerMarkdown(node.children, depth + 1, lines);
    }
  }

  if (layer.edges.length > 0) {
    const nodeMap = new Map(layer.nodes.map((n) => [n.id, n.title || extractTitleFromHtml(n.html)]));
    const rels: string[] = [];
    for (const e of layer.edges) {
      const from = nodeMap.get(e.from);
      const to = nodeMap.get(e.to);
      if (!from || !to) continue;
      if (e.dashed) {
        rels.push(e.label ? `${from} -.-[${e.label}].-> ${to}` : `${from} -.-> ${to}`);
      } else {
        rels.push(e.label ? `${from} --[${e.label}]--> ${to}` : `${from} --> ${to}`);
      }
    }
    if (rels.length > 0) {
      lines.push(`${indent}<!-- 关联关系: ${rels.join(" ; ")} -->`);
    }
  }
}

/** Generate full readable Markdown mirror of a board (saved alongside JSON) */
export function boardToMarkdownMirror(board: Board): string {
  const lines: string[] = [
    `# ${board.name}`,
    "",
    `> 更新时间: ${board.updatedAt}${board.archived ? " · 已归档" : ""}`,
    "",
  ];
  if (board.root.nodes.length === 0) {
    lines.push("_空白盘面_");
  } else {
    renderLayerMarkdown(board.root, 0, lines);
  }
  if (board.sweptLog && board.sweptLog.length > 0) {
    lines.push("", "## 已完成归档日志", "");
    for (const item of board.sweptLog) {
      const dateStr = item.sweptAt.slice(0, 10);
      const scope = item.path.length > 0 ? `[${item.path.join(" / ")}] ` : "";
      const star = item.weight === 1 ? "★ " : "";
      const due = item.deadline ? ` (原截止 ${item.deadline})` : "";
      lines.push(`- [x] ${dateStr} · ${star}${scope}${item.title}${due}`);
    }
  }
  lines.push("");
  return lines.join("\n");
}
