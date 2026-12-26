import { expect, test } from "@playwright/test";
import { QueryClient, QueryObserver } from "@tanstack/react-query";

import { refreshQueriesAfterEvent } from "@/lib/query-refresh";

/** One open list whose reads the test answers by hand, in any order. */
function openList(client: QueryClient, queryKey: string[]) {
  const answers: ((value: string) => void)[] = [];
  const observer = new QueryObserver(client, {
    queryKey,
    queryFn: ({ signal }) =>
      new Promise<string>((resolve, reject) => {
        answers.push(resolve);
        signal.addEventListener("abort", () => reject(new Error("aborted")));
      }),
    retry: false,
  });
  const close = observer.subscribe(() => undefined);
  return {
    answers,
    close,
    shown: () => observer.getCurrentResult().data,
  };
}

for (const cancelRefetch of [undefined, false]) {
  test(`a first read that began before the event starts again (cancelRefetch ${cancelRefetch})`, async () => {
    const client = new QueryClient();
    const list = openList(client, ["lists", "one"]);
    expect(list.answers).toHaveLength(1);

    const refreshed = refreshQueriesAfterEvent(client, ["lists"], {
      cancelRefetch,
    });
    await expect.poll(() => list.answers.length).toBe(2);
    list.answers[0]("before the change");
    list.answers[1]("after the change");
    await refreshed;

    expect(list.shown()).toBe("after the change");
    expect(list.answers).toHaveLength(2);
    list.close();
    client.clear();
  });
}

for (const [cancelRefetch, reads] of [
  [undefined, 3],
  [false, 2],
] as const) {
  test(`a repeated read in progress gives ${reads} reads in total (cancelRefetch ${cancelRefetch})`, async () => {
    const client = new QueryClient();
    const list = openList(client, ["lists", "one"]);
    list.answers[0]("first");
    await expect.poll(list.shown).toBe("first");
    void client.refetchQueries({ queryKey: ["lists"] });
    expect(list.answers).toHaveLength(2);

    const refreshed = refreshQueriesAfterEvent(client, ["lists"], {
      cancelRefetch,
    });
    await expect.poll(() => list.answers.length).toBe(reads);
    list.answers[reads - 1]("latest");
    await refreshed;

    expect(list.shown()).toBe("latest");
    expect(list.answers).toHaveLength(reads);
    list.close();
    client.clear();
  });
}

test("a query that the predicate leaves out keeps its first read", async () => {
  const client = new QueryClient();
  const matched = openList(client, ["lists", "one"]);
  const other = openList(client, ["lists", "two"]);

  const refreshed = refreshQueriesAfterEvent(client, ["lists"], {
    predicate: (query) => query.queryKey[1] === "one",
  });
  await expect.poll(() => matched.answers.length).toBe(2);
  matched.answers[1]("new");
  await refreshed;
  other.answers[0]("kept");
  await expect.poll(other.shown).toBe("kept");

  expect(other.answers).toHaveLength(1);
  matched.close();
  other.close();
  client.clear();
});
