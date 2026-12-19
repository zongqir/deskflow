export interface CardDeepLink {
  boardId: string;
  path: string[];
  nodeId: string;
}

export const DEEP_LINK_EVENT = "deskflow:deep-link";

const BOARD_ID_RE = /^[a-zA-Z0-9_-]{1,64}$/;
const MAX_DEEP_LINK_DEPTH = 32;
const MAX_NODE_ID_LEN = 128;

export function buildCardDeepLink(origin: string, target: CardDeepLink): string {
  const cleanOrigin = origin.replace(/\/+$/, "");
  const params = new URLSearchParams();
  params.set("board", target.boardId);
  if (target.path.length > 0) {
    params.set("path", target.path.join("/"));
  }
  params.set("node", target.nodeId);
  return `${cleanOrigin}/?${params.toString()}`;
}

export function parseCardDeepLink(href: string, currentOrigin: string): CardDeepLink | null {
  if (!href || !currentOrigin) return null;
  let parsed: URL;
  try {
    parsed = new URL(href, currentOrigin);
  } catch {
    return null;
  }
  if (parsed.origin !== currentOrigin) return null;
  const boardId = parsed.searchParams.get("board")?.trim() ?? "";
  const nodeId = parsed.searchParams.get("node")?.trim() ?? "";
  if (!BOARD_ID_RE.test(boardId) || !nodeId || nodeId.length > MAX_NODE_ID_LEN) {
    return null;
  }
  const rawPath = parsed.searchParams.get("path")?.trim() ?? "";
  const path = rawPath ? rawPath.split("/").filter(Boolean) : [];
  if (path.length > MAX_DEEP_LINK_DEPTH) return null;
  if (path.some((seg) => seg.length > MAX_NODE_ID_LEN)) return null;
  return { boardId, path, nodeId };
}
