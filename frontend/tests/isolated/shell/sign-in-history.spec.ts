import { expect, test } from "@playwright/test";

import { SignInHistoryView } from "../../../src/components/settings/components/sign-in-history";
import { signInEventWords } from "../../../src/components/settings/domain/sessions";
import {
  listOwnSignInEvents,
  type SignInEvent,
} from "../../../src/components/systems/platform/adapters/account-api";
import { ApiContractError } from "../../../src/lib/api";
import { installFetch } from "../helpers/fake-fetch";
import { staticMarkup } from "../sandbox/static-markup";

// Sign-in history in Account settings › Sign-in (N11, N19-AC6,
// docs/specs/system-health.md D9): the read (API contract S4), the words of
// each row, and the fixed infinite-scroll table with no Newer/Older buttons.

const chromeMac =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_6) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0 Safari/537.36";
const ipv6 = "2001:4450:81a2:6f00:9c1d:44ff:fe21:7b3e";
const region = { locale: "en-US", timezone: "America/New_York" };
const reference = "019a4c2e-7b1d-7c3e-9f00-4f9c2e1a0b2c";

const event = (
  kind: SignInEvent["kind"],
  id: string,
  overrides: Partial<SignInEvent> = {},
): SignInEvent => ({
  id: `00000000-0000-4000-8000-${id.padStart(12, "0")}`,
  kind,
  occurred_at: "2026-11-02T14:42:00Z",
  user_agent: chromeMac,
  ip_address: "10.0.4.21",
  ...overrides,
});

const page = (items: SignInEvent[], hasMore: boolean, offset = 0) => ({
  items,
  pagination: {
    limit: 20,
    offset,
    count: items.length,
    total: offset + items.length + (hasMore ? 1 : 0),
    has_more: hasMore,
    total_is_capped: false,
  },
});

const json = (body: unknown) =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });

test("S4-C2: the history reads its own events twenty at a time, newest first", async () => {
  const body = page([event("signed_in", "1")], true, 20);
  const fetchStub = installFetch(() => json(body));
  try {
    expect(await listOwnSignInEvents(20)).toEqual(body);
    expect(String(fetchStub.requests[0].input)).toBe(
      "/api/auth/sign-in-events?limit=20&offset=20",
    );
  } finally {
    fetchStub.restore();
  }
});

test("S4-C2: an event outside the contract is refused", async () => {
  for (const item of [
    { ...event("signed_in", "1"), subject_id: reference },
    { ...event("signed_in", "1"), kind: "idle_timeout" },
  ]) {
    const fetchStub = installFetch(() =>
      json(page([item as SignInEvent], false)),
    );
    try {
      await expect(listOwnSignInEvents(0)).rejects.toBeInstanceOf(
        ApiContractError,
      );
    } finally {
      fetchStub.restore();
    }
  }
});

test("N11: each event keeps its short label, full sentence, tone, device, address and time", () => {
  for (const [kind, label, sentence, tone] of [
    ["signed_in", "Signed in", "Signed in", "muted"],
    ["sign_in_failed", "Sign-in failed", "Sign-in failed", "danger"],
    [
      "locked_out",
      "Sign-in paused",
      "Sign-in paused after too many failed attempts",
      "warn",
    ],
    // The contract names no ender, so every ended session reads the same.
    ["session_ended", "Session ended", "Session ended", "muted"],
  ] as const)
    expect(signInEventWords(event(kind, "7"), region), kind).toEqual({
      key: `${kind}:00000000-0000-4000-8000-000000000007`,
      kind,
      label,
      sentence,
      tone,
      device: "Chrome on macOS",
      userAgent: chromeMac,
      address: "10.0.4.21",
      time: "Nov 2, 2026, 9:42 AM",
    });
  expect(
    signInEventWords(
      event("sign_in_failed", "8", {
        user_agent: null,
        ip_address: null,
        occurred_at: "not a time",
      }),
      region,
    ),
  ).toMatchObject({
    device: "Unknown device",
    userAgent: null,
    address: "Unknown address",
    time: "Time unavailable",
  });
  expect(signInEventWords(event("signed_in", "9"), undefined).time).toBe(
    "Time unavailable",
  );
});

const words = (markup: string) => markup.replace(/ class="[^"]*"/g, "");

function history(props: Partial<Parameters<typeof SignInHistoryView>[0]>) {
  return words(
    staticMarkup(SignInHistoryView, {
      state: { kind: "loading" },
      timeState: "ready",
      onRetry: () => {},
      onLoadMore: () => {},
      onRetryMore: () => {},
      onRefresh: () => {},
      onBackToTop: () => {},
      ...props,
    }),
  );
}

const rows = [
  signInEventWords(event("signed_in", "1"), region),
  signInEventWords(event("sign_in_failed", "2"), region),
  signInEventWords(event("locked_out", "3", { ip_address: ipv6 }), region),
];

test("N11: the history renders a fixed four-column table with tooltips, screen-reader wording, and infinite footer", () => {
  const markup = history({
    state: {
      kind: "rows",
      rows,
      total: 48,
      totalIsCapped: false,
      hasMore: true,
      loadedPages: 1,
      loadingMore: false,
      stalled: false,
      loadError: null,
      showBackToTop: false,
    },
  });
  expect(markup).toContain(">Sign-in history</h3>");
  expect(markup).toContain('<table aria-labelledby="sign-in-history-heading">');
  for (const heading of ["Event", "Device", "Address", "Time"])
    expect(markup).toContain(`<th scope="col">${heading}</th>`);
  const body = markup.slice(
    markup.indexOf("<tbody"),
    markup.indexOf("</tbody>"),
  );
  expect(body).not.toMatch(/<button/);
  expect(body).toContain(">Signed in<");
  expect(body).toContain(">Sign-in failed<");
  expect(body).toContain(
    'title="Sign-in paused after too many failed attempts"',
  );
  expect(body).toContain('<span aria-hidden="true">Sign-in paused</span>');
  expect(body).toContain(
    "<span>Sign-in paused after too many failed attempts</span>",
  );
  expect(body).toContain(`<td title="${chromeMac}">Chrome on macOS</td>`);
  expect(body).toContain(`<td title="${ipv6}">${ipv6}</td>`);
  expect(body).toContain(
    '<td title="Nov 2, 2026, 9:42 AM">Nov 2, 2026, 9:42 AM</td>',
  );
  expect(markup).toContain(">48 events</p>");
  expect(markup).toMatch(/<button[^>]*>Load more<\/button>/);
  expect(markup).not.toMatch(/Newer events|Older events/);
});

test("N19-AC6: infinite states show Loading more, End of list, Back to top, stalled notice, and access denial", () => {
  const loadingMore = history({
    state: {
      kind: "rows",
      rows,
      total: 48,
      totalIsCapped: false,
      hasMore: true,
      loadedPages: 1,
      loadingMore: true,
      stalled: false,
      loadError: null,
      showBackToTop: false,
    },
  });
  expect(loadingMore).toContain(">Loading more…</div>");

  const end = history({
    state: {
      kind: "rows",
      rows,
      total: 25,
      totalIsCapped: false,
      hasMore: false,
      loadedPages: 2,
      loadingMore: false,
      stalled: false,
      loadError: null,
      showBackToTop: true,
    },
  });
  expect(end).toContain(">End of list</p>");
  expect(end).toContain(">25 events</p>");
  expect(end).toContain("Back to top");
  expect(end).not.toContain(">Load more<");

  const stalled = history({
    state: {
      kind: "rows",
      rows,
      total: 25,
      totalIsCapped: false,
      hasMore: true,
      loadedPages: 2,
      loadingMore: false,
      stalled: true,
      loadError: null,
      showBackToTop: false,
    },
  });
  expect(stalled).toContain(">New updates available</span>");
  expect(stalled).toMatch(/<button[^>]*>Refresh<\/button>/);

  const denied = history({ state: { kind: "denied", status: 403 } });
  expect(denied).toContain(">Sign-in history is not available.<");
  expect(denied).not.toMatch(/<table|Signed in|Load more/);
});

test("N11: a failed continuation keeps loaded rows and offers Try again with the error code", () => {
  const markup = history({
    state: {
      kind: "rows",
      rows,
      total: 48,
      totalIsCapped: false,
      hasMore: true,
      loadedPages: 1,
      loadingMore: false,
      stalled: false,
      loadError: {
        status: 503,
        message: "More sign-in events could not be loaded.",
        reference,
      },
      showBackToTop: false,
    },
  });
  expect(markup).toContain(">Signed in<");
  expect(markup).toContain(">More sign-in events could not be loaded.</p>");
  expect(markup).toMatch(/<button[^>]*>Try again<\/button>/);
  expect(markup).toContain(">2e1a0b2c</code>");
});

test("N11: the history says when it is empty, loading or failed", () => {
  expect(
    history({
      state: {
        kind: "rows",
        rows: [],
        total: 0,
        totalIsCapped: false,
        hasMore: false,
        loadedPages: 1,
        loadingMore: false,
        stalled: false,
        loadError: null,
        showBackToTop: false,
      },
    }),
  ).toContain(">No sign-in events are recorded yet.<");
  const loading = history({ state: { kind: "loading" } });
  expect(loading).toContain(">Sign-in history</h3>");
  // Only the hidden skeleton renders while loading, never a live table.
  expect(loading).not.toMatch(/<table/);
  const failed = history({ state: { kind: "error", reference } });
  expect(failed).toContain(
    ">Sign-in history could not be loaded. Try again.</p>",
  );
  expect(failed).toMatch(/<button[^>]*>Try again<\/button>/);
  expect(failed).toContain(">2e1a0b2c</code>");
  expect(
    history({
      state: {
        kind: "rows",
        rows,
        total: 48,
        totalIsCapped: false,
        hasMore: true,
        loadedPages: 1,
        loadingMore: false,
        stalled: false,
        loadError: null,
        showBackToTop: false,
      },
      timeState: "loading",
    }),
  ).toContain(">Loading organization date settings…<");
});

test("S4-C2, D13 item 4: when the identity read fails, the history waits for the sessions with one line", () => {
  const markup = history({ state: { kind: "waiting" } });
  expect(markup).toContain(">Sign-in history</h3>");
  expect(markup).toContain(
    ">Your sign-in history shows when your sessions load.<",
  );
  expect(markup).not.toMatch(/<table|Load more|role="alert"|Try again/);
  expect(markup).not.toContain("Loading sign-in history");
});
