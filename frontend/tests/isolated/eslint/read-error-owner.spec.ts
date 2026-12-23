import { expect, test } from "@playwright/test";
import { RuleTester } from "eslint";
import readErrorOwner from "../../../eslint-rules/read-error-owner.mjs";

// A failed read has one owner (ReadError). These cases own which hand-built
// alerts the lint rule refuses.
RuleTester.describe = (name: string, body: () => void) =>
  test.describe(name, body);
RuleTester.it = (name: string, body: () => void) =>
  test(name, () => {
    expect(body).not.toThrow();
  });

const importAlert = 'import { Alert } from "@/components/ui/alert";\n';
const alert = (body: string, variant = "destructive") =>
  `${importAlert}export const A = ({ retry, busy }) => <Alert variant="${variant}">${body}</Alert>;`;

new RuleTester({
  languageOptions: {
    parserOptions: { ecmaFeatures: { jsx: true } },
  },
}).run("read-error-owner", readErrorOwner, {
  valid: [
    // Another color says something else.
    alert("<p>Old.</p><Button onClick={retry}>Try again</Button>", "warning"),
    // The button depends on the error.
    alert("<p>No.</p>{busy ? null : <Button>Try again</Button>}"),
    // Two answers, or an answer that is not a new read.
    alert("<p>No.</p><Button>Try again</Button><Button>Discard</Button>"),
    alert(
      "<p>No.</p><Button>Try again</Button>{busy ? <Button>Reload</Button> : null}",
    ),
    alert(
      "<p>No.</p><Button>Try again</Button>{busy && <Button>Reload</Button>}",
    ),
    alert("<p>No.</p><Button>Reload latest</Button>"),
    alert("<p>Not sent.</p><Button>Retry message</Button>"),
  ],
  invalid: [
    {
      code: alert("<p>No.</p><Button onClick={retry}>Try again</Button>"),
      errors: [{ messageId: "useOwner" }],
    },
    {
      code: alert('<p>{busy ? "a" : "b"}</p><Button>Try again</Button>'),
      errors: [{ messageId: "useOwner" }],
    },
    // The old word, inside a layout element.
    {
      code: alert("<div><p>No.</p><Action>Retry</Action></div>"),
      errors: [{ messageId: "useOwner" }],
    },
  ],
});
