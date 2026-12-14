import { render, type RenderResult } from "@testing-library/react";
import { Router } from "../src/app";
import { AppProvider } from "../src/provider";
import { HostClient } from "../src/ipc/client";
import { MockTransport } from "../src/ipc/mock";
import type { AppState } from "../src/app-context";
import { CaptureState } from "./capture";

export interface Harness {
  result: RenderResult;
  client: HostClient;
  transport: MockTransport;
  state: () => AppState;
  unmount: () => void;
}

export async function renderMock(mockName: string, screen?: string, paceMs = 5): Promise<Harness> {
  const transport = new MockTransport(mockName, { theme: "light", dpi: 1, paceMs });
  const client = new HostClient(transport, 5000);
  const init = await client.init();
  let captured: AppState | null = null;
  const result = render(
    <AppProvider client={client} init={init} initialScreen={screen}>
      <CaptureState onCapture={(state) => {
        captured = state;
      }} />
      <Router />
    </AppProvider>,
  );
  return {
    result,
    client,
    transport,
    state: () => {
      if (captured === null) throw new Error("App state was not captured.");
      return captured;
    },
    unmount: () => {
      result.unmount();
      client.dispose();
      transport.dispose();
    },
  };
}
