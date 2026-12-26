import { expect, test } from "@playwright/test";
import {
  buildField,
  FieldSettings,
} from "../../../src/components/systems/sandbox/components/designer-field-settings";
import type { Field } from "../../../src/components/systems/sandbox/domain/model";
import {
  fieldDefaultMatches,
  validateFieldValue,
} from "../../../src/components/systems/sandbox/domain/field-validation";
import { staticMarkup } from "./static-markup";

// Each field type renders its own settings branch. A branch that throws at
// render crashes the whole Sandbox designer when such a field is selected or
// its type is changed: the User note once used a Field part outside a Field
// root. Each row renders one branch and checks the controls only it offers.
for (const row of [
  {
    type: "Checkbox",
    shown: ["Status checked by default"],
    hidden: ["Status default value"],
  },
  {
    type: "User",
    shown: ["No default: each record sets its user."],
    hidden: ["Status default value"],
  },
  {
    type: "Select",
    shown: ["Status default value", "Status choices"],
    hidden: ["Status maximum length"],
  },
  {
    type: "Text",
    shown: ["Status default value", "Status maximum length"],
    hidden: ["Status minimum"],
  },
  {
    type: "Number",
    shown: ["Status minimum", "Status maximum", "Status step"],
    hidden: ["Status maximum length"],
  },
  {
    type: "Date",
    shown: ["Status earliest", "Status latest"],
    hidden: ["Status minimum"],
  },
]) {
  test(`${row.type} field settings render their own controls`, () => {
    const markup = staticMarkup(FieldSettings, {
      field: {
        id: "sample-field-Status",
        name: "Status",
        type: row.type,
        required: false,
        value: "",
        options: row.type === "Select" ? "Open\nClosed" : "",
        closed: false,
      },
      index: 0,
      count: 1,
      onSave: async () => ({ ok: true, value: undefined }),
      onMove: async () => ({ ok: true, value: undefined }),
      onLifecycle: async () => ({ ok: true, value: undefined }),
      titleFieldId: null,
      draftId: `field-settings-${row.type}`,
      onDraftStateChange: () => {},
    });
    for (const text of row.shown) expect(markup).toContain(text);
    for (const text of row.hidden) expect(markup).not.toContain(text);
  });
}

/** Amount's settings, saved as `type`, beside the type it was published as. */
function amountSettings(
  type: string,
  publishedType: "Number" | "Integer" | "Text" | null,
) {
  return staticMarkup(FieldSettings, {
    field: {
      id: "sample-field-Amount",
      name: "Amount",
      type,
      required: false,
      value: "",
      options: "",
      closed: false,
    },
    index: 0,
    count: 1,
    onSave: async () => ({ ok: true, value: undefined }),
    onMove: async () => ({ ok: true, value: undefined }),
    onLifecycle: async () => ({ ok: true, value: undefined }),
    titleFieldId: null,
    draftId: "field-settings-published-type",
    onDraftStateChange: () => {},
    publishedType,
  });
}

// UX-C11: a type that differs from the published type warns under the select,
// with the choice to keep the published type, in the type's screen words.
for (const row of [
  {
    name: "Number",
    publishedType: "Number" as const,
    notice: "Published as Number; publish will refuse this change.",
    keep: "Keep Number",
  },
  {
    name: "Integer",
    publishedType: "Integer" as const,
    notice: "Published as Whole number; publish will refuse this change.",
    keep: "Keep Whole number",
  },
]) {
  test(`a Text field published as ${row.name} warns under its type with ${row.keep}`, () => {
    const markup = amountSettings("Text", row.publishedType);
    expect(markup).toContain(row.notice);
    expect(markup).toContain(`>${row.keep}</button>`);
    expect(markup.indexOf(row.notice)).toBeGreaterThan(
      markup.indexOf("Amount field type"),
    );
    expect(markup.indexOf(row.notice)).toBeLessThan(markup.indexOf("Required"));
  });
}

// UX-C11: no notice when the type matches, or when nothing is published with
// this (module id, field id) pair.
for (const row of [
  { name: "the type it was published as", publishedType: "Text" as const },
  { name: "no published type", publishedType: null },
]) {
  test(`a field with ${row.name} shows no published type notice`, () => {
    const markup = amountSettings("Text", row.publishedType);
    expect(markup).not.toContain("Published as");
    expect(markup).not.toContain("Keep ");
  });
}

// Field settings save Date/Time bounds by instant, not by text: a bound
// written with +02:00 can come before a later-looking bound written in UTC.

const field: Field = {
  id: "sample-field-Request number",
  name: "Request number",
  type: "Date/Time",
  required: true,
  value: "",
  options: "",
  closed: false,
};

function draft(bounds: {
  defaultValue: string;
  earliest: string;
  latest: string;
}): Parameters<typeof buildField>[1] {
  return {
    name: "Request number",
    description: "",
    type: "Date/Time",
    required: true,
    options: "",
    maxLength: "",
    min: "",
    max: "",
    step: "",
    checked: false,
    ...bounds,
  };
}

for (const row of [
  {
    name: "an earliest bound at +02:00 before a UTC latest bound saves",
    bounds: {
      defaultValue: "2025-01-01T01:00:00+02:00",
      earliest: "2025-01-01T01:00:00+02:00",
      latest: "2025-01-01T00:00:00Z",
    },
    expected: {
      ...field,
      description: "",
      value: "2025-01-01T01:00:00+02:00",
      config: {
        kind: "datetime",
        defaultValue: "2025-01-01T01:00:00+02:00",
        earliest: "2025-01-01T01:00:00+02:00",
        latest: "2025-01-01T00:00:00Z",
      },
    },
  },
  {
    name: "an earliest bound after the latest bound as an instant is refused",
    bounds: {
      defaultValue: "",
      earliest: "2025-01-01T00:00:00Z",
      latest: "2025-01-01T01:00:00+02:00",
    },
    expected: "Earliest value cannot be after latest value.",
  },
  {
    name: "a default value after the latest bound is refused",
    bounds: {
      defaultValue: "2025-01-01T03:00:00+02:00",
      earliest: "2025-01-01T01:00:00+02:00",
      latest: "2025-01-01T00:00:00Z",
    },
    expected: "Default value must be within the earliest and latest limits.",
  },
]) {
  test(`Date/Time field settings: ${row.name}`, () => {
    expect(buildField(field, draft(row.bounds))).toEqual(row.expected);
  });
}

// bug V2B5: the live record rule (`_valid_url` on the server) decides, so a
// link that Publish would refuse is refused where it is typed.
for (const [link, valid] of [
  ["https://example.com/a?b=c", true],
  ["https://example.com/a b", false],
  ["https://.example.com", false],
  ["ftp://example.com", false],
] as const) {
  test(`a URL default of ${link} is ${valid ? "saved" : "refused"} and ${valid ? "passes" : "fails"} the design check`, () => {
    const url: Field = {
      ...field,
      type: "URL",
      config: { kind: "url", defaultValue: link },
    };
    const built = buildField(url, {
      ...draft({ defaultValue: link, earliest: "", latest: "" }),
      type: "URL",
    });
    if (valid) expect(built).toMatchObject({ config: { defaultValue: link } });
    else expect(built).toBe("Enter a valid HTTP or HTTPS URL.");
    expect(fieldDefaultMatches(url)).toBe(valid);
  });
}

test("a day that does not exist is refused at once, with a time too", () => {
  const visit = (kind: "date" | "datetime"): Field => ({
    id: "visit",
    name: "Visit",
    type: kind === "date" ? "Date" : "Date/Time",
    required: false,
    value: "",
    options: "",
    closed: false,
    config: { kind, defaultValue: null },
  });
  expect(validateFieldValue(visit("date"), "2026-02-31")).toBe(
    "Visit must be a valid date",
  );
  expect(validateFieldValue(visit("datetime"), "2026-02-31T10:00")).toBe(
    "Visit must be a valid date",
  );
  for (const value of [
    "2026-02-28T10:00",
    "2026-02-28T10:00:30Z",
    "2026-02-28T10:00:30.5+08:00",
  ])
    expect(validateFieldValue(visit("datetime"), value)).toBeNull();
});
