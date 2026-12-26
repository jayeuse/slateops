/** Python's `str.lstrip` whitespace, character by character (not `\s`). */
export const SPACES =
  "\\t\\n\\x0b\\x0c\\r\\x1c-\\x1f \\x85\\xa0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000";

/**
 * Text that a spreadsheet program could read as a formula, as a regular
 * expression source: a tab, CR or LF first, or = + - @ after leading space or
 * a byte order mark. The same rule as `FORMULA_LIKE` in
 * `backend/app/common/spreadsheet_text.py`: change both together.
 */
export const FORMULA_LIKE = `(?:[\\t\\r\\n]|[${SPACES}\\ufeff]*[=+\\-@])`;
