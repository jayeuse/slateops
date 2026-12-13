import type { Rule } from "eslint";

// Spacing sits on a 4pt grid. Tailwind's half steps (0.5, 1.5, 2.5, 3.5) of
// padding, margin, gap and space-* land on 2, 6, 10 and 14px, off that grid,
// and so do arbitrary pixel values such as `p-[10px]` or `h-[26px]` on
// padding, margin, gap, space-* and heights. One micro exception holds
// everywhere: a 1px or 2px arbitrary value (a hairline nudge). The rule reports
// the rest in class strings. `allow` lists exceptions as
// { file, classes }: `file` is a substring of the file path, `classes` the
// exact class names (variants ignored) that file may use.
const OFF_GRID =
  /(?:^|:)!?-?(?:p|px|py|pt|pr|pb|pl|ps|pe|m|mx|my|mt|mr|mb|ml|ms|me|gap|gap-x|gap-y|space-x|space-y)-[0-3]\.5$/;

// Arbitrary pixel values on spacing and heights; 1px and 2px are the micro exception.
const ARBITRARY_PX =
  /(?:^|:)!?-?(?:p|px|py|pt|pr|pb|pl|ps|pe|m|mx|my|mt|mr|mb|ml|ms|me|gap|gap-x|gap-y|space-x|space-y|h|min-h|max-h)-\[(\d+(?:\.\d+)?)px\]$/;

function offGrid(token: string): boolean {
  if (OFF_GRID.test(token)) return true;
  const match = ARBITRARY_PX.exec(token);
  if (!match) return false;
  const px = Number(match[1]);
  return px > 2 && px % 4 !== 0;
}

type Allowance = { file: string; classes: string[] };

const rule: Rule.RuleModule = {
  meta: {
    type: "problem",
    docs: {
      description: "Keep Tailwind spacing classes on the 4pt grid",
    },
    messages: {
      offGrid:
        "{{name}} is off the 4pt spacing grid. Use a whole step (1, 2, 3, 4 …) or a multiple of 4px; only 1px and 2px nudges are exempt.",
    },
    schema: [
      {
        type: "object",
        properties: {
          allow: {
            type: "array",
            items: {
              type: "object",
              properties: {
                file: { type: "string" },
                classes: { type: "array", items: { type: "string" } },
              },
              required: ["file", "classes"],
              additionalProperties: false,
            },
          },
        },
        additionalProperties: false,
      },
    ],
  },
  create(context) {
    const options = (context.options[0] ?? {}) as { allow?: Allowance[] };
    const filename = context.filename.replaceAll("\\", "/");
    const allowed = new Set(
      (options.allow ?? [])
        .filter((entry) => filename.includes(entry.file))
        .flatMap((entry) => entry.classes),
    );

    function check(node: Rule.Node, text: string) {
      for (const token of text.split(/\s+/)) {
        if (!offGrid(token)) continue;
        const bare = token.slice(token.lastIndexOf(":") + 1).replace(/^!/, "");
        if (allowed.has(bare)) continue;
        context.report({ node, messageId: "offGrid", data: { name: token } });
      }
    }

    return {
      Literal(node) {
        if (typeof node.value === "string") check(node, node.value);
      },
      TemplateElement(node) {
        check(node, node.value.cooked ?? node.value.raw);
      },
    };
  },
};

export default rule;
