import { describe, expect, it } from "vitest";
import { render, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { AppProvider } from "../src/provider";
import { HostClient, type Transport } from "../src/ipc/client";
import type { AppInit } from "../src/ipc/client";
import { useFlowRun, waitFlowDone } from "../src/ipc/use-flow";
import { MockTransport } from "../src/ipc/mock";

function fakeTransport(): { transport: Transport; push: (message: unknown) => void } {
  let handler: ((message: unknown) => void) | null = null;
  return {
    transport: {
      postMessage: () => undefined,
      onMessage: (h) => {
        handler = h;
        return () => {
          handler = null;
        };
      },
    },
    push: (message) => {
      if (handler !== null) handler(message);
    },
  };
}

const step = (flowId: string, n: number): unknown => ({
  v: 1,
  type: "event",
  event: "flow.step",
  data: { flowId, flow: "setup.install", step: `s${String(n)}`, n, total: 3, milestone: n, state: "done", at: 1 },
});
const done = (flowId: string): unknown => ({
  v: 1,
  type: "event",
  event: "flow.done",
  data: { flowId, flow: "setup.install", outcome: "failed", code: "payload_part_missing" },
});

describe("flow events that arrive before a screen subscribes", () => {
  it("the client keeps them per flow and drops other flows", () => {
    const fake = fakeTransport();
    const client = new HostClient(fake.transport, 1000);
    fake.push(step("f1", 1));
    fake.push(step("f2", 1));
    fake.push(done("f1"));
    const kept = client.flowEvents("f1");
    expect(kept.map((e) => e.name)).toEqual(["flow.step", "flow.done"]);
    expect(client.flowEvents("nope")).toEqual([]);
    client.dispose();
  });

  it("useFlowRun shows the steps and the done that came before it mounted, once", async () => {
    const fake = fakeTransport();
    const client = new HostClient(fake.transport, 1000);
    const mock = new MockTransport("setup-s02", { theme: "light", dpi: 1 });
    const init: AppInit = await new HostClient(mock, 5000).init();
    fake.push(step("f1", 1));
    fake.push(step("f1", 2));
    fake.push(done("f1"));
    const seen: string[] = [];
    let doneCalls = 0;
    function Probe(): ReactNode {
      const run = useFlowRun("setup.install", "f1", () => {
        doneCalls += 1;
      });
      seen.push(`${String(run.steps.length)}/${run.done?.code ?? "-"}`);
      return null;
    }
    const view = render(
      <AppProvider client={client} init={init} initialScreen="s12">
        <Probe />
      </AppProvider>,
    );
    await waitFor(() => {
      expect(seen[seen.length - 1]).toBe("2/payload_part_missing");
    });
    expect(doneCalls).toBe(1);
    view.unmount();
    client.dispose();
    mock.dispose();
  });
});

describe("waitFlowDone", () => {
  it("answers with a done that already came in, and with one that comes later", async () => {
    const fake = fakeTransport();
    const client = new HostClient(fake.transport, 1000);
    fake.push(done("early"));
    await expect(waitFlowDone(client, "early")).resolves.toMatchObject({ flowId: "early", code: "payload_part_missing" });
    const later = waitFlowDone(client, "late");
    fake.push(step("late", 1));
    fake.push(done("other"));
    fake.push(done("late"));
    await expect(later).resolves.toMatchObject({ flowId: "late" });
    client.dispose();
  });
});
