import { describe, expect, it, vi } from "vitest";
import { connectBoardEvents, type EventSourceLike } from "../src/hooks/sseClient.js";

function makeMockEventSource() {
  const es: EventSourceLike & { closed: boolean } = {
    onopen: null,
    onmessage: null,
    onerror: null,
    closed: false,
    close() {
      this.closed = true;
    },
  };
  return es;
}

describe("connectBoardEvents", () => {
  it("runs catch-up reconciliation only on subsequent reconnects, not initial open", () => {
    const es = makeMockEventSource();
    const onReconnect = vi.fn();
    const onMessage = vi.fn();
    const cleanup = connectBoardEvents({
      createEventSource: () => es,
      probeAuth: async () => ({ authEnabled: true, authenticated: true }),
      onMessage,
      onReconnect,
      onUnauthorized: vi.fn(),
    });

    es.onopen?.(new Event("open"));
    expect(onReconnect).toHaveBeenCalledTimes(0);

    es.onopen?.(new Event("open"));
    expect(onReconnect).toHaveBeenCalledTimes(1);

    es.onmessage?.({ data: JSON.stringify({ type: "board_updated", boardId: "b1", rev: 5 }) } as MessageEvent);
    expect(onMessage).toHaveBeenCalledWith({ type: "board_updated", boardId: "b1", rev: 5 });

    cleanup();
    expect(es.closed).toBe(true);
  });

  it("closes EventSource and invokes onUnauthorized when session becomes unauthenticated", async () => {
    const es = makeMockEventSource();
    const onUnauthorized = vi.fn();
    const probeAuth = vi.fn(async () => ({ authEnabled: true, authenticated: false }));

    connectBoardEvents({
      createEventSource: () => es,
      probeAuth,
      probeCooldownMs: 0,
      onMessage: vi.fn(),
      onReconnect: vi.fn(),
      onUnauthorized,
    });

    es.onerror?.(new Event("error"));
    await Promise.resolve();
    await Promise.resolve();

    expect(probeAuth).toHaveBeenCalledTimes(1);
    expect(es.closed).toBe(true);
    expect(onUnauthorized).toHaveBeenCalledTimes(1);
  });
});
