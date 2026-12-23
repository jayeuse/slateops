import { expect, test } from "@playwright/test";
import { RuleTester } from "eslint";
import controlHeight from "../../../eslint-rules/control-height.mjs";

// A shared control reads its height from --control-height. The rule refuses a
// height written by hand on one, and accepts the sizes that are not that.
RuleTester.describe = (name: string, body: () => void) =>
  test.describe(name, body);
RuleTester.it = (name: string, body: () => void) =>
  test(name, () => {
    expect(body).not.toThrow();
  });

const refused = (...names: string[]) =>
  names.map((name) => ({ messageId: "handWritten", data: { name } }));

new RuleTester({
  languageOptions: {
    parserOptions: { ecmaFeatures: { jsx: true } },
  },
}).run("control-height", controlHeight, {
  valid: [
    // Widths, spacing and a filled parent are free.
    'export const A = () => <Button className="w-full max-sm:min-w-11 px-3 h-full max-h-80" />;',
    // The large size, a row that its content sizes, and an icon inside.
    'export const B = () => <Button size="lg" className="h-11" />;',
    'export const C = ({ phone }) => <Button className={cn("h-auto w-full", phone ? "min-h-14" : "min-h-11 xl:min-h-10")} />;',
    'export const D = () => <Button className="[&_svg]:size-4 xl:[&_svg]:size-3.5" />;',
    // Not a shared control.
    'export const E = () => <li className="min-h-11 xl:min-h-8" />;',
    // A constant that names no height, and one from another module.
    'import { rowClass } from "./row";\nconst wide = "w-full";\nexport const F = () => <Input className={cn(wide, rowClass)} />;',
  ],
  invalid: [
    {
      code: 'export const G = () => <Button className="min-h-11 px-3 xl:h-8 xl:min-h-8" />;',
      errors: refused("min-h-11", "xl:h-8", "xl:min-h-8"),
    },
    {
      code: 'export const H = () => <NativeSelect className="w-full [&_select]:min-h-11 xl:[&_select]:min-h-9" />;',
      errors: refused("[&_select]:min-h-11", "xl:[&_select]:min-h-9"),
    },
    // A variant with a colon of its own.
    {
      code: 'export const L = () => <Button className="[&:not(:hover)]:h-9 xl:data-[state=a:b]:px-2" />;',
      errors: refused("[&:not(:hover)]:h-9"),
    },
    // Inside a call, a condition and a template literal.
    {
      code: 'export const I = ({ on }) => <Button size="icon" className={cn("shrink-0", on && "size-11")} />;',
      errors: refused("size-11"),
    },
    {
      code: "export const J = ({ tone }) => <Input className={`h-[44px] ${tone}`} />;",
      errors: refused("h-[44px]"),
    },
    // A constant of the same file, at the top and inside the component.
    {
      code: 'const control = "min-h-11";\nexport const K = () => { const tall = `${control} h-9`; return <Select className={cn(tall, "w-40")} />; };',
      errors: refused("h-9", "min-h-11"),
    },
  ],
});
