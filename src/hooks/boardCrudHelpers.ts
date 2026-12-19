import type { Board, BoardSummary } from "../../shared/types.js";
import { getLocale, isZhLocale } from "../../shared/i18n/index.js";
import { api } from "../api/client.js";
import {
  computeLocalBoardSummary,
  loadOfflineBoard,
  markBoardDirtyOffline,
  updateLayerAtPath,
} from "../domain/index.js";

/** Create a server-compatible v2 blank board locally while offline so it upserts cleanly on reconnect. */
export function buildOfflineBlankBoard(now = new Date()): Board {
  const nowIso = now.toISOString();
  const rnd = Math.floor(Math.random() * 0xffff)
    .toString(16)
    .padStart(4, "0");
  const id = `board-${now.getTime().toString(36)}-${rnd}`;
  const EN_MO = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const name = isZhLocale(getLocale())
    ? `${now.getMonth() + 1}月${now.getDate()}日`
    : `${EN_MO[now.getMonth()]} ${now.getDate()}`;
  return {
    id,
    name,
    archived: false,
    createdAt: nowIso,
    updatedAt: nowIso,
    rev: 0,
    schemaVersion: 2,
    root: {
      nodes: [],
      edges: [],
      viewport: { x: 0, y: 0, scale: 1 },
    },
  };
}

export function triggerBlobDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Update a board's metadata (name / archived) offline and persist to dirty queue for reconnect sync. */
export function updateBoardMetaOffline(
  id: string,
  activeBoard: Board | null,
  patch: { name?: string; archived?: boolean }
): { updated: Board; summary: BoardSummary } | null {
  const target = activeBoard?.id === id ? activeBoard : loadOfflineBoard(id);
  if (!target) return null;
  const updated: Board = {
    ...target,
    ...(patch.name !== undefined ? { name: patch.name } : {}),
    ...(patch.archived !== undefined ? { archived: patch.archived } : {}),
    updatedAt: new Date().toISOString(),
  };
  const summary = computeLocalBoardSummary(updated);
  markBoardDirtyOffline(updated, target.rev, target.updatedAt, target);
  return { updated, summary };
}

/** Toggle a node's done flag offline for either the active board or any cached non-active board. */
export function toggleNodeDoneOffline(
  boardId: string,
  path: string[],
  nodeId: string,
  activeBoard: Board | null
): { updated: Board; summary: BoardSummary; done: boolean } | null {
  const target = activeBoard?.id === boardId ? activeBoard : loadOfflineBoard(boardId);
  if (!target) return null;
  let found = false;
  let nextDone = false;
  const updated = updateLayerAtPath(target, path, (layer) => {
    const node = layer.nodes.find((n) => n.id === nodeId);
    if (!node) return;
    found = true;
    node.done = !node.done;
    nextDone = node.done;
  });
  if (!found) return null;
  const stamped: Board = { ...updated, updatedAt: new Date().toISOString() };
  const summary = computeLocalBoardSummary(stamped);
  markBoardDirtyOffline(stamped, target.rev, target.updatedAt, target);
  return { updated: stamped, summary, done: nextDone };
}

export async function exportSingleBoardJson(
  id: string,
  activeBoard: Board | null,
  isOffline: boolean
): Promise<string | null> {
  const target: Board | null =
    activeBoard?.id === id
      ? activeBoard
      : !isOffline
        ? await api.getBoard(id)
        : loadOfflineBoard(id);
  if (!target) return null;
  const safeName = (target.name || "deskflow").replace(/[\\/:*?"<>|]/g, "_");
  triggerBlobDownload(
    new Blob([JSON.stringify(target, null, 2)], { type: "application/json" }),
    `${safeName}.deskflow.json`
  );
  return target.name;
}
