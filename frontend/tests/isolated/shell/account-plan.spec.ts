import { expect, test } from "@playwright/test";

import {
  getMyPlan,
  type AccountPlan,
} from "../../../src/components/systems/platform/adapters/plan-api";
import { planStateWords } from "../../../src/components/settings/domain/plan";
import { editionPriceWords } from "../../../src/components/systems/manage/domain/license-rules";
import { installFetch } from "../helpers/fake-fetch";

// The Plan section of Account settings (docs/specs/cloud-accounts.md, P8):
// the answer it accepts and the words after the name of the level.

const plan: AccountPlan = {
  level: "office",
  name: "Office",
  phase: "active",
  starts: "2026-12-01",
  ends: "2027-01-31",
  grace_ends: "2027-02-14",
  warning_ends: "2027-03-16",
  features: ["opencomms"],
  limits: [
    { limit: "seats", allowed: 25, used: 3 },
    { limit: "records", allowed: null, used: 40 },
  ],
  own_organization: {
    id: "00000000-0000-4000-8000-000000000701",
    name: "Northstar",
  },
  read_only: false,
  plans: [
    {
      level: "headquarters",
      name: "Headquarters",
      monthly_usd: 129,
      yearly_usd: 1290,
      seats: 100,
      guests: 200,
    },
  ],
};
const day = (value: string) => `<${value}>`;

test("the words after the level name the day that matters in each phase", () => {
  const words = (change: Partial<AccountPlan>) =>
    planStateWords({ ...plan, ...change }, day);
  expect(words({ phase: "active" })).toBe("until <2027-01-31>");
  expect(words({ phase: "active", ends: null })).toBeNull();
  expect(words({ phase: "grace" })).toBe(
    "ended <2027-01-31>, renew by <2027-02-14>",
  );
  expect(words({ phase: "warning" })).toBe(
    "ended <2027-01-31>, becomes Free on <2027-03-16>",
  );
  expect(words({ phase: "ended" })).toBe("your license ended <2027-01-31>");
  expect(words({ phase: "none" })).toBe("your license starts <2026-12-01>");
  expect(words({ phase: "none", starts: null, ends: null })).toBeNull();
});

test("a yearly price of a thousand dollars or more keeps its separator", () => {
  expect(editionPriceWords(plan.plans[0]!)).toBe(
    "$129 a month or $1,290 a year · 100 people",
  );
});

test("the plan read refuses an answer with an unknown level", async () => {
  let body: unknown = plan;
  installFetch(
    () =>
      new Response(JSON.stringify(body), {
        headers: { "Content-Type": "application/json" },
      }),
  );
  await expect(getMyPlan()).resolves.toEqual(plan);
  body = { ...plan, level: "desk" };
  await expect(getMyPlan()).rejects.toThrow();
});
