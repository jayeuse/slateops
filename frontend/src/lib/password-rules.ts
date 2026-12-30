import type { PasswordRules } from "./auth-api";

// Mirrors validate_password in
// backend/app/systems/manage/workspace/security_policy.py: Python len() counts
// code points; str.isupper()/islower() follow the Unicode Uppercase and
// Lowercase properties; str.isdigit() is Decimal plus Numeric_Type=Digit.
const UPPERCASE = /^\p{Uppercase}$/u;
const LOWERCASE = /^\p{Lowercase}$/u;
const DIGIT =
  /^[\p{Nd}\u00B2-\u00B3\u00B9\u1369-\u1371\u19DA\u2070\u2074-\u2079\u2080-\u2089\u2460-\u2468\u2474-\u247C\u2488-\u2490\u24EA\u24F5-\u24FD\u24FF\u2776-\u277E\u2780-\u2788\u278A-\u2792\u{10A40}-\u{10A43}\u{10E60}-\u{10E68}\u{11052}-\u{1105A}\u{1F100}-\u{1F10A}]$/u;

export type PasswordRuleId = "length" | "mixed_case" | "number";

export type PasswordRuleState = {
  id: PasswordRuleId;
  label: string;
  met: boolean;
};

/** One line per active rule, with its state for the password typed so far. */
export function passwordRuleStates(
  rules: PasswordRules,
  password: string,
): PasswordRuleState[] {
  const characters = Array.from(password);
  const states: PasswordRuleState[] = [
    {
      id: "length",
      label: `${rules.minLength} characters or more`,
      met:
        characters.length >= rules.minLength &&
        characters.length <= rules.maxLength,
    },
  ];
  if (rules.mixedCase)
    states.push({
      id: "mixed_case",
      label: "A capital and a small letter",
      met:
        characters.some((character) => UPPERCASE.test(character)) &&
        characters.some((character) => LOWERCASE.test(character)),
    });
  if (rules.number)
    states.push({
      id: "number",
      label: "A number",
      met: characters.some((character) => DIGIT.test(character)),
    });
  return states;
}

export function ruleStateText(met: boolean): string {
  return met ? "Met" : "Not met yet";
}

function joinWithAnd(items: string[]): string {
  if (items.length <= 1) return items[0] ?? "";
  return `${items.slice(0, -1).join(", ")}, and ${items.at(-1)}`;
}

/** The in-page refusal before the request: every broken rule is named. */
export function passwordRuleFailure(
  rules: PasswordRules,
  password: string,
): string | null {
  const length = Array.from(password).length;
  if (length > rules.maxLength)
    return `Use at most ${rules.maxLength} characters.`;
  const unmet: string[] = [];
  if (length < rules.minLength)
    unmet.push(`${rules.minLength} characters or more`);
  const states = passwordRuleStates(rules, password);
  const met = (id: PasswordRuleId) =>
    states.find((state) => state.id === id)?.met === true;
  if (rules.mixedCase && !met("mixed_case"))
    unmet.push("a capital and a small letter");
  if (rules.number && !met("number")) unmet.push("a number");
  if (unmet.length === 0) return null;
  return `Use ${joinWithAnd(unmet)}.`;
}
