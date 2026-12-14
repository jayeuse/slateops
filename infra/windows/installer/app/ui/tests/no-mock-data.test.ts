import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const srcDir = path.resolve(here, "../src");

function listFiles(dir: string, out: string[]): void {
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) {
      listFiles(full, out);
    } else if (name.endsWith(".ts") || name.endsWith(".tsx")) {
      out.push(full);
    }
  }
}

// I-UI-1: the UI reads every value from the host. No mockSeed, seedOf,
// scenarios.ts, or sample literals may remain in src/. Copy.iss text
// (src/copy.ts) is exempt: its examples are the normative wizard copy.
describe("no mock data in src (INTEGRATION-SPEC I-UI-1)", () => {
  it("has no seed helpers, scenario imports, or sample literals", () => {
    const files: string[] = [];
    listFiles(srcDir, files);
    expect(files.length).toBeGreaterThan(10);
    const banned: RegExp[] = [
      /\bmockSeed\b/i,
      /\bseedOf\b/,
      /\bscenarios\b/i,
      /\bRiverside\b/,
      /482 913/,
      /maria@/,
      /riverside-learning/,
      /ABCD-EFGH/,
      /E:\\SlateOps/,
      /D:\\SlateOps/,
      /F:\\SlateOps/,
      /C:\\Users\\alex/,
      /office@mail/,
      /mail\.example/,
    ];
    const problems: string[] = [];
    for (const full of files.sort()) {
      const rel = path.relative(srcDir, full);
      if (rel === "copy.ts") continue;
      const text = readFileSync(full, "utf8");
      for (const pattern of banned) {
        if (pattern.test(text)) {
          problems.push(`${rel} matches ${String(pattern)}`);
        }
      }
    }
    expect(problems).toEqual([]);
  });

  it("has no bare seed word left (seedOf, mockSeed, and fallbacks are gone)", () => {
    const files: string[] = [];
    listFiles(srcDir, files);
    const problems: string[] = [];
    for (const full of files.sort()) {
      const rel = path.relative(srcDir, full);
      if (rel === "copy.ts") continue;
      const text = readFileSync(full, "utf8");
      if (/\bseed\b/i.test(text)) {
        problems.push(rel);
      }
    }
    expect(problems).toEqual([]);
  });
});
