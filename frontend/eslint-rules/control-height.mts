import type { Rule, Scope } from "eslint";

// A shared control has one height: --control-height in globals.css (DESIGN.md,
// Buttons). A height written by hand on one is a second owner, so the rule
// reports it in the className of a shared control, and in a constant of the
// same file that the className names. Three cases keep a size of their own:
// size="lg", a row that its content sizes (h-auto), and an icon inside
// the control (`[&_svg]:size-4`).
const CONTROLS = new Set([
  "Button",
  "ComboboxInput",
  "ComboboxTrigger",
  "Input",
  "NativeSelect",
  "Select",
]);

const HEIGHT = /^!?(?:(?:min-)?h|size)-(?:\d|\[)/;

type Node = Rule.Node & Record<string, unknown>;
type Token = { node: Node; name: string };

function bareName(token: string): string {
  // A variant's colon can sit inside brackets: `xl:[&_svg:hover]:size-4`.
  let depth = 0;
  let start = 0;
  for (let index = 0; index < token.length; index += 1) {
    const letter = token[index];
    if (letter === "[" || letter === "(") depth += 1;
    else if (letter === "]" || letter === ")") depth -= 1;
    else if (letter === ":" && depth === 0) start = index + 1;
  }
  return token.slice(start);
}

const rule: Rule.RuleModule = {
  meta: {
    type: "problem",
    docs: { description: "Keep one height for the shared controls" },
    messages: {
      handWritten:
        "{{name}} sets the height of a shared control by hand. Leave it to --control-height in globals.css.",
    },
    schema: [],
  },
  create(context) {
    const { sourceCode } = context;

    function constant(node: Node): Node | undefined {
      let scope: Scope.Scope | null = sourceCode.getScope(node);
      while (scope) {
        const found = scope.set.get(node.name as string);
        if (found) {
          const definition = found.defs[0];
          return definition?.type === "Variable" &&
            definition.parent?.kind === "const" &&
            definition.node.id.type === "Identifier"
            ? (definition.node.init as Node | undefined)
            : undefined;
        }
        scope = scope.upper;
      }
      return undefined;
    }

    function tokens(node: Node, seen: Set<Node>): Token[] {
      if (seen.has(node)) return [];
      seen.add(node);
      const split = (text: string) =>
        text
          .split(/\s+/)
          .filter(Boolean)
          .map((name) => ({ node, name }));
      if (node.type === "Literal")
        return typeof node.value === "string" ? split(node.value) : [];
      if (node.type === "TemplateElement")
        return split((node.value as { raw: string }).raw);
      if (node.type === "Identifier") {
        const value = constant(node);
        // The report belongs on the control, not on the constant.
        return value
          ? tokens(value, seen).map(({ name }) => ({ node, name }))
          : [];
      }
      return (sourceCode.visitorKeys[node.type] ?? [])
        .flatMap((key) => node[key] as Node | Node[] | null)
        .filter((child): child is Node => Boolean(child))
        .flatMap((child) => tokens(child, seen));
    }

    return {
      JSXOpeningElement(element: Rule.Node) {
        const opening = element as Node;
        const name = opening.name as unknown as { name?: unknown };
        if (typeof name.name !== "string" || !CONTROLS.has(name.name)) return;
        const attribute = (wanted: string) =>
          (opening.attributes as Node[]).find(
            (item) =>
              item.type === ("JSXAttribute" as string) &&
              (item.name as unknown as { name: string }).name === wanted,
          )?.value as Node | null | undefined;
        if (attribute("size")?.value === "lg") return;
        const className = attribute("className");
        if (!className) return;
        const found = tokens(className, new Set());
        if (found.some((token) => bareName(token.name) === "h-auto")) return;
        for (const { node, name } of found)
          if (HEIGHT.test(bareName(name)) && !/\[&[^\]]*svg/.test(name))
            context.report({ node, messageId: "handWritten", data: { name } });
      },
    };
  },
};

export default rule;
