import { expect, test } from "@playwright/test";
import { QueryClient, QueryObserver } from "@tanstack/react-query";

import {
  subscribeQueryRefresh,
  subscribeWorkspaceUpdates,
} from "@/components/systems/shared/adapters/invalidation-events";
import {
  bindWorkspaceConnections,
  pauseWorkspaceConnections,
} from "@/components/systems/shared/adapters/connection-set";
import { listUpdate } from "@/components/systems/shared/adapters/use-infinite-list-live-updates";
import { setCurrentOrganizationId } from "@/lib/organization-context";

const userId = "00000000-0000-4000-8000-000000000001";
const orgId = "00000000-0000-4000-8000-000000000102";

/** The real connection owner over a stream that the test writes to. */
function liveWorkspace() {
  const originals = new Map(
    ["document", "window", "fetch"].map((name) => [
      name,
      Object.getOwnPropertyDescriptor(globalThis, name),
    ]),
  );
  const stub = (name: string, value: unknown) =>
    Object.defineProperty(globalThis, name, {
      configurable: true,
      writable: true,
      value,
    });
  const streams: ReadableStreamDefaultController<Uint8Array>[] = [];
  stub(
    "document",
    Object.assign(new EventTarget(), { visibilityState: "visible" }),
  );
  stub("window", new EventTarget());
  // Like a real fetch, an abort ends the stream. Without that the connection
  // never finishes closing, and keeps its lock from the next test.
  stub("fetch", (_url: string, { signal }: { signal: AbortSignal }) =>
    Promise.resolve(
      new Response(
        new ReadableStream<Uint8Array>({
          start: (controller) => {
            streams.push(controller);
            signal.addEventListener("abort", () =>
              controller.error(signal.reason),
            );
          },
        }),
        { headers: { "Content-Type": "text/event-stream" } },
      ),
    ),
  );
  setCurrentOrganizationId(orgId);
  const unbind = bindWorkspaceConnections(userId, orgId);
  pauseWorkspaceConnections(false);
  return {
    streams,
    send: (index: number, type: string, data: object = {}) =>
      streams[index].enqueue(
        new TextEncoder().encode(
          `event: ${type}\ndata: ${JSON.stringify(data)}\n\n`,
        ),
      ),
    close: () => {
      unbind();
      setCurrentOrganizationId(null);
      for (const [name, original] of originals)
        if (original) Object.defineProperty(globalThis, name, original);
        else Reflect.deleteProperty(globalThis, name);
    },
  };
}

test("a listener that opens on a live stream reads once; one that opens before the stream reads again", async () => {
  const workspace = liveWorkspace();
  try {
    const heard: string[] = [];
    const listen = (name: string) =>
      subscribeWorkspaceUpdates(
        (event) =>
          heard.push(
            `${name} ${event.type === "resync" ? "resync" : event.entity}`,
          ),
        () => heard.push(`${name} late connection`),
      );
    const stopFirst = listen("first");
    await expect.poll(() => workspace.streams.length).toBe(1);
    workspace.send(0, "resync");
    // The first listener opened before the stream, so it may have missed a change.
    await expect.poll(() => heard).toEqual(["first late connection"]);
    heard.length = 0;

    const stopSecond = listen("second");
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(heard).toEqual([]);

    workspace.send(0, "invalidate", { entity: "files" });
    await expect.poll(() => heard).toEqual(["first files", "second files"]);
    heard.length = 0;

    workspace.streams[0].close();
    await expect.poll(() => workspace.streams.length).toBe(2);
    heard.length = 0;
    workspace.send(1, "resync");
    await expect.poll(() => heard).toEqual(["first resync", "second resync"]);
    stopFirst();
    stopSecond();
  } finally {
    workspace.close();
  }
});

test("a list update owns a change unless the list says otherwise, and a resync is never its own", () => {
  const files = { type: "invalidate", entity: "files" } as const;
  expect(listUpdate(files, () => true)).toEqual({ ownable: true });
  expect(listUpdate(files, () => ({ ownable: false }))).toEqual({
    ownable: false,
  });
  expect(listUpdate(files, () => false)).toBeNull();
  expect(listUpdate({ type: "resync" }, () => false)).toEqual({
    ownable: false,
  });
});

test("shared settings are read again on the opening connection and on their own changes only, and are stale after the last screen closes", async () => {
  const workspace = liveWorkspace();
  const client = new QueryClient();
  const queryKey = ["workspace", "calendar"];
  let reads = 0;
  const screen = new QueryObserver(client, {
    queryKey,
    queryFn: () => ++reads,
    staleTime: Infinity,
  });
  const closeScreen = screen.subscribe(() => undefined);
  try {
    await expect.poll(() => screen.getCurrentResult().data).toBe(1);
    const stop = subscribeQueryRefresh(
      client,
      [queryKey],
      ["workspace_profiles"],
    );
    await expect.poll(() => workspace.streams.length).toBe(1);
    workspace.send(0, "resync");
    await expect.poll(() => reads).toBe(2);

    // The stream keeps the order, so one more read proves that "files" sent none.
    workspace.send(0, "invalidate", { entity: "files" });
    workspace.send(0, "invalidate", { entity: "workspace_profiles" });
    await expect.poll(() => screen.getCurrentResult().data).toBe(3);
    expect(client.getQueryState(queryKey)?.isInvalidated).toBe(false);

    stop();
    expect(client.getQueryState(queryKey)?.isInvalidated).toBe(true);
    expect(reads).toBe(3);
  } finally {
    closeScreen();
    client.clear();
    workspace.close();
  }
});
