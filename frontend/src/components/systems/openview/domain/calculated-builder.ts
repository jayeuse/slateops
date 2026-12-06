import type { DepartmentLinkField } from "../adapters/calculated-links-api";
import {
  linkInsertables,
  operandOptions,
  type CalculatedFieldLike,
} from "./calculated-expression";

// Pure domain helpers for the calculated-field "Build" view
// (docs/specs/automations-calculated-fields-ui.md section 2b and
// automations-calculated-fields.md section 2). Parses ONLY the server's
// stored id form (`{f:<uuid>}`, `{l:<link>:in|out[:<field>]}`), emits editor
// display names with explicit left-to-right parentheses, and builds the
// dropdown options from `operandOptions` and `linkInsertables`.

export type BuilderOperator = "+" | "-" | "*" | "/";
export type BuilderAggregateFunction = "SUM" | "COUNT" | "MIN" | "MAX";

export type BuilderOperand =
  | { kind: "field"; fieldId: string }
  | { kind: "number"; value: string }
  | {
      kind: "aggregate";
      fn: BuilderAggregateFunction;
      linkId: string;
      direction: "in" | "out";
      fieldId: string | null;
    };

export type BuilderStep = {
  operator: BuilderOperator;
  operand: BuilderOperand;
};

export type BuilderChainFormula = {
  kind: "chain";
  first: BuilderOperand;
  steps: BuilderStep[];
};

export type BuilderLookupFormula = {
  kind: "lookup";
  linkId: string;
  fieldId: string;
};

export type BuilderFormula = BuilderChainFormula | BuilderLookupFormula;

export type BuilderOperandDraft =
  | { kind: "field"; fieldId: string }
  | { kind: "number"; value: string }
  | {
      kind: "aggregate";
      fn: BuilderAggregateFunction;
      linkId: string;
      direction: "in" | "out";
      fieldId: string;
    };

export type BuilderStepDraft = {
  key: string;
  operator: BuilderOperator;
  operand: BuilderOperandDraft;
};

export type BuilderDraft =
  | {
      kind: "chain";
      first: BuilderOperandDraft;
      steps: BuilderStepDraft[];
    }
  | {
      kind: "lookup";
      linkId: string;
      fieldId: string;
    };

export type BuilderFieldOption = {
  id: string;
  name: string;
};

export type BuilderAggregateLinkOption = {
  linkId: string;
  direction: "in" | "out";
  linkLabel: string;
  allowsCount: boolean;
  fields: BuilderFieldOption[];
};

export type BuilderLookupLinkOption = {
  linkId: string;
  linkLabel: string;
  fields: BuilderFieldOption[];
};

export type BuilderCatalog = {
  localOperands: BuilderFieldOption[];
  aggregateLinks: BuilderAggregateLinkOption[];
  lookupLinks: BuilderLookupLinkOption[];
};

export type ParseStoredFormulaResult =
  { ok: true; formula: BuilderFormula } | { ok: false; reason: string };

export type SentencePart = {
  text: string;
  kind: "plain" | "name" | "missing";
};

export const BUILDER_OPERATOR_OPTIONS: readonly {
  value: BuilderOperator;
  label: string;
  word: string;
}[] = [
  { value: "+", label: "plus (+)", word: "plus" },
  { value: "-", label: "minus (-)", word: "minus" },
  { value: "*", label: "times (×)", word: "times" },
  { value: "/", label: "divided by (÷)", word: "divided by" },
];

export const BUILDER_OPERATOR_WORDS: Record<BuilderOperator, string> = {
  "+": "plus",
  "-": "minus",
  "*": "times",
  "/": "divided by",
};

export const BUILDER_AGGREGATE_OPTIONS: readonly {
  value: BuilderAggregateFunction;
  label: string;
}[] = [
  { value: "SUM", label: "Total of" },
  { value: "COUNT", label: "Number of" },
  { value: "MIN", label: "Smallest of" },
  { value: "MAX", label: "Largest of" },
];

export const BUILDER_AGGREGATE_LABELS: Record<
  BuilderAggregateFunction,
  string
> = {
  SUM: "Total of",
  COUNT: "Number of",
  MIN: "Smallest of",
  MAX: "Largest of",
};

const RESULT_TYPE_LABELS: Record<string, string> = {
  text: "Text",
  long_text: "Long text",
  email: "Email",
  url: "Web link",
  number: "Number",
  decimal: "Number",
  int: "Whole number",
  boolean: "Checkbox",
  date: "Date",
  datetime: "Date and time",
  select: "Choice list",
  user: "Person",
  calculated: "Calculated",
};

export function formatResultTypeLabel(resultType: string): string {
  return RESULT_TYPE_LABELS[resultType] ?? resultType;
}

const VALID_NUMBER_RE = /^\d+(?:\.\d+)?$/;
const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isValidBuilderNumber(value: string): boolean {
  return VALID_NUMBER_RE.test(value.trim());
}

/**
 * Builds the dropdown catalog for the builder strictly from `operandOptions`
 * and `linkInsertables` so only server-accepted fields and links appear.
 */
export function buildBuilderCatalog({
  moduleId,
  departmentId,
  fields,
  selfId,
  links = [],
  modules = [],
  fieldsByModule = {},
}: {
  moduleId: string;
  departmentId?: string;
  fields: readonly CalculatedFieldLike[];
  selfId?: string;
  links?: readonly Pick<
    DepartmentLinkField,
    | "id"
    | "moduleId"
    | "name"
    | "targetModuleId"
    | "multipleTargets"
    | "isDeleted"
  >[];
  modules?: readonly { id: string; name: string; departmentId?: string }[];
  fieldsByModule?: Readonly<Record<string, readonly CalculatedFieldLike[]>>;
}): BuilderCatalog {
  const localOperands = operandOptions(fields, selfId).map((field) => ({
    id: field.id,
    name: field.name,
  }));

  if (links.length === 0) {
    return { localOperands, aggregateLinks: [], lookupLinks: [] };
  }

  const insertables = linkInsertables({
    moduleId,
    departmentId,
    links,
    fieldsByModule,
    modules,
  });

  const aggMap = new Map<string, BuilderAggregateLinkOption>();
  const lookupMap = new Map<string, BuilderLookupLinkOption>();

  for (const item of insertables) {
    const parts = item.id.split(":");
    if (item.kind === "count" && parts.length === 2) {
      const [linkId] = parts;
      const linkLabel = item.snippet.slice("COUNT({".length, -2);
      const key = `${linkId}:in`;
      const existing = aggMap.get(key);
      if (existing) {
        existing.allowsCount = true;
      } else {
        aggMap.set(key, {
          linkId,
          direction: "in",
          linkLabel,
          allowsCount: true,
          fields: [],
        });
      }
      continue;
    }

    if (item.kind === "rollup" && parts.length === 3) {
      const [linkId, directionRaw, fieldId] = parts;
      const direction = directionRaw === "out" ? "out" : "in";
      const inside = item.snippet.slice("SUM({".length, -2);
      const arrowIndex = inside.indexOf(" → ");
      const linkLabel = arrowIndex >= 0 ? inside.slice(0, arrowIndex) : inside;
      const fieldName =
        arrowIndex >= 0 ? inside.slice(arrowIndex + 3) : fieldId;
      const key = `${linkId}:${direction}`;
      const existing = aggMap.get(key);
      if (existing) {
        existing.fields.push({ id: fieldId, name: fieldName });
      } else {
        aggMap.set(key, {
          linkId,
          direction,
          linkLabel,
          allowsCount: false,
          fields: [{ id: fieldId, name: fieldName }],
        });
      }
      continue;
    }

    if (item.kind === "lookup" && parts.length === 3) {
      const [linkId, , fieldId] = parts;
      const inside = item.snippet.slice(1, -1);
      const arrowIndex = inside.indexOf(" → ");
      const linkLabel = arrowIndex >= 0 ? inside.slice(0, arrowIndex) : inside;
      const fieldName =
        arrowIndex >= 0 ? inside.slice(arrowIndex + 3) : fieldId;
      const existing = lookupMap.get(linkId);
      if (existing) {
        existing.fields.push({ id: fieldId, name: fieldName });
      } else {
        lookupMap.set(linkId, {
          linkId,
          linkLabel,
          fields: [{ id: fieldId, name: fieldName }],
        });
      }
    }
  }

  return {
    localOperands,
    aggregateLinks: [...aggMap.values()],
    lookupLinks: [...lookupMap.values()],
  };
}

// ---------------------------------------------------------------------------
// Recursive-descent parser for stored id form (`{f:..}`, `{l:..}`)
// ---------------------------------------------------------------------------

type StoredToken =
  | { kind: "number"; value: string }
  | { kind: "field"; fieldId: string }
  | {
      kind: "path";
      linkId: string;
      direction: "in" | "out";
      fieldId: string | null;
    }
  | { kind: "word"; text: string }
  | { kind: "op"; text: BuilderOperator }
  | { kind: "open" | "close" | "comma" | "end"; text: string };

type StoredAst =
  | { kind: "number"; value: string }
  | { kind: "field"; fieldId: string }
  | {
      kind: "path";
      linkId: string;
      direction: "in" | "out";
      fieldId: string | null;
    }
  | { kind: "negate"; operand: StoredAst }
  | {
      kind: "binary";
      operator: BuilderOperator;
      left: StoredAst;
      right: StoredAst;
    }
  | { kind: "call"; fn: string; args: StoredAst[] };

class StoredParseRefused extends Error {
  constructor(readonly reason: string) {
    super(reason);
  }
}

function isDigit(char: string | undefined): boolean {
  return char !== undefined && char >= "0" && char <= "9";
}

function tokenizeStored(text: string): StoredToken[] {
  const tokens: StoredToken[] = [];
  let index = 0;
  while (index < text.length) {
    const char = text[index]!;
    if (/\s/.test(char)) {
      index += 1;
      continue;
    }
    if (isDigit(char)) {
      let end = index;
      while (isDigit(text[end])) end += 1;
      if (text[end] === "." && isDigit(text[end + 1])) {
        end += 1;
        while (isDigit(text[end])) end += 1;
      } else if (text[end] === "." || text[end] === ",") {
        throw new StoredParseRefused("The builder cannot show this formula.");
      }
      tokens.push({ kind: "number", value: text.slice(index, end) });
      index = end;
      continue;
    }
    if (char === "{") {
      const end = text.indexOf("}", index);
      if (end < 0) {
        throw new StoredParseRefused("The builder cannot show this formula.");
      }
      const raw = text.slice(index + 1, end).trim();
      if (raw.startsWith("f:")) {
        const fieldId = raw.slice(2).trim().toLowerCase();
        if (!UUID_RE.test(fieldId)) {
          throw new StoredParseRefused(
            "It uses a field the builder cannot show.",
          );
        }
        tokens.push({ kind: "field", fieldId });
      } else if (raw.startsWith("l:")) {
        const parts = raw.slice(2).split(":");
        const linkId = parts[0]?.trim().toLowerCase() ?? "";
        const direction = parts[1];
        if (parts.length === 2 && direction === "in" && UUID_RE.test(linkId)) {
          tokens.push({ kind: "path", linkId, direction: "in", fieldId: null });
        } else if (
          parts.length === 3 &&
          (direction === "in" || direction === "out") &&
          UUID_RE.test(linkId) &&
          UUID_RE.test(parts[2]?.trim() ?? "")
        ) {
          tokens.push({
            kind: "path",
            linkId,
            direction,
            fieldId: parts[2]!.trim().toLowerCase(),
          });
        } else {
          throw new StoredParseRefused(
            "It uses a linked field the builder cannot show.",
          );
        }
      } else {
        throw new StoredParseRefused(
          "It uses a reference the builder cannot show.",
        );
      }
      index = end + 1;
      continue;
    }
    if (/[a-zA-Z_]/.test(char)) {
      let end = index;
      while (end < text.length && /[a-zA-Z0-9_]/.test(text[end]!)) end += 1;
      tokens.push({ kind: "word", text: text.slice(index, end) });
      index = end;
      continue;
    }
    if (char === "+" || char === "-" || char === "*" || char === "/") {
      tokens.push({ kind: "op", text: char });
      index += 1;
      continue;
    }
    if (char === "(" || char === ")") {
      tokens.push({ kind: char === "(" ? "open" : "close", text: char });
      index += 1;
      continue;
    }
    if (char === ",") {
      tokens.push({ kind: "comma", text: "," });
      index += 1;
      continue;
    }
    throw new StoredParseRefused("The builder cannot show this formula.");
  }
  tokens.push({ kind: "end", text: "" });
  return tokens;
}

class StoredAstParser {
  private position = 0;

  constructor(private readonly tokens: StoredToken[]) {}

  private peek(): StoredToken {
    return this.tokens[this.position] ?? { kind: "end", text: "" };
  }

  private take(): StoredToken {
    const token = this.peek();
    this.position += 1;
    return token;
  }

  parse(): StoredAst {
    const node = this.expression();
    if (this.peek().kind !== "end") {
      throw new StoredParseRefused("The builder cannot show this formula.");
    }
    return node;
  }

  private expression(): StoredAst {
    let node = this.term();
    for (;;) {
      const next = this.peek();
      if (next.kind !== "op" || (next.text !== "+" && next.text !== "-")) {
        return node;
      }
      this.take();
      node = {
        kind: "binary",
        operator: next.text,
        left: node,
        right: this.term(),
      };
    }
  }

  private term(): StoredAst {
    let node = this.unary();
    for (;;) {
      const next = this.peek();
      if (next.kind !== "op" || (next.text !== "*" && next.text !== "/")) {
        return node;
      }
      this.take();
      node = {
        kind: "binary",
        operator: next.text,
        left: node,
        right: this.unary(),
      };
    }
  }

  private unary(): StoredAst {
    const next = this.peek();
    if (next.kind === "op" && next.text === "-") {
      this.take();
      return { kind: "negate", operand: this.unary() };
    }
    return this.primary();
  }

  private primary(): StoredAst {
    const token = this.take();
    if (token.kind === "number") {
      return { kind: "number", value: token.value };
    }
    if (token.kind === "field") {
      return { kind: "field", fieldId: token.fieldId };
    }
    if (token.kind === "path") {
      return {
        kind: "path",
        linkId: token.linkId,
        direction: token.direction,
        fieldId: token.fieldId,
      };
    }
    if (token.kind === "open") {
      const inner = this.expression();
      if (this.take().kind !== "close") {
        throw new StoredParseRefused("The builder cannot show this formula.");
      }
      return inner;
    }
    if (token.kind === "word" && this.peek().kind === "open") {
      this.take();
      const args: StoredAst[] = [];
      if (this.peek().kind !== "close") {
        args.push(this.expression());
        while (this.peek().kind === "comma") {
          this.take();
          args.push(this.expression());
        }
      }
      if (this.take().kind !== "close") {
        throw new StoredParseRefused("The builder cannot show this formula.");
      }
      return { kind: "call", fn: token.text.toUpperCase(), args };
    }
    throw new StoredParseRefused("The builder cannot show this formula.");
  }
}

const BUILDER_AGGREGATE_SET: ReadonlySet<string> = new Set([
  "SUM",
  "COUNT",
  "MIN",
  "MAX",
]);

function astNodeToAtom(
  node: StoredAst,
  catalog: BuilderCatalog | undefined,
): BuilderOperand {
  if (node.kind === "number") {
    return { kind: "number", value: node.value };
  }
  if (node.kind === "field") {
    if (catalog) {
      const matched = catalog.localOperands.find(
        (item) => item.id.toLowerCase() === node.fieldId,
      );
      if (!matched) {
        throw new StoredParseRefused(
          "It uses a field the builder cannot show.",
        );
      }
      return { kind: "field", fieldId: matched.id };
    }
    return { kind: "field", fieldId: node.fieldId };
  }
  if (node.kind === "negate") {
    throw new StoredParseRefused(
      "It uses a negative sign in a way the builder cannot show.",
    );
  }
  if (node.kind === "path") {
    throw new StoredParseRefused(
      "It uses a linked field in a way the builder cannot show.",
    );
  }
  if (node.kind === "call") {
    if (!BUILDER_AGGREGATE_SET.has(node.fn) || node.args.length !== 1) {
      throw new StoredParseRefused(
        "It uses a function the builder cannot show.",
      );
    }
    const arg = node.args[0]!;
    if (arg.kind !== "path") {
      throw new StoredParseRefused(
        "It uses a function the builder cannot show.",
      );
    }
    const fn = node.fn as BuilderAggregateFunction;
    if (fn === "COUNT") {
      if (arg.direction !== "in" || arg.fieldId !== null) {
        throw new StoredParseRefused(
          "COUNT only works on an incoming link without a field.",
        );
      }
      if (catalog) {
        const matchedLink = catalog.aggregateLinks.find(
          (link) =>
            link.linkId.toLowerCase() === arg.linkId &&
            link.direction === "in" &&
            link.allowsCount,
        );
        if (!matchedLink) {
          throw new StoredParseRefused(
            "It uses a linked field the builder cannot show.",
          );
        }
        return {
          kind: "aggregate",
          fn: "COUNT",
          linkId: matchedLink.linkId,
          direction: "in",
          fieldId: null,
        };
      }
      return {
        kind: "aggregate",
        fn: "COUNT",
        linkId: arg.linkId,
        direction: "in",
        fieldId: null,
      };
    }

    if (arg.fieldId === null) {
      throw new StoredParseRefused(
        "It uses a function the builder cannot show.",
      );
    }
    if (catalog) {
      const matchedLink = catalog.aggregateLinks.find(
        (link) =>
          link.linkId.toLowerCase() === arg.linkId &&
          link.direction === arg.direction,
      );
      const matchedField = matchedLink?.fields.find(
        (field) => field.id.toLowerCase() === arg.fieldId,
      );
      if (!matchedLink || !matchedField) {
        throw new StoredParseRefused(
          "It uses a linked field the builder cannot show.",
        );
      }
      return {
        kind: "aggregate",
        fn,
        linkId: matchedLink.linkId,
        direction: matchedLink.direction,
        fieldId: matchedField.id,
      };
    }
    return {
      kind: "aggregate",
      fn,
      linkId: arg.linkId,
      direction: arg.direction,
      fieldId: arg.fieldId,
    };
  }
  throw new StoredParseRefused(
    "It mixes operators in a way the builder cannot show.",
  );
}

function collectLeftNestedChain(
  node: StoredAst,
  catalog: BuilderCatalog | undefined,
): { first: BuilderOperand; steps: BuilderStep[] } {
  if (node.kind !== "binary") {
    return { first: astNodeToAtom(node, catalog), steps: [] };
  }
  if (node.right.kind === "binary") {
    throw new StoredParseRefused(
      "It mixes operators in a way the builder cannot show.",
    );
  }
  const left = collectLeftNestedChain(node.left, catalog);
  const right = astNodeToAtom(node.right, catalog);
  return {
    first: left.first,
    steps: [...left.steps, { operator: node.operator, operand: right }],
  };
}

/**
 * Parses a stored id-form formula (`{f:...}`, `{l:...}`) and checks whether it
 * fits the builder's left-nested chain or single-valued outgoing lookup shape.
 */
export function parseStoredFormula(
  stored: string,
  catalog?: BuilderCatalog,
): ParseStoredFormulaResult {
  if (!stored.trim()) {
    return { ok: false, reason: "The builder cannot show this formula." };
  }
  try {
    const ast = new StoredAstParser(tokenizeStored(stored)).parse();
    if (ast.kind === "path") {
      if (ast.direction !== "out" || ast.fieldId === null) {
        return {
          ok: false,
          reason: "It uses a linked field the builder cannot show.",
        };
      }
      if (catalog) {
        const matchedLink = catalog.lookupLinks.find(
          (link) => link.linkId.toLowerCase() === ast.linkId,
        );
        const matchedField = matchedLink?.fields.find(
          (field) => field.id.toLowerCase() === ast.fieldId,
        );
        if (!matchedLink || !matchedField) {
          return {
            ok: false,
            reason: "It uses a linked field the builder cannot show.",
          };
        }
        return {
          ok: true,
          formula: {
            kind: "lookup",
            linkId: matchedLink.linkId,
            fieldId: matchedField.id,
          },
        };
      }
      return {
        ok: true,
        formula: {
          kind: "lookup",
          linkId: ast.linkId,
          fieldId: ast.fieldId,
        },
      };
    }

    const chain = collectLeftNestedChain(ast, catalog);
    return {
      ok: true,
      formula: {
        kind: "chain",
        first: chain.first,
        steps: chain.steps,
      },
    };
  } catch (error) {
    if (error instanceof StoredParseRefused) {
      return { ok: false, reason: error.reason };
    }
    throw error;
  }
}

// ---------------------------------------------------------------------------
// Emission & draft conversions
// ---------------------------------------------------------------------------

function resolveAggregateNames(
  operand: Extract<BuilderOperand | BuilderOperandDraft, { kind: "aggregate" }>,
  catalog: BuilderCatalog,
): { linkLabel: string; fieldName: string | null } | null {
  const link = catalog.aggregateLinks.find(
    (item) =>
      item.linkId.toLowerCase() === operand.linkId.toLowerCase() &&
      item.direction === operand.direction,
  );
  if (!link) return null;
  if (operand.fn === "COUNT") {
    return link.allowsCount
      ? { linkLabel: link.linkLabel, fieldName: null }
      : null;
  }
  if (!operand.fieldId) return null;
  const field = link.fields.find(
    (item) => item.id.toLowerCase() === operand.fieldId!.toLowerCase(),
  );
  if (!field) return null;
  return { linkLabel: link.linkLabel, fieldName: field.name };
}

function emitOperand(operand: BuilderOperand, catalog: BuilderCatalog): string {
  if (operand.kind === "field") {
    const field = catalog.localOperands.find(
      (item) => item.id.toLowerCase() === operand.fieldId.toLowerCase(),
    );
    return `{${field?.name ?? operand.fieldId}}`;
  }
  if (operand.kind === "number") {
    return operand.value.trim();
  }
  const resolved = resolveAggregateNames(operand, catalog);
  if (!resolved) {
    return operand.fn === "COUNT"
      ? `COUNT({${operand.linkId}})`
      : `${operand.fn}({${operand.linkId}})`;
  }
  if (operand.fn === "COUNT") {
    return `COUNT({${resolved.linkLabel}})`;
  }
  return `${operand.fn}({${resolved.linkLabel} → ${resolved.fieldName}})`;
}

/**
 * Emits editor text with names and explicit left-to-right parentheses so
 * `a op b op c` prints `(({a} op {b}) op {c})` and a single operand prints bare.
 */
export function emitBuilderEditorExpression(
  formula: BuilderFormula,
  catalog: BuilderCatalog,
): string {
  if (formula.kind === "lookup") {
    const link = catalog.lookupLinks.find(
      (item) => item.linkId.toLowerCase() === formula.linkId.toLowerCase(),
    );
    const field = link?.fields.find(
      (item) => item.id.toLowerCase() === formula.fieldId.toLowerCase(),
    );
    return `{${link?.linkLabel ?? formula.linkId} → ${field?.name ?? formula.fieldId}}`;
  }
  let acc = emitOperand(formula.first, catalog);
  for (const step of formula.steps) {
    acc = `(${acc} ${step.operator} ${emitOperand(step.operand, catalog)})`;
  }
  return acc;
}

export function createEmptyBuilderDraft(): BuilderDraft {
  return {
    kind: "chain",
    first: { kind: "field", fieldId: "" },
    steps: [],
  };
}

function operandToDraft(operand: BuilderOperand): BuilderOperandDraft {
  if (operand.kind === "aggregate") {
    return {
      kind: "aggregate",
      fn: operand.fn,
      linkId: operand.linkId,
      direction: operand.direction,
      fieldId: operand.fieldId ?? "",
    };
  }
  return { ...operand };
}

export function draftFromFormula(
  formula: BuilderFormula,
  makeStepKey: (index: number) => string = (index) => `step-${index + 1}`,
): BuilderDraft {
  if (formula.kind === "lookup") {
    return {
      kind: "lookup",
      linkId: formula.linkId,
      fieldId: formula.fieldId,
    };
  }
  return {
    kind: "chain",
    first: operandToDraft(formula.first),
    steps: formula.steps.map((step, index) => ({
      key: makeStepKey(index),
      operator: step.operator,
      operand: operandToDraft(step.operand),
    })),
  };
}

function operandFromDraft(
  draft: BuilderOperandDraft,
  catalog?: BuilderCatalog,
): BuilderOperand | null {
  if (draft.kind === "field") {
    if (!draft.fieldId) return null;
    if (
      catalog &&
      !catalog.localOperands.some((item) => item.id === draft.fieldId)
    ) {
      return null;
    }
    return { kind: "field", fieldId: draft.fieldId };
  }
  if (draft.kind === "number") {
    const trimmed = draft.value.trim();
    if (!isValidBuilderNumber(trimmed)) return null;
    return { kind: "number", value: trimmed };
  }
  if (!draft.linkId) return null;
  if (draft.fn === "COUNT") {
    if (draft.direction !== "in") return null;
    if (
      catalog &&
      !catalog.aggregateLinks.some(
        (link) =>
          link.linkId === draft.linkId &&
          link.direction === "in" &&
          link.allowsCount,
      )
    ) {
      return null;
    }
    return {
      kind: "aggregate",
      fn: "COUNT",
      linkId: draft.linkId,
      direction: "in",
      fieldId: null,
    };
  }
  if (!draft.fieldId) return null;
  if (catalog) {
    const link = catalog.aggregateLinks.find(
      (item) =>
        item.linkId === draft.linkId && item.direction === draft.direction,
    );
    if (!link || !link.fields.some((field) => field.id === draft.fieldId)) {
      return null;
    }
  }
  return {
    kind: "aggregate",
    fn: draft.fn,
    linkId: draft.linkId,
    direction: draft.direction,
    fieldId: draft.fieldId,
  };
}

export function formulaFromDraft(
  draft: BuilderDraft,
  catalog?: BuilderCatalog,
): BuilderFormula | null {
  if (draft.kind === "lookup") {
    if (!draft.linkId || !draft.fieldId) return null;
    if (catalog) {
      const link = catalog.lookupLinks.find(
        (item) => item.linkId === draft.linkId,
      );
      if (!link || !link.fields.some((field) => field.id === draft.fieldId)) {
        return null;
      }
    }
    return {
      kind: "lookup",
      linkId: draft.linkId,
      fieldId: draft.fieldId,
    };
  }
  const first = operandFromDraft(draft.first, catalog);
  if (!first) return null;
  const steps: BuilderStep[] = [];
  for (const step of draft.steps) {
    const operand = operandFromDraft(step.operand, catalog);
    if (!operand) return null;
    steps.push({ operator: step.operator, operand });
  }
  return { kind: "chain", first, steps };
}

// ---------------------------------------------------------------------------
// One-sentence summary
// ---------------------------------------------------------------------------

const plain = (text: string): SentencePart => ({ text, kind: "plain" });
const named = (text: string): SentencePart => ({ text, kind: "name" });
const missing = (text: string): SentencePart => ({ text, kind: "missing" });

function operandSentencePart(
  operand: BuilderOperand | BuilderOperandDraft,
  catalog: BuilderCatalog,
): SentencePart {
  if (operand.kind === "field") {
    const field = catalog.localOperands.find(
      (item) => item.id.toLowerCase() === operand.fieldId.toLowerCase(),
    );
    return field ? named(field.name) : missing("a field");
  }
  if (operand.kind === "number") {
    return isValidBuilderNumber(operand.value)
      ? named(operand.value.trim())
      : missing("a number");
  }
  const resolved = resolveAggregateNames(operand, catalog);
  if (!resolved) {
    return missing(
      operand.fn === "COUNT" ? "a linked module" : "a linked field",
    );
  }
  const prefix = BUILDER_AGGREGATE_LABELS[operand.fn];
  return operand.fn === "COUNT"
    ? named(`${prefix} ${resolved.linkLabel}`)
    : named(`${prefix} ${resolved.linkLabel} → ${resolved.fieldName}`);
}

/**
 * Formats the builder's formula expression starting with `= ` using
 * left-to-right `then` wording for steps after the first, e.g.
 * `= Total plus Units ordered, then times 2`.
 */
export function builderExpressionSentenceParts(
  draft: BuilderFormula | BuilderDraft,
  catalog: BuilderCatalog,
): SentencePart[] {
  if (draft.kind === "lookup") {
    const link = catalog.lookupLinks.find(
      (item) => item.linkId.toLowerCase() === draft.linkId.toLowerCase(),
    );
    const field = link?.fields.find(
      (item) => item.id.toLowerCase() === draft.fieldId.toLowerCase(),
    );
    return [
      plain("= "),
      link && field
        ? named(`${link.linkLabel} → ${field.name}`)
        : missing("a linked field"),
    ];
  }

  const parts: SentencePart[] = [
    plain("= "),
    operandSentencePart(draft.first, catalog),
  ];
  draft.steps.forEach((step, index) => {
    const opWord = BUILDER_OPERATOR_WORDS[step.operator];
    parts.push(plain(index === 0 ? ` ${opWord} ` : `, then ${opWord} `));
    parts.push(operandSentencePart(step.operand, catalog));
  });
  return parts;
}

/**
 * Formats the builder's current rows as one readable sentence, e.g.
 * `Remaining = Budget minus Total of Paylist → Salary`.
 */
export function builderSentenceParts(
  fieldName: string,
  draft: BuilderFormula | BuilderDraft,
  catalog: BuilderCatalog,
): SentencePart[] {
  const trimmedName = fieldName.trim();
  const left = trimmedName ? named(trimmedName) : missing("This field");
  return [left, plain(" "), ...builderExpressionSentenceParts(draft, catalog)];
}

// ---------------------------------------------------------------------------
// Example presets & post-link total prefill
// ---------------------------------------------------------------------------

export type CalculatedPresetId =
  | "a-minus-b"
  | "remaining-after-linked-totals"
  | "linked-total"
  | "lookup-linked-field";

export type CalculatedBuilderPreset = {
  id: CalculatedPresetId;
  label: string;
  draft: BuilderDraft;
};

/**
 * Returns the "Start from an example" chips available for the current
 * module's builder catalog in create mode.
 */
export function getCalculatedBuilderPresets(
  catalog: BuilderCatalog,
): CalculatedBuilderPreset[] {
  const firstFieldId = catalog.localOperands[0]?.id ?? "";
  const secondFieldId = catalog.localOperands[1]?.id ?? "";
  const firstRollupLink = catalog.aggregateLinks.find(
    (link) => link.fields.length > 0,
  );
  const firstCountLink = catalog.aggregateLinks.find(
    (link) => link.allowsCount,
  );
  const firstLookupLink = catalog.lookupLinks[0];

  const presets: CalculatedBuilderPreset[] = [
    {
      id: "a-minus-b",
      label: "A minus B",
      draft: {
        kind: "chain",
        first: { kind: "field", fieldId: firstFieldId },
        steps: [
          {
            key: "preset-step-1",
            operator: "-",
            operand: { kind: "field", fieldId: secondFieldId },
          },
        ],
      },
    },
  ];

  if (firstRollupLink && firstRollupLink.fields[0]) {
    presets.push({
      id: "remaining-after-linked-totals",
      label: "Remaining after linked totals",
      draft: {
        kind: "chain",
        first: { kind: "field", fieldId: firstFieldId },
        steps: [
          {
            key: "preset-step-1",
            operator: "-",
            operand: {
              kind: "aggregate",
              fn: "SUM",
              linkId: firstRollupLink.linkId,
              direction: firstRollupLink.direction,
              fieldId: firstRollupLink.fields[0].id,
            },
          },
        ],
      },
    });
  }

  if (firstRollupLink && firstRollupLink.fields[0]) {
    presets.push({
      id: "linked-total",
      label: "Total of linked records",
      draft: {
        kind: "chain",
        first: {
          kind: "aggregate",
          fn: "SUM",
          linkId: firstRollupLink.linkId,
          direction: firstRollupLink.direction,
          fieldId: firstRollupLink.fields[0].id,
        },
        steps: [],
      },
    });
  } else if (firstCountLink) {
    presets.push({
      id: "linked-total",
      label: "Total of linked records",
      draft: {
        kind: "chain",
        first: {
          kind: "aggregate",
          fn: "COUNT",
          linkId: firstCountLink.linkId,
          direction: "in",
          fieldId: "",
        },
        steps: [],
      },
    });
  }

  if (firstLookupLink) {
    presets.push({
      id: "lookup-linked-field",
      label: "Show a field from a linked record",
      draft: {
        kind: "lookup",
        linkId: firstLookupLink.linkId,
        fieldId: firstLookupLink.fields[0]?.id ?? "",
      },
    });
  }

  return presets;
}

/** True only when a builder draft is still in its untouched initial state. */
export function isBuilderDraftEmpty(draft: BuilderDraft): boolean {
  return (
    draft.kind === "chain" &&
    draft.steps.length === 0 &&
    draft.first.kind === "field" &&
    !draft.first.fieldId
  );
}

/**
 * Applies a preset draft only when the builder and expression text are still
 * empty so an existing formula is never overwritten.
 */
export function applyCalculatedBuilderPreset(
  currentDraft: BuilderDraft,
  currentExpression: string,
  presetDraft: BuilderDraft,
): BuilderDraft | null {
  if (
    currentExpression.trim().length > 0 ||
    !isBuilderDraftEmpty(currentDraft)
  ) {
    return null;
  }
  return presetDraft;
}

/**
 * Builds the prefilled "Total of <Source>" draft on the target module after a
 * link is created, selecting the source module's first `number`/`decimal`/`int`
 * field when one exists.
 */
export function createPostLinkTotalDraft(
  linkId: string,
  sourceFields: readonly (CalculatedFieldLike & { position?: number })[],
): BuilderDraft {
  const ordered = [...sourceFields].sort(
    (a, b) => (a.position ?? 0) - (b.position ?? 0),
  );
  const firstNumeric = ordered.find(
    (field) =>
      field.isDeleted !== true &&
      (field.type === "number" ||
        field.type === "decimal" ||
        field.type === "int"),
  );
  return {
    kind: "chain",
    first: {
      kind: "aggregate",
      fn: "SUM",
      linkId,
      direction: "in",
      fieldId: firstNumeric?.id ?? "",
    },
    steps: [],
  };
}
