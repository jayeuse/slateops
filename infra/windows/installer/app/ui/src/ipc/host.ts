// Host wiring. In production the UI talks to the WebView2 host through
// chrome.webview.postMessage; the host pushes messages by calling
// window.__slateopsHost.push(...). In dev and test builds only, ?mock=<name>
// selects the mock host from the same contract.

import { HostClient, type Transport } from "./client";
import { MockTransport } from "#mock-host";

declare const __UI_MOCK__: boolean;

declare global {
  interface Window {
    chrome?: {
      webview?: {
        postMessage: (message: unknown) => void;
        addEventListener?: (event: string, handler: (e: { data: unknown }) => void) => void;
        removeEventListener?: (event: string, handler: (e: { data: unknown }) => void) => void;
      };
    };
    __slateopsHost?: { push: (message: unknown) => void };
  }
}

export interface HostHandle {
  client: HostClient;
  mockName: string | null;
  dispose: () => void;
}

function readQuery(): URLSearchParams {
  return new URLSearchParams(window.location.search);
}

export function mockNameFromQuery(): string | null {
  if (!__UI_MOCK__) return null;
  const name = readQuery().get("mock");
  return name === null || name === "" ? null : name;
}

export function themeFromQuery(): "light" | "dark" | null {
  const theme = readQuery().get("theme");
  return theme === "light" || theme === "dark" ? theme : null;
}

export function dpiFromQuery(): number | null {
  const raw = readQuery().get("dpi");
  if (raw === null) return null;
  const n = Number.parseFloat(raw);
  return n === 1 || n === 1.25 || n === 1.5 ? n : null;
}

export function screenFromQuery(): string | null {
  if (!__UI_MOCK__) return null;
  const screen = readQuery().get("screen");
  return screen === null || screen === "" ? null : screen;
}

export function paceFromQuery(): number | null {
  const raw = readQuery().get("pace");
  if (raw === null) return null;
  const n = Number.parseInt(raw, 10);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

export function createHost(): HostHandle {
  const mockName = mockNameFromQuery();
  if (mockName !== null) {
    const theme = themeFromQuery() ?? "light";
    const dpi = dpiFromQuery() ?? 1;
    const paceMs = paceFromQuery() ?? undefined;
    const transport = new MockTransport(mockName, { theme, dpi, paceMs });
    const client = new HostClient(transport);
    return {
      client,
      mockName,
      dispose: () => {
        client.dispose();
        transport.dispose();
      },
    };
  }
  const handlers = new Set<(message: unknown) => void>();
  // WebView2 delivers host messages as a "message" event whose payload is in
  // e.data (PROTOCOL.md section 3). The __slateopsHost.push hook stays for
  // tests and the screenshot harness, which have no WebView2.
  const onWebViewMessage = (e: { data: unknown }): void => {
    const message = (e as { data?: unknown }).data ?? e;
    for (const handler of handlers) handler(message);
  };
  window.__slateopsHost = {
    push: (message: unknown) => {
      for (const handler of handlers) handler(message);
    },
  };
  const webview = window.chrome?.webview;
  if (typeof webview?.addEventListener === "function") {
    webview.addEventListener("message", onWebViewMessage);
  }
  const transport: Transport = {
    postMessage: (message) => {
      window.chrome?.webview?.postMessage(message);
    },
    onMessage: (handler) => {
      handlers.add(handler);
      return () => {
        handlers.delete(handler);
      };
    },
  };
  const client = new HostClient(transport);
  return {
    client,
    mockName: null,
    dispose: () => {
      client.dispose();
      if (typeof webview?.removeEventListener === "function") {
        webview.removeEventListener("message", onWebViewMessage);
      }
    },
  };
}
