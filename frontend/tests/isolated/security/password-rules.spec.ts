import { expect, test } from "@playwright/test";

import type { PasswordRules, SessionRules } from "../../../src/lib/auth-api";
import {
  passwordRuleFailure,
  passwordRuleStates,
} from "../../../src/lib/password-rules";
import { sessionRuleSentences } from "../../../src/components/settings/components/session-rules";

// Rules of readable password and session rules (R16, A-1, A-3): the page's
// checks mirror validate_password in
// backend/app/systems/manage/workspace/security_policy.py, and the session
// sentences say each limit in the shortest readable unit.

function rules(changes: Partial<PasswordRules> = {}): PasswordRules {
  return {
    minLength: 12,
    maxLength: 128,
    mixedCase: true,
    number: true,
    ...changes,
  };
}

function sessionRules(changes: Partial<SessionRules> = {}): SessionRules {
  return {
    quietMinutes: 60,
    longestMinutes: null,
    mostSessions: null,
    ...changes,
  };
}

test("active rules list one line each with its own label", () => {
  expect(
    passwordRuleStates(rules({ mixedCase: false, number: false }), ""),
  ).toEqual([{ id: "length", label: "12 characters or more", met: false }]);
  expect(passwordRuleStates(rules(), "a")).toEqual([
    { id: "length", label: "12 characters or more", met: false },
    { id: "mixed_case", label: "A capital and a small letter", met: false },
    { id: "number", label: "A number", met: false },
  ]);
});

test("the length rule counts code points and checks both edges", () => {
  const edges = rules({
    minLength: 12,
    maxLength: 12,
    mixedCase: false,
    number: false,
  });
  expect(passwordRuleStates(edges, "a".repeat(11))[0]?.met).toBe(false);
  expect(passwordRuleStates(edges, "a".repeat(12))[0]?.met).toBe(true);
  expect(passwordRuleStates(edges, "a".repeat(13))[0]?.met).toBe(false);
  // Python len() counts code points: 12 emoji are 12 characters, not 24.
  expect(passwordRuleStates(edges, "😀".repeat(12))[0]?.met).toBe(true);
});

test("mixed case and numbers follow the server's Unicode definitions", () => {
  // É/é, Δ/δ and Д/д are cased letters, as Python's isupper()/islower() see them.
  for (const [upper, lower] of [
    ["É", "é"],
    ["Δ", "δ"],
    ["Д", "д"],
  ] as const) {
    const password = `${upper}${lower}${"a".repeat(10)}1`;
    expect(
      passwordRuleStates(rules(), password).find(
        (state) => state.id === "mixed_case",
      )?.met,
      `${upper}${lower}`,
    ).toBe(true);
  }
  expect(
    passwordRuleStates(rules(), "abcdefghijkl").find(
      (state) => state.id === "mixed_case",
    )?.met,
  ).toBe(false);
  // Arabic-Indic ٠, Devanagari २ and superscript ² are digits in Python too.
  for (const digit of ["٠", "२", "²"])
    expect(
      passwordRuleStates(rules(), `abcdefghijk${digit}`).find(
        (state) => state.id === "number",
      )?.met,
      digit,
    ).toBe(true);
  expect(
    passwordRuleStates(rules(), "abcdefghijkl").find(
      (state) => state.id === "number",
    )?.met,
  ).toBe(false);
});

test("a refused password names every rule it breaks", () => {
  expect(passwordRuleFailure(rules(), "short")).toBe(
    "Use 12 characters or more, a capital and a small letter, and a number.",
  );
  expect(passwordRuleFailure(rules(), "abcdefghijkl")).toBe(
    "Use a capital and a small letter, and a number.",
  );
  expect(passwordRuleFailure(rules(), "ABCDEFGHIJKL1")).toBe(
    "Use a capital and a small letter.",
  );
  expect(passwordRuleFailure(rules(), "Abcdefghijkl")).toBe("Use a number.");
  expect(passwordRuleFailure(rules(), `Aa1${"a".repeat(126)}`)).toBe(
    "Use at most 128 characters.",
  );
  expect(passwordRuleFailure(rules({ number: false }), "short")).toBe(
    "Use 12 characters or more, and a capital and a small letter.",
  );
  expect(passwordRuleFailure(rules(), "A long enough pass1")).toBeNull();
});

test("session sentences use minutes, hours or days, whichever is shortest", () => {
  expect(sessionRuleSentences(sessionRules())).toEqual([
    "You are signed out after 1 hour without activity.",
  ]);
  expect(sessionRuleSentences(sessionRules({ quietMinutes: 1 }))).toEqual([
    "You are signed out after 1 minute without activity.",
  ]);
  expect(sessionRuleSentences(sessionRules({ quietMinutes: 45 }))).toEqual([
    "You are signed out after 45 minutes without activity.",
  ]);
  expect(sessionRuleSentences(sessionRules({ quietMinutes: 90 }))).toEqual([
    "You are signed out after 90 minutes without activity.",
  ]);
  expect(sessionRuleSentences(sessionRules({ quietMinutes: 1440 }))).toEqual([
    "You are signed out after 1 day without activity.",
  ]);
});

test("session sentences include each limit only when the server sets it", () => {
  expect(
    sessionRuleSentences(
      sessionRules({ longestMinutes: 43200, mostSessions: 5 }),
    ),
  ).toEqual([
    "You are signed out after 1 hour without activity.",
    "A sign-in ends after 30 days.",
    "You can have 5 sign-ins at the same time.",
  ]);
  expect(
    sessionRuleSentences(
      sessionRules({ longestMinutes: 120, mostSessions: 1 }),
    ),
  ).toEqual([
    "You are signed out after 1 hour without activity.",
    "A sign-in ends after 2 hours.",
    "You can have 1 sign-in at the same time.",
  ]);
});
