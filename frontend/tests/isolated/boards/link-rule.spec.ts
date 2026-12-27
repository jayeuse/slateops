import { expect, test } from "@playwright/test";

import { patchInput as eventPatch } from "../../../src/components/systems/boards/adapters/board-events-schemas";
import { patchInput as postPatch } from "../../../src/components/systems/boards/adapters/board-posts-schemas";
import { validPostLinks } from "../../../src/components/systems/boards/hooks/post-editor-state";

// A link in an event or a post opens in the reader's browser, so all three
// places apply one rule: http or https, no sign-in data, no control character
// or backslash, a bounded length and at most 20 links with a label.

type Link = { label: string; url: string };
const base = "https://example.org/";
const link = (url: string, label = "Guide"): Link[] => [{ label, url }];

const rows: { name: string; links: Link[]; accepted: boolean }[] = [
  { name: "no links", links: [], accepted: true },
  { name: "https", links: link("https://example.org/a?b=1#c"), accepted: true },
  { name: "http", links: link("http://example.org"), accepted: true },
  {
    name: "an upper-case scheme",
    links: link("HTTPS://EXAMPLE.ORG"),
    accepted: true,
  },
  { name: "a port", links: link("https://example.org:8443/a"), accepted: true },
  { name: "an IPv6 host", links: link("https://[::1]/a"), accepted: true },
  {
    name: "a non-ASCII host",
    links: link("https://exämple.org/ä"),
    accepted: true,
  },
  {
    name: "an @ in the path",
    links: link("https://example.org/@team"),
    accepted: true,
  },
  {
    name: "spaces at the ends",
    links: link("  https://example.org  "),
    accepted: true,
  },
  {
    name: "a space inside",
    links: link("https://example.org/a b"),
    accepted: true,
  },
  {
    name: "2,048 characters",
    links: link(base + "a".repeat(2048 - base.length)),
    accepted: true,
  },
  {
    name: "2,049 characters",
    links: link(base + "a".repeat(2049 - base.length)),
    accepted: false,
  },
  {
    name: "an address that is too long once encoded",
    links: link(base + "ä".repeat(1000)),
    accepted: false,
  },
  { name: "no address", links: link(""), accepted: false },
  { name: "only spaces", links: link("   "), accepted: false },
  { name: "no scheme", links: link("example.org"), accepted: false },
  {
    name: "a scheme-relative address",
    links: link("//example.org"),
    accepted: false,
  },
  { name: "ftp", links: link("ftp://example.org/file"), accepted: false },
  { name: "javascript", links: link("javascript:alert(1)"), accepted: false },
  { name: "data", links: link("data:text/html,x"), accepted: false },
  { name: "one slash", links: link("https:/example.org"), accepted: false },
  { name: "no host", links: link("https:///a"), accepted: false },
  {
    name: "a bad port",
    links: link("https://example.org:99999"),
    accepted: false,
  },
  { name: "a user", links: link("https://user@example.org"), accepted: false },
  {
    name: "a user and a password",
    links: link("https://user:pass@example.org"),
    accepted: false,
  },
  {
    name: "an empty user",
    links: link("https://@example.org"),
    accepted: false,
  },
  {
    name: "a backslash",
    links: link("https://example.org\\@other.org"),
    accepted: false,
  },
  {
    name: "a tab inside",
    links: link("https://exam\tple.org"),
    accepted: false,
  },
  {
    name: "a line break inside",
    links: link("https://example.org/\na"),
    accepted: false,
  },
  {
    name: "a null character",
    links: link("https://example.org/\u0000"),
    accepted: false,
  },
  {
    name: "a delete character",
    links: link("https://example.org/\u007f"),
    accepted: false,
  },
  { name: "no label", links: link(base, ""), accepted: false },
  { name: "a label of spaces", links: link(base, "  "), accepted: false },
  {
    name: "a label of 100 characters",
    links: link(base, "a".repeat(100)),
    accepted: true,
  },
  {
    name: "a label of 101 characters",
    links: link(base, "a".repeat(101)),
    accepted: false,
  },
  {
    name: "20 links",
    links: Array.from({ length: 20 }, () => link(base)[0]!),
    accepted: true,
  },
  {
    name: "21 links",
    links: Array.from({ length: 21 }, () => link(base)[0]!),
    accepted: false,
  },
  {
    name: "one bad link among good ones",
    links: [...link(base), ...link("ftp://example.org")],
    accepted: false,
  },
];

for (const row of rows)
  test(`an event, a post and the post editor ${row.accepted ? "accept" : "refuse"} ${row.name}`, () => {
    expect({
      event: eventPatch.safeParse({
        boardRevision: 1,
        eventRevision: 1,
        links: row.links,
      }).success,
      post: postPatch.safeParse({
        boardRevision: 1,
        postRevision: 1,
        links: row.links,
      }).success,
      editor: validPostLinks(row.links),
    }).toEqual({
      event: row.accepted,
      post: row.accepted,
      editor: row.accepted,
    });
  });
