import {
  getCalculatedExpressionError,
  type CalculatedExpressionErrorDetail,
  type CalculatedFieldWarning,
} from "../adapters/calculated-fields-api";
import type { DepartmentLinkField } from "../adapters/calculated-links-api";
import type { OpenViewDataSourceField } from "../adapters/views-schemas";
import { EXPRESSION_FUNCTIONS } from "./sheet-expression";

// Pure helpers for the calculated-field editor (docs/specs/automations-calculated-fields-ui.md
// section 2 and automations-calculated-fields.md section 2). The stored form
// uses `{f:<uuid>}`, `{l:<link>:in:<field>}`, `{l:<link>:in}`, and
// `{l:<link>:out:<field>}` with "." as the decimal mark; the editor shows
// `{Name}` or path tokens (`{Paylist → Salary}`, `{Paylist}`, `{Receivable → Budget}`).

export const REMOVED_FIELD_NAME = "Removed field";
export const REMOVED_LINK_NAME = "Removed link";

export const CALCULATED_FIELD_FUNCTIONS = [
  ...EXPRESSION_FUNCTIONS,
  "COUNT",
] as const;

export const TIME_FUNCTIONS = ["DAYS", "TODAY"] as const;

export const CALCULATED_FORMULA_FUNCTIONS = [
  ...CALCULATED_FIELD_FUNCTIONS,
  ...TIME_FUNCTIONS,
] as const;

export type CalculatedFormulaFunction =
  (typeof CALCULATED_FORMULA_FUNCTIONS)[number];

export type CalculatedExpressionNode =
  | { kind: "number"; value: number }
  | { kind: "ref"; text: string; isPath: boolean }
  | { kind: "negate"; operand: CalculatedExpressionNode }
  | {
      kind: "binary";
      operator: "+" | "-" | "*" | "/";
      left: CalculatedExpressionNode;
      right: CalculatedExpressionNode;
    }
  | {
      kind: "call";
      name: CalculatedFormulaFunction;
      args: CalculatedExpressionNode[];
    };

export type CalculatedExpressionCheck =
  | { ok: true; node: CalculatedExpressionNode }
  | { ok: false; reason: string; words: string; names: string[] };

const MAX_CHARACTERS = 1000;
const MAX_NODES = 100;
const MAX_DEPTH = 20;
const MAX_ARGUMENTS = 50;
const MAX_LITERAL_DIGITS = 38;
const CELL_REFERENCE = /^[A-Za-z]{1,3}[0-9]+$/;

const NUMERIC_OPERAND_TYPES: ReadonlySet<OpenViewDataSourceField["type"]> =
  new Set(["number", "decimal", "int"]);

const DATE_OPERAND_TYPES: ReadonlySet<OpenViewDataSourceField["type"]> =
  new Set(["date", "datetime"]);

const LOOKUP_OPERAND_TYPES: ReadonlySet<OpenViewDataSourceField["type"]> =
  new Set([
    "text",
    "long_text",
    "email",
    "url",
    "number",
    "decimal",
    "int",
    "boolean",
    "date",
    "datetime",
    "select",
    "user",
  ]);

export type CalculatedFieldLike = Pick<
  OpenViewDataSourceField,
  "id" | "name" | "type" | "config"
> & { isDeleted?: boolean };

export type CalculatedLinkContext = {
  moduleId: string;
  links: readonly Pick<
    DepartmentLinkField,
    | "id"
    | "moduleId"
    | "name"
    | "targetModuleId"
    | "multipleTargets"
    | "isDeleted"
  >[];
  fieldsByModule: Readonly<
    Record<string, readonly (CalculatedFieldLike & { moduleId?: string })[]>
  >;
  modules: readonly { id: string; name: string; departmentId?: string }[];
};

export type LinkInsertable = {
  id: string;
  label: string;
  snippet: string;
  kind: "count" | "rollup" | "lookup";
  replace: boolean;
};

export type RefusalMarkResult = {
  names: string[];
  message: string;
};

function isLiveFormula(field: CalculatedFieldLike): boolean {
  return (
    field.type === "calculated" &&
    field.config.kind === "formula" &&
    field.config.repair === null
  );
}

function incomingDisplayLabel(
  link: Pick<
    DepartmentLinkField,
    "id" | "moduleId" | "name" | "targetModuleId"
  >,
  incomingCountBySource: ReadonlyMap<string, number>,
  moduleNames: ReadonlyMap<string, string>,
): string {
  const sourceName = moduleNames.get(link.moduleId) ?? link.name;
  const count = incomingCountBySource.get(link.moduleId) ?? 0;
  return count > 1 ? `${sourceName} via ${link.name}` : sourceName;
}

function resolveLinkToken(
  token: string,
  context: CalculatedLinkContext | undefined,
): string | null {
  if (!context || !token.startsWith("l:")) return null;
  const parts = token.slice(2).split(":");
  if (parts.length !== 2 && parts.length !== 3) return null;
  const [linkIdRaw, direction, fieldIdRaw] = parts;
  const linkId = linkIdRaw.trim().toLowerCase();
  const link = context.links.find((item) => item.id.toLowerCase() === linkId);
  if (!link) return REMOVED_LINK_NAME;

  const moduleNames = new Map(
    context.modules.map((item) => [item.id.toLowerCase(), item.name]),
  );
  const incomingCountBySource = new Map<string, number>();
  for (const item of context.links) {
    if (item.targetModuleId !== context.moduleId || item.isDeleted) continue;
    const key = item.moduleId.toLowerCase();
    incomingCountBySource.set(key, (incomingCountBySource.get(key) ?? 0) + 1);
  }

  if (direction === "in") {
    const sourceNames = new Map(Array.from(incomingCountBySource.entries()));
    const modName = moduleNames.get(link.moduleId.toLowerCase()) ?? link.name;
    const prefix =
      (sourceNames.get(link.moduleId.toLowerCase()) ?? 0) > 1
        ? `${modName} via ${link.name}`
        : modName;
    if (parts.length === 2) return prefix;
    const sourceFields = context.fieldsByModule[link.moduleId] ?? [];
    const targetId = fieldIdRaw.trim().toLowerCase();
    const fieldName =
      sourceFields.find((item) => item.id.toLowerCase() === targetId)?.name ??
      REMOVED_FIELD_NAME;
    return `${prefix} → ${fieldName}`;
  }

  if (direction === "out" && parts.length === 3 && link.targetModuleId) {
    const targetFields = context.fieldsByModule[link.targetModuleId] ?? [];
    const targetId = fieldIdRaw.trim().toLowerCase();
    const fieldName =
      targetFields.find((item) => item.id.toLowerCase() === targetId)?.name ??
      REMOVED_FIELD_NAME;
    return `${link.name} → ${fieldName}`;
  }

  return REMOVED_LINK_NAME;
}

/**
 * Maps a stored calculated-field expression (`{f:<uuid>}` and `{l:...}` link
 * paths) into the editor form, replacing unknown ids with `{Removed field}`
 * or `{Removed link}`.
 */
export function calculatedEditorExpression(
  stored: string,
  fields: readonly Pick<OpenViewDataSourceField, "id" | "name">[],
  linkContext?: CalculatedLinkContext,
): string {
  const names = new Map(
    fields.map((field) => [field.id.toLowerCase(), field.name]),
  );
  let out = "";
  let index = 0;
  while (index < stored.length) {
    const char = stored[index];
    if (char === "{") {
      const end = stored.indexOf("}", index);
      if (end < 0) return out + stored.slice(index);
      const token = stored.slice(index + 1, end);
      if (token.startsWith("f:")) {
        const id = token.slice(2).trim().toLowerCase();
        out += `{${names.get(id) ?? REMOVED_FIELD_NAME}}`;
      } else {
        const resolvedLink = resolveLinkToken(token, linkContext);
        out += `{${resolvedLink ?? token}}`;
      }
      index = end + 1;
      continue;
    }
    out += char;
    index += 1;
  }
  return out;
}

/**
 * Returns only the live operands accepted by the calculated-field route:
 * `number`, `decimal`, `int`, and live formula calculated fields with no
 * pending repair (`config.kind === "formula" && config.repair === null`),
 * excluding `selfId`.
 */
export function operandOptions<F extends CalculatedFieldLike>(
  fields: readonly F[],
  selfId?: string,
): F[] {
  return fields.filter((field) => {
    if (field.isDeleted === true) return false;
    if (selfId !== undefined && field.id === selfId) return false;
    if (NUMERIC_OPERAND_TYPES.has(field.type)) return true;
    return isLiveFormula(field);
  });
}

/**
 * Returns live fields insertable in calculated-field Write mode: numeric,
 * date/date-time, and live unrepaired formula fields, excluding `selfId`.
 */
export function writeOperandOptions<F extends CalculatedFieldLike>(
  fields: readonly F[],
  selfId?: string,
): F[] {
  return fields.filter((field) => {
    if (field.isDeleted === true) return false;
    if (selfId !== undefined && field.id === selfId) return false;
    if (NUMERIC_OPERAND_TYPES.has(field.type)) return true;
    if (DATE_OPERAND_TYPES.has(field.type)) return true;
    return isLiveFormula(field);
  });
}

function isEligibleLookupField(field: CalculatedFieldLike): boolean {
  if (field.isDeleted === true) return false;
  if (LOOKUP_OPERAND_TYPES.has(field.type)) return true;
  return isLiveFormula(field);
}

/**
 * Builds the "Linked records" insert chips for the module's same-department
 * incoming and outgoing links (automations-calculated-fields.md section 2).
 */
export function linkInsertables({
  moduleId,
  departmentId,
  links,
  fieldsByModule,
  modules,
}: {
  moduleId: string;
  departmentId?: string;
  links: readonly Pick<
    DepartmentLinkField,
    | "id"
    | "moduleId"
    | "name"
    | "targetModuleId"
    | "multipleTargets"
    | "isDeleted"
  >[];
  fieldsByModule: Readonly<Record<string, readonly CalculatedFieldLike[]>>;
  modules: readonly { id: string; name: string; departmentId?: string }[];
}): LinkInsertable[] {
  const modulesById = new Map(modules.map((item) => [item.id, item]));
  const moduleNames = new Map(modules.map((item) => [item.id, item.name]));
  const ownModule = modulesById.get(moduleId);
  const effectiveDepartmentId = departmentId ?? ownModule?.departmentId;

  const sameDepartmentLinks = links.filter((link) => {
    if (link.isDeleted || !link.targetModuleId) return false;
    if (link.moduleId !== moduleId && link.targetModuleId !== moduleId) {
      return false;
    }
    const sourceMod = modulesById.get(link.moduleId);
    const targetMod = modulesById.get(link.targetModuleId);
    if (!sourceMod || !targetMod) return false;
    if (effectiveDepartmentId !== undefined) {
      return (
        sourceMod.departmentId === effectiveDepartmentId &&
        targetMod.departmentId === effectiveDepartmentId
      );
    }
    return true;
  });

  const incomingCountBySource = new Map<string, number>();
  for (const link of sameDepartmentLinks) {
    if (link.targetModuleId === moduleId) {
      incomingCountBySource.set(
        link.moduleId,
        (incomingCountBySource.get(link.moduleId) ?? 0) + 1,
      );
    }
  }

  const chips: LinkInsertable[] = [];
  for (const link of sameDepartmentLinks) {
    if (link.targetModuleId === moduleId) {
      const prefix = incomingDisplayLabel(
        link,
        incomingCountBySource,
        moduleNames,
      );
      chips.push({
        id: `${link.id}:in`,
        label: `COUNT({${prefix}})`,
        snippet: `COUNT({${prefix}})`,
        kind: "count",
        replace: false,
      });
      const sourceFields = operandOptions(fieldsByModule[link.moduleId] ?? []);
      for (const field of sourceFields) {
        const snippet = `SUM({${prefix} → ${field.name}})`;
        chips.push({
          id: `${link.id}:in:${field.id}`,
          label: snippet,
          snippet,
          kind: "rollup",
          replace: false,
        });
      }
      continue;
    }

    if (link.moduleId === moduleId && link.targetModuleId) {
      const targetFields = fieldsByModule[link.targetModuleId] ?? [];
      if (link.multipleTargets) {
        for (const field of operandOptions(targetFields)) {
          const snippet = `SUM({${link.name} → ${field.name}})`;
          chips.push({
            id: `${link.id}:out:${field.id}`,
            label: snippet,
            snippet,
            kind: "rollup",
            replace: false,
          });
        }
      } else {
        for (const field of targetFields.filter(isEligibleLookupField)) {
          const snippet = `{${link.name} → ${field.name}}`;
          chips.push({
            id: `${link.id}:out:${field.id}`,
            label: snippet,
            snippet,
            kind: "lookup",
            replace: true,
          });
        }
      }
    }
  }
  return chips;
}

/** Formats one D9 disclosure warning for the editor status region (AC-8). */
export function formatD9Warning(
  warning: Pick<CalculatedFieldWarning, "code" | "moduleName">,
  moduleName: string,
): string {
  if (warning.code === "readers_cannot_read_source") {
    return `Some readers of ${moduleName} cannot see ${warning.moduleName}; they still see this value.`;
  }
  return `${warning.moduleName}: ${warning.code}`;
}

function asExpressionDetail(
  error: unknown,
): CalculatedExpressionErrorDetail | null {
  const fromApi = getCalculatedExpressionError(error);
  if (fromApi) return fromApi;
  if (typeof error !== "object" || error === null) return null;
  const candidate = error as Record<string, unknown>;
  if (candidate.code !== undefined && candidate.code !== "expression_invalid") {
    return null;
  }
  if (
    typeof candidate.reason === "string" &&
    typeof candidate.reference === "string" &&
    typeof candidate.message === "string"
  ) {
    return {
      code: "expression_invalid",
      reason: candidate.reason,
      reference: candidate.reference,
      message: candidate.message,
    };
  }
  return null;
}

function bracedNamesFromMessage(message: string): string[] {
  const seen = new Set<string>();
  const names: string[] = [];
  for (const match of message.matchAll(/\{([^}]*)\}/g)) {
    const name = match[1];
    const folded = name.trim().toLowerCase();
    if (!folded || seen.has(folded)) continue;
    seen.add(folded);
    names.push(name);
  }
  return names;
}

function bracedNamesFromText(text: string, message: string): string[] {
  const lowerMessage = message.toLowerCase();
  const seen = new Set<string>();
  const names: string[] = [];
  for (const match of text.matchAll(/\{([^}]*)\}/g)) {
    const name = match[1];
    const folded = name.trim().toLowerCase();
    if (!folded || !lowerMessage.includes(folded) || seen.has(folded)) {
      continue;
    }
    seen.add(folded);
    names.push(name);
  }
  return names;
}

function matchingLinkedPathTokens(text: string, fieldName: string): string[] {
  const wanted = fieldName.trim().toLowerCase();
  const seen = new Set<string>();
  const matches: string[] = [];
  for (const match of text.matchAll(/\{([^}]*)\}/g)) {
    const token = match[1];
    const arrowIndex = token.indexOf(" → ");
    if (arrowIndex < 0) continue;
    const part = token
      .slice(arrowIndex + 3)
      .trim()
      .toLowerCase();
    if (part !== wanted) continue;
    const folded = token.trim().toLowerCase();
    if (seen.has(folded)) continue;
    seen.add(folded);
    matches.push(token);
  }
  return matches;
}

/**
 * Maps a 422 `expression_invalid` refusal to the typed field names to highlight
 * and the refusal message (spec section 2 "Refusal marking"). Returns `null`
 * when the error is not an `expression_invalid` refusal.
 */
export function refusalMarks(
  error: unknown,
  fields: readonly (Pick<OpenViewDataSourceField, "id" | "name"> & {
    moduleId?: string;
  })[],
  text?: string,
  moduleId?: string,
): RefusalMarkResult | null {
  const detail = asExpressionDetail(error);
  if (!detail) return null;

  const { reason, reference, message } = detail;
  if (
    reason === "not_numeric" ||
    reason === "days_needs_dates" ||
    reason === "time_based_source" ||
    reason === "unknown_column" ||
    reason === "unsupported_type"
  ) {
    if (reference.startsWith("f:")) {
      const targetId = reference.slice(2).trim().toLowerCase();
      const field = fields.find((item) => item.id.toLowerCase() === targetId);
      if (!field) return { names: [], message };
      if (
        text !== undefined &&
        moduleId !== undefined &&
        field.moduleId !== undefined &&
        field.moduleId !== moduleId
      ) {
        const pathMatches = matchingLinkedPathTokens(text, field.name);
        if (pathMatches.length > 0) {
          return { names: pathMatches, message };
        }
      }
      return { names: [field.name], message };
    }
    if (reason === "unknown_column" && reference === "") {
      return {
        names:
          text !== undefined
            ? bracedNamesFromText(text, message)
            : bracedNamesFromMessage(message),
        message,
      };
    }
  }

  return { names: [], message };
}

// ---------------------------------------------------------------------------
// Calculated-field syntax parser (mirrors backend common/expressions/grammar.py)
// ---------------------------------------------------------------------------

class CalculatedRefused extends Error {
  constructor(
    readonly reason: string,
    readonly words: string,
    readonly names: string[] = [],
  ) {
    super(words);
  }
}

type CalculatedToken =
  | { kind: "number"; text: string }
  | { kind: "ref"; text: string; isPath: boolean }
  | { kind: "word"; text: string }
  | { kind: "op"; text: "+" | "-" | "*" | "/" }
  | { kind: "open" | "close" | "separator" | "end"; text: string };

const isAsciiDigit = (char: string | undefined): boolean =>
  char !== undefined && char >= "0" && char <= "9";
const isWordStart = (char: string): boolean => /\p{L}|_/u.test(char);
const isWordPart = (char: string | undefined): boolean =>
  char !== undefined && /[\p{L}\p{N}_]/u.test(char);

function tokenizeCalculated(
  text: string,
  ownFieldNames: ReadonlySet<string>,
): CalculatedToken[] {
  const found: CalculatedToken[] = [];
  let index = 0;
  while (index < text.length) {
    const char = text[index]!;
    if (/\s/.test(char)) {
      index += 1;
    } else if (isAsciiDigit(char)) {
      let end = index;
      while (isAsciiDigit(text[end])) end += 1;
      if (text[end] === "." && isAsciiDigit(text[end + 1])) {
        end += 1;
        while (isAsciiDigit(text[end])) end += 1;
      }
      found.push({ kind: "number", text: text.slice(index, end) });
      index = end;
    } else if (char === "{") {
      const end = text.indexOf("}", index);
      if (end < 0) {
        throw new CalculatedRefused(
          "syntax",
          "A field name is missing its closing }.",
        );
      }
      const raw = text.slice(index + 1, end);
      const trimmed = raw.trim();
      const isOwnField = ownFieldNames.has(trimmed.toLowerCase());
      const isPath =
        !isOwnField && (raw.includes(" → ") || trimmed.startsWith("l:"));
      found.push({ kind: "ref", text: raw, isPath });
      index = end + 1;
    } else if (isWordStart(char)) {
      let end = index;
      while (isWordPart(text[end])) end += 1;
      found.push({ kind: "word", text: text.slice(index, end) });
      index = end;
    } else if (char === "+" || char === "-" || char === "*" || char === "/") {
      found.push({ kind: "op", text: char });
      index += 1;
    } else if (char === "(" || char === ")") {
      found.push({ kind: char === "(" ? "open" : "close", text: char });
      index += 1;
    } else if (char === "," || char === ";") {
      found.push({ kind: "separator", text: char });
      index += 1;
    } else {
      throw new CalculatedRefused("syntax", `${char} cannot be used here.`);
    }
  }
  found.push({ kind: "end", text: "" });
  return found;
}

function isDaysArg(node: CalculatedExpressionNode): boolean {
  return (
    (node.kind === "ref" && !node.isPath) ||
    (node.kind === "call" && node.name === "TODAY")
  );
}

function rejectTodayOutsideDays(node: CalculatedExpressionNode): void {
  if (node.kind === "negate") {
    rejectTodayOutsideDays(node.operand);
  } else if (node.kind === "binary") {
    rejectTodayOutsideDays(node.left);
    rejectTodayOutsideDays(node.right);
  } else if (node.kind === "call" && node.name !== "DAYS") {
    if (node.name === "TODAY") {
      throw new CalculatedRefused(
        "today_outside_days",
        "TODAY() works only inside DAYS()",
      );
    }
    for (const argument of node.args) {
      rejectTodayOutsideDays(argument);
    }
  }
}

function listedFormulaFunctions(): string {
  const names = CALCULATED_FORMULA_FUNCTIONS;
  return `${names.slice(0, -1).join(", ")} or ${names.at(-1)}`;
}

class CalculatedParser {
  private position = 0;
  private depth = 0;
  private nodes = 0;

  constructor(private readonly tokens: CalculatedToken[]) {}

  private peek(): CalculatedToken {
    return this.tokens[this.position] ?? { kind: "end", text: "" };
  }

  private take(): CalculatedToken {
    const token = this.peek();
    this.position += 1;
    return token;
  }

  private counted<N extends CalculatedExpressionNode>(node: N): N {
    this.nodes += 1;
    if (this.nodes > MAX_NODES) {
      throw new CalculatedRefused(
        "too_many_nodes",
        `Use at most ${MAX_NODES} numbers, fields and operations.`,
      );
    }
    return node;
  }

  private nested(): void {
    this.depth += 1;
    if (this.depth > MAX_DEPTH) {
      throw new CalculatedRefused(
        "too_deep",
        `Nest at most ${MAX_DEPTH} levels.`,
      );
    }
  }

  private unexpected(token: CalculatedToken): CalculatedRefused {
    return new CalculatedRefused(
      "syntax",
      token.kind === "end"
        ? "The expression ends too early."
        : `${token.text} is not expected here.`,
    );
  }

  private expect(kind: CalculatedToken["kind"], words: string): void {
    if (this.take().kind !== kind) {
      throw new CalculatedRefused("syntax", words);
    }
  }

  parse(): CalculatedExpressionNode {
    const node = this.expression();
    if (this.peek().kind !== "end") {
      throw this.unexpected(this.peek());
    }
    rejectTodayOutsideDays(node);
    return node;
  }

  private expression(): CalculatedExpressionNode {
    let node = this.term();
    for (;;) {
      const token = this.peek();
      if (token.kind !== "op" || (token.text !== "+" && token.text !== "-")) {
        return node;
      }
      this.take();
      node = this.counted({
        kind: "binary",
        operator: token.text,
        left: node,
        right: this.term(),
      });
    }
  }

  private term(): CalculatedExpressionNode {
    let node = this.unary();
    for (;;) {
      const token = this.peek();
      if (token.kind !== "op" || (token.text !== "*" && token.text !== "/")) {
        return node;
      }
      this.take();
      node = this.counted({
        kind: "binary",
        operator: token.text,
        left: node,
        right: this.unary(),
      });
    }
  }

  private unary(): CalculatedExpressionNode {
    const token = this.peek();
    if (token.kind === "op" && token.text === "-") {
      this.take();
      this.nested();
      const node = this.counted<CalculatedExpressionNode>({
        kind: "negate",
        operand: this.unary(),
      });
      this.depth -= 1;
      return node;
    }
    return this.primary();
  }

  private primary(): CalculatedExpressionNode {
    const token = this.take();
    if (token.kind === "number") {
      const [whole, fraction = ""] = token.text.split(".");
      if (Math.max(whole.length, fraction.length) > MAX_LITERAL_DIGITS) {
        throw new CalculatedRefused(
          "number_too_large",
          `Use at most ${MAX_LITERAL_DIGITS} digits before and after the point.`,
        );
      }
      return this.counted({ kind: "number", value: Number(token.text) });
    }
    if (token.kind === "ref") {
      return this.counted({
        kind: "ref",
        text: token.text,
        isPath: token.isPath,
      });
    }
    if (token.kind === "open") {
      this.nested();
      const node = this.expression();
      this.expect("close", "A ( is missing its ).");
      this.depth -= 1;
      return node;
    }
    if (token.kind === "word") {
      if (this.peek().kind === "open") {
        return this.call(token.text);
      }
      if (CELL_REFERENCE.test(token.text)) {
        throw new CalculatedRefused(
          "cell_reference",
          `Cell references such as ${token.text} are not supported. Name a field in braces, such as {Salary}.`,
        );
      }
      throw new CalculatedRefused(
        "bare_name",
        "Put field names in braces, such as {Salary}.",
      );
    }
    throw this.unexpected(token);
  }

  private call(word: string): CalculatedExpressionNode {
    const name = CALCULATED_FORMULA_FUNCTIONS.find(
      (item) => item === word.toUpperCase(),
    );
    if (!name) {
      throw new CalculatedRefused(
        "unknown_function",
        `${word} is not supported. Use ${listedFormulaFunctions()}.`,
      );
    }
    this.take();
    this.nested();
    this.counted({ kind: "call", name, args: [] });
    const args: CalculatedExpressionNode[] = [];
    if (this.peek().kind !== "close") {
      args.push(this.expression());
      while (this.peek().kind === "separator") {
        this.take();
        args.push(this.expression());
      }
    }
    this.expect("close", `${name}( is missing its ).`);
    this.depth -= 1;
    if (name === "ROUND") {
      if (args.length !== 2) {
        throw new CalculatedRefused(
          "arguments",
          "ROUND takes a value and a number of places.",
        );
      }
      const places = args[1]!;
      if (
        places.kind !== "number" ||
        !Number.isInteger(places.value) ||
        places.value > 10
      ) {
        throw new CalculatedRefused(
          "round_places",
          "ROUND needs a whole number of places from 0 to 10.",
        );
      }
    } else if (name === "COUNT") {
      if (args.length !== 1) {
        throw new CalculatedRefused(
          "arguments",
          "COUNT takes one link, such as COUNT({Paylists}).",
        );
      }
    } else if (name === "TODAY") {
      if (args.length !== 0) {
        throw new CalculatedRefused("arguments", "TODAY takes no arguments");
      }
    } else if (name === "DAYS") {
      if (args.length !== 2) {
        throw new CalculatedRefused("arguments", "DAYS takes two dates");
      }
      if (!args.every(isDaysArg)) {
        throw new CalculatedRefused(
          "days_needs_dates",
          "DAYS takes date fields of this record or TODAY()",
        );
      }
    } else if (args.length < 1 || args.length > MAX_ARGUMENTS) {
      throw new CalculatedRefused(
        "arguments",
        `${name} takes 1 to ${MAX_ARGUMENTS} values.`,
      );
    }
    return { kind: "call", name, args };
  }
}

/**
 * Checks calculated-field syntax and function rules (`FORMULA_FUNCTIONS`:
 * `SUM`, `AVERAGE`, `MIN`, `MAX`, `ROUND`, `COUNT`, `DAYS`, `TODAY`) with `.`
 * as the decimal mark while leaving field-type, link, and graph checks to the
 * server.
 */
export function checkCalculatedExpression(
  text: string,
  fields: readonly Pick<OpenViewDataSourceField, "id" | "name">[],
): CalculatedExpressionCheck {
  try {
    if (text.length > MAX_CHARACTERS) {
      throw new CalculatedRefused(
        "too_long",
        `Use at most ${MAX_CHARACTERS.toLocaleString("en-US")} characters.`,
      );
    }
    if (!text.trim()) {
      throw new CalculatedRefused("syntax", "Enter an expression.");
    }
    if (/\{\s*\}/.test(text)) {
      throw new CalculatedRefused("syntax", "Enter a field name inside {}.");
    }
    const ownFieldNames = new Set(
      fields.map((field) => field.name.trim().toLowerCase()),
    );
    const node = new CalculatedParser(
      tokenizeCalculated(text, ownFieldNames),
    ).parse();
    return { ok: true, node };
  } catch (error) {
    if (error instanceof CalculatedRefused) {
      return {
        ok: false,
        reason: error.reason,
        words: error.words,
        names: error.names,
      };
    }
    throw error;
  }
}
