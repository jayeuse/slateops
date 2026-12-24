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

// Sign-in history in Account settings › Sign-in (N11,
// docs/specs/system-health.md D9): the read (API contract S4), the words of
// each row, and the fixed paged table with Newer and Older events.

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
    limit: 10,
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

test("S4-C2: the history reads its own events ten at a time, newest first", async () => {
  const body = page([event("signed_in", "1")], true, 10);
  const fetchStub = installFetch(() => json(body));
  try {
    expect(await listOwnSignInEvents(10)).toEqual(body);
    expect(String(fetchStub.requests[0].input)).toBe(
      "/api/auth/sign-in-events?limit=10&offset=10",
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
      onPageChange: () => {},
      onRetryPage: () => {},
      ...props,
    }),
  );
}

const rows = [
  signInEventWords(event("signed_in", "1"), region),
  signInEventWords(event("sign_in_failed", "2"), region),
  signInEventWords(event("locked_out", "3", { ip_address: ipv6 }), region),
];

test("N11: the history renders a fixed four-column table with tooltips and screen-reader wording", () => {
  const markup = history({
    state: {
      kind: "rows",
      rows,
      page: 0,
      start: 1,
      end: 10,
      total: 48,
      totalIsCapped: false,
      hasMore: true,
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
  expect(markup).toContain('<span role="status">1–10 of 48</span>');
});

test("N11: Newer and Older buttons reflect bounds and busy state without dropping focus", () => {
  const firstPage = history({
    state: {
      kind: "rows",
      rows,
      page: 0,
      start: 1,
      end: 10,
      total: 48,
      totalIsCapped: false,
      hasMore: true,
    },
  });
  expect(firstPage).toMatch(
    /<button[^>]*disabled=""[^>]*aria-label="Newer events"/,
  );
  expect(firstPage).toMatch(
    /<button(?![^>]*disabled)[^>]*aria-label="Older events"/,
  );

  const lastPage = history({
    state: {
      kind: "rows",
      rows,
      page: 4,
      start: 41,
      end: 48,
      total: 48,
      totalIsCapped: false,
      hasMore: false,
    },
  });
  expect(lastPage).toContain(">41–48 of 48<");
  expect(lastPage).toMatch(
    /<button(?![^>]*disabled)[^>]*aria-label="Newer events"/,
  );
  expect(lastPage).toMatch(
    /<button[^>]*disabled=""[^>]*aria-label="Older events"/,
  );

  const busy = history({
    state: {
      kind: "rows",
      rows,
      page: 1,
      start: 11,
      end: 20,
      total: 48,
      totalIsCapped: false,
      hasMore: true,
      loading: "older",
    },
  });
  const olderButton = busy.match(
    /<button[^>]*aria-label="Older events"[^>]*>.*?<\/button>/,
  )?.[0];
  expect(olderButton).toContain('aria-busy="true"');
  expect(olderButton).toContain('aria-disabled="true"');
  expect(olderButton).not.toContain('disabled=""');
});

test("N11: a failed page load keeps the current rows and offers Retry with the error code", () => {
  const markup = history({
    state: {
      kind: "rows",
      rows,
      page: 0,
      start: 1,
      end: 10,
      total: 48,
      totalIsCapped: false,
      hasMore: true,
      pageError: {
        message: "Older sign-in events could not be loaded.",
        reference,
      },
    },
  });
  expect(markup).toContain(">Signed in<");
  expect(markup).toContain(">Older sign-in events could not be loaded.</p>");
  expect(markup).toMatch(/<button[^>]*>Try again<\/button>/);
  expect(markup).toContain(">2e1a0b2c</code>");
});

test("N11: the history says when it is empty, loading or failed", () => {
  expect(
    history({
      state: {
        kind: "rows",
        rows: [],
        page: 0,
        start: 0,
        end: 0,
        total: 0,
        totalIsCapped: false,
        hasMore: false,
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
        page: 0,
        start: 1,
        end: 10,
        total: 48,
        totalIsCapped: false,
        hasMore: true,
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
  expect(markup).not.toMatch(/<table|Older events|role="alert"|Try again/);
  expect(markup).not.toContain("Loading sign-in history");
});
