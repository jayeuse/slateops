import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { expect, test } from "@playwright/test";

// Only the pill moves when a choice changes (Human Owner, 2026-12-23). Tabs
// and the segmented ToggleGroup in components/ui wrap their own words; an
// option built by hand (a link drawn as a tab, or an element with
// `data-pill-option`) wraps its words in PillLabel. `pill-rails-still.spec.ts`
// measures the owners in a browser; this checks that no option skips them.

const source = join(__dirname, "..", "..", "..", "src");

function files(directory: string): string[] {
  return readdirSync(directory).flatMap((name) => {
    const path = join(directory, name);
    if (statSync(path).isDirectory()) return files(path);
    return name.endsWith(".tsx") ? [path] : [];
  });
}

test("every hand-built pill option wraps its words in PillLabel", () => {
  const owners = join(source, "components", "ui");
  let options = 0;
  const offenders: string[] = [];
  for (const path of files(source)) {
    if (path.startsWith(owners)) continue;
    const text = readFileSync(path, "utf8");
    for (const match of text.matchAll(
      /data-pill-option|data-slot="tabs-trigger"/g,
    )) {
      options += 1;
      // The option ends at its closing tag; spans inside it hold the pill,
      // a color dot or a count.
      const [option] = text
        .slice(match.index)
        .split(/<\/(?!span\b|PillLabel\b)\w+>/, 1);
      if (!option!.includes("<PillLabel>")) {
        const line = text.slice(0, match.index).split("\n").length;
        offenders.push(`${relative(source, path)}:${line}`);
      }
    }
  }
  expect(options).toBeGreaterThan(0);
  expect(offenders).toEqual([]);
});
