import { beforeEach, describe, expect, it, vi } from "vitest";

describe("production host transport (PROTOCOL.md section 3)", () => {
  beforeEach(() => {
    (globalThis as unknown as Record<string, unknown>).__UI_MOCK__ = false;
  });

  it("subscribes to WebView2 messages and unwraps event data", async () => {
    const listeners = new Map<string, (e: { data: unknown }) => void>();
    const posted: unknown[] = [];
    const fakeWebview = {
      postMessage: (m: unknown): void => {
        posted.push(m);
      },
      addEventListener: vi.fn((event: string, cb: (e: { data: unknown }) => void) => {
        listeners.set(event, cb);
      }),
      removeEventListener: vi.fn((event: string) => {
        listeners.delete(event);
      }),
    };
    (globalThis as unknown as Record<string, unknown>).window = {
      location: { search: "" },
      chrome: { webview: fakeWebview },
    };
    const { createHost } = await import("../src/ipc/host");
    const handle = createHost();
    expect(handle.mockName).toBeNull();
    // The production transport must listen on the WebView2 message event.
    expect(fakeWebview.addEventListener).toHaveBeenCalledWith("message", expect.any(Function));
    const seen: unknown[] = [];
    handle.client.on("flow.done", (data) => {
      seen.push(data);
    });
    // WebView2 delivers a MessageEvent whose payload is in .data.
    const hostMessage = { v: 1, type: "event", event: "flow.done", data: { flowId: "f", flow: "setup.check", outcome: "ok", code: "ready" } };
    listeners.get("message")?.({ data: hostMessage });
    expect(seen).toHaveLength(1);
    expect(posted).toHaveLength(0);
    handle.dispose();
    delete (globalThis as unknown as Record<string, unknown>).window;
  });
});
