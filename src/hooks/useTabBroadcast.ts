import { useEffect, useRef } from "react";

const CHANNEL_NAME = "deskflow-tab-sync-v1";
const TAB_SENDER_ID = `tab-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

export type TabSyncMessage =
  | { type: "board_saved"; senderId: string; boardId: string; rev?: number }
  | { type: "board_dirty"; senderId: string; boardId: string }
  | { type: "boards_changed"; senderId: string }
  | { type: "logged_out"; senderId: string };

type OutgoingTabSyncMessage =
  | { type: "board_saved"; boardId: string; rev?: number }
  | { type: "board_dirty"; boardId: string }
  | { type: "boards_changed" }
  | { type: "logged_out" };

let sharedChannel: BroadcastChannel | null = null;

function getChannel(): BroadcastChannel | null {
  if (typeof BroadcastChannel === "undefined") return null;
  if (!sharedChannel) {
    try {
      sharedChannel = new BroadcastChannel(CHANNEL_NAME);
    } catch {
      return null;
    }
  }
  return sharedChannel;
}

/** Broadcast lightweight board/session invalidation events to sibling tabs in the same browser. */
export function broadcastTabSync(msg: OutgoingTabSyncMessage): void {
  const ch = getChannel();
  if (!ch) return;
  try {
    ch.postMessage({ ...msg, senderId: TAB_SENDER_ID } satisfies TabSyncMessage);
  } catch {
    // ignore closed/unsupported BroadcastChannel environments
  }
}

export function useTabBroadcastListener(
  enabled: boolean,
  onMessage: (msg: TabSyncMessage) => void
): void {
  const handlerRef = useRef(onMessage);
  handlerRef.current = onMessage;

  useEffect(() => {
    if (!enabled || typeof BroadcastChannel === "undefined") return;
    let ch: BroadcastChannel | null = null;
    try {
      ch = new BroadcastChannel(CHANNEL_NAME);
    } catch {
      return;
    }
    const listener = (event: MessageEvent<TabSyncMessage>) => {
      const data = event.data;
      if (!data || typeof data !== "object" || data.senderId === TAB_SENDER_ID) return;
      handlerRef.current(data);
    };
    ch.addEventListener("message", listener);
    return () => {
      ch?.removeEventListener("message", listener);
      ch?.close();
    };
  }, [enabled]);
}
