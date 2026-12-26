"""The one rule for text that a spreadsheet program could read as a formula.

Every CSV export uses it. The browser has the same rule for its own exports and for the sheet
import, which takes the mark away again:
``frontend/src/lib/spreadsheet-text.ts``. Change both together.
"""

import re

# A tab, carriage return or line feed first, or a formula character after leading space. The
# space is what ``str.lstrip`` removes, listed so the browser can use the same class, and the
# byte order mark.
FORMULA_LIKE = (
    r"(?:[\t\r\n]|[\t\n\x0b\x0c\r\x1c-\x1f \x85\xa0\u1680\u2000-\u200a\u2028\u2029"
    r"\u202f\u205f\u3000\ufeff]*[=+\-@])"
)
_FORMULA_LIKE = re.compile(FORMULA_LIKE)


def safe_text(value: str) -> str:
    """One leading apostrophe when the text is formula-like, so it stays text."""

    return "'" + value if _FORMULA_LIKE.match(value) else value
