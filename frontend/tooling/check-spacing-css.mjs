// Checks CSS files in src/app/globals.css and src/app/themes/*.css for
// spacing and vertical-sizing literals off the 4pt grid (>2px, not % 4 === 0).
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const TOOLING_DIR = path.dirname(fileURLToPath(import.meta.url));
const APP_DIR = path.resolve(TOOLING_DIR, "../src/app");
const THEMES_DIR = path.join(APP_DIR, "themes");

const TARGET_PROPERTY_RE =
  /^(?:padding(?:-[a-z]+)*|margin(?:-[a-z]+)*|gap|row-gap|column-gap|height|min-height|max-height|inset(?:-(?:inline|block)(?:-(?:start|end))?)?|top|right|bottom|left)$/;
const EXEMPT_COMMENT_RE = /\/\*\s*spacing:\s*exempt\s*-\s*[^*]+\*\//;
const UNIT_LITERAL_RE =
  /(?<![a-zA-Z0-9_.-])([+-]?(?:\d+\.?\d*|\.\d+))(px|rem|em)(?![a-zA-Z0-9_-])/gi;

function collectCssFiles() {
  const files = [path.join(APP_DIR, "globals.css")];
  const themeEntries = readdirSync(THEMES_DIR, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(".css"))
    .map((entry) => path.join(THEMES_DIR, entry.name))
    .sort();
  return [...files, ...themeEntries];
}

function stripCalcWithVar(value) {
  let result = "";
  let index = 0;
  const lower = value.toLowerCase();
  while (index < value.length) {
    if (lower.startsWith("calc(", index)) {
      let depth = 1;
      let cursor = index + 5;
      while (cursor < value.length && depth > 0) {
        if (value[cursor] === "(") depth += 1;
        else if (value[cursor] === ")") depth -= 1;
        cursor += 1;
      }
      const chunk = value.slice(index, cursor);
      if (chunk.toLowerCase().includes("var(")) {
        result += " ";
      } else {
        result += chunk;
      }
      index = cursor;
    } else {
      result += value[index];
      index += 1;
    }
  }
  return result;
}

function isOffGrid(rawValue) {
  const cleaned = stripCalcWithVar(rawValue);
  UNIT_LITERAL_RE.lastIndex = 0;
  let match;
  while ((match = UNIT_LITERAL_RE.exec(cleaned)) !== null) {
    const num = Number.parseFloat(match[1]);
    const unit = match[2].toLowerCase();
    const px = unit === "px" ? Math.abs(num) : Math.abs(num) * 16;
    if (px <= 2) continue;
    const remainder = px % 4;
    if (remainder > 1e-6 && Math.abs(4 - remainder) > 1e-6) {
      return true;
    }
  }
  return false;
}

function parseDeclarations(source) {
  const declarations = [];
  let line = 1;
  let braceDepth = 0;
  let parenDepth = 0;
  let inComment = false;
  let quote = null;
  let buffer = "";
  let stmtStartLine = null;

  const flushDeclaration = () => {
    const trimmed = buffer.trim();
    const startLine = stmtStartLine ?? line;
    buffer = "";
    stmtStartLine = null;
    if (!trimmed || braceDepth < 1) return;
    const colonIndex = trimmed.indexOf(":");
    if (colonIndex <= 0) return;
    const property = trimmed.slice(0, colonIndex).trim().toLowerCase();
    const value = trimmed.slice(colonIndex + 1).trim();
    if (!property || !value) return;
    declarations.push({ line: startLine, property, value });
  };

  for (let i = 0; i < source.length; i += 1) {
    const ch = source[i];
    const next = source[i + 1];

    if (inComment) {
      if (ch === "*" && next === "/") {
        inComment = false;
        i += 1;
      } else if (ch === "\n") {
        line += 1;
      }
      continue;
    }

    if (quote) {
      buffer += ch;
      if (ch === "\\" && next !== undefined) {
        buffer += next;
        if (next === "\n") line += 1;
        i += 1;
        continue;
      }
      if (ch === quote) quote = null;
      else if (ch === "\n") line += 1;
      continue;
    }

    if (ch === "/" && next === "*") {
      inComment = true;
      i += 1;
      continue;
    }

    if (ch === '"' || ch === "'") {
      if (stmtStartLine === null) stmtStartLine = line;
      quote = ch;
      buffer += ch;
      continue;
    }

    if (ch === "(") {
      if (stmtStartLine === null) stmtStartLine = line;
      parenDepth += 1;
      buffer += ch;
      continue;
    }

    if (ch === ")") {
      if (parenDepth > 0) parenDepth -= 1;
      buffer += ch;
      continue;
    }

    if (ch === "{" && parenDepth === 0) {
      // Preceding text was a selector or at-rule header, not a declaration.
      buffer = "";
      stmtStartLine = null;
      braceDepth += 1;
      continue;
    }

    if (ch === "}" && parenDepth === 0) {
      flushDeclaration();
      if (braceDepth > 0) braceDepth -= 1;
      continue;
    }

    if (ch === ";" && parenDepth === 0) {
      flushDeclaration();
      continue;
    }

    if (ch === "\n") {
      line += 1;
      if (stmtStartLine !== null) buffer += " ";
      continue;
    }

    if (stmtStartLine === null && !/\s/.test(ch)) {
      stmtStartLine = line;
    }
    if (stmtStartLine !== null) {
      buffer += ch;
    }
  }

  return declarations;
}

function scanFile(filePath) {
  const content = readFileSync(filePath, "utf8");
  const lines = content.split(/\r?\n/);
  const declarations = parseDeclarations(content);
  const violations = [];

  for (const decl of declarations) {
    if (!TARGET_PROPERTY_RE.test(decl.property)) continue;
    const sameLine = lines[decl.line - 1] ?? "";
    const prevLine = decl.line > 1 ? (lines[decl.line - 2] ?? "") : "";
    if (EXEMPT_COMMENT_RE.test(sameLine) || EXEMPT_COMMENT_RE.test(prevLine)) {
      continue;
    }
    if (isOffGrid(decl.value)) {
      violations.push(decl);
    }
  }

  return violations;
}

const files = collectCssFiles();
const countsByFile = [];
let total = 0;

for (const filePath of files) {
  const relPath = path.relative(process.cwd(), filePath).replaceAll("\\", "/");
  const violations = scanFile(filePath);
  countsByFile.push({ file: relPath, count: violations.length });
  total += violations.length;
  for (const violation of violations) {
    console.log(
      `${relPath}:${violation.line}  ${violation.property}: ${violation.value}`,
    );
  }
}

console.log("");
console.log("By file:");
for (const entry of countsByFile) {
  console.log(`  ${entry.file}: ${entry.count}`);
}
console.log(`Total: ${total}`);

if (total > 0) {
  process.exit(1);
}
