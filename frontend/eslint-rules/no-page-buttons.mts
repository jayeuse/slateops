import type { Rule } from "eslint";

// Lists load more rows as the reader scrolls (DESIGN.md, Infinite lists). This
// rule refuses the retired page buttons: their modules and their size label.
const RETIRED_MODULE =
  /(^|\/)(table-pagination|pagination-controls|ui\/pagination|\.\/pagination)$/;
const RETIRED_LABEL = /\bRows per page\b/i;

const rule: Rule.RuleModule = {
  meta: {
    type: "problem",
    docs: { description: "Refuse page buttons and a page size choice" },
    messages: {
      pageButtons:
        "Load more rows on scroll with useInfiniteList and InfiniteListFooter; page buttons are retired.",
    },
    schema: [],
  },
  create(context) {
    const report = (node: Rule.Node) =>
      context.report({ node, messageId: "pageButtons" });
    const checkSource = (node: Rule.Node, source: unknown) => {
      if (typeof source === "string" && RETIRED_MODULE.test(source))
        report(node);
    };
    return {
      ImportDeclaration(node) {
        checkSource(node, node.source.value);
      },
      ExportNamedDeclaration(node) {
        checkSource(node, node.source?.value);
      },
      ExportAllDeclaration(node) {
        checkSource(node, node.source.value);
      },
      ImportExpression(node) {
        if (node.source.type === "Literal")
          checkSource(node, node.source.value);
      },
      Literal(node) {
        if (typeof node.value === "string" && RETIRED_LABEL.test(node.value))
          report(node);
      },
      TemplateElement(node) {
        if (RETIRED_LABEL.test(node.value.raw)) report(node);
      },
      JSXText(node: Rule.Node) {
        const { value } = node as unknown as { value: string };
        if (RETIRED_LABEL.test(value)) report(node);
      },
    };
  },
};

export default rule;
