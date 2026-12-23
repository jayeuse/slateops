import type { Rule } from "eslint";

// A failed read has one owner (`@/components/ui/read-error`). This rule
// reports a destructive Alert that holds only a message and one plain
// "Try again" button. An Alert with a condition around its button, a second
// button, or another variant says something else and stays.
const ALERT = "@/components/ui/alert";
const BUTTONS = new Set(["Button", "Action", "button"]);
const LABEL = /^\s*(Try again|Retry)\s*$/;

type Node = {
  type: string;
  value?: unknown;
  children?: Node[];
  openingElement?: {
    name: { type: string; name?: string };
    attributes: {
      type: string;
      name?: { name?: string };
      value?: { type: string; value?: unknown } | null;
    }[];
  };
};

const nameOf = (node: Node) => node.openingElement?.name.name ?? "";

/** The buttons in plain markup; an expression holds a condition or a list. */
function plainButtons(node: Node): Node[] {
  const found: Node[] = [];
  for (const child of node.children ?? []) {
    if (child.type !== "JSXElement") continue;
    if (BUTTONS.has(nameOf(child))) found.push(child);
    else found.push(...plainButtons(child));
  }
  return found;
}

const rule: Rule.RuleModule = {
  meta: {
    type: "problem",
    docs: { description: "Show a failed read with ReadError" },
    messages: {
      useOwner:
        "Show a failed read with <ReadError message onRetry> from @/components/ui/read-error.",
    },
    schema: [],
  },
  create(context) {
    let alert: string | null = null;
    return {
      ImportDeclaration(node) {
        if (node.source.value !== ALERT) return;
        for (const specifier of node.specifiers)
          if (
            specifier.type === "ImportSpecifier" &&
            specifier.imported.type === "Identifier" &&
            specifier.imported.name === "Alert"
          )
            alert = specifier.local.name;
      },
      JSXElement(node: Rule.Node) {
        const element = node as unknown as Node;
        if (alert === null || nameOf(element) !== alert) return;
        const destructive = element.openingElement?.attributes.some(
          (attribute) =>
            attribute.name?.name === "variant" &&
            attribute.value?.value === "destructive",
        );
        if (!destructive) return;
        const buttons = plainButtons(element);
        const text = (buttons[0]?.children ?? [])
          .map((child) => (child.type === "JSXText" ? child.value : "\u0000"))
          .join("");
        if (
          buttons.length === 1 &&
          LABEL.test(text) &&
          !text.includes("\u0000")
        )
          context.report({ node, messageId: "useOwner" });
      },
    };
  },
};

export default rule;
