"""School option vocabularies."""

from __future__ import annotations

YEAR_GROUPS = ("Reception", *(f"Year {year}" for year in range(1, 14)))
TERMS = ("Autumn term", "Spring term", "Summer term")
SCHOOL_YEARS = tuple(f"{year}–{year + 1}" for year in range(2024, 2029))
ATTENDANCE_CODES = (
    "L — Late before register closes",
    "U — Late after register closes",
    "I — Illness",
    "M — Medical or dental appointment",
    "C1 — Participating in a performance",
    "R — Religious observance",
    "J1 — Interview",
    "E — Suspended",
    "G — Holiday not authorised",
    "N — Reason not yet established",
    "O — Other or unknown absence",
    "V — Educational visit",
    "P — Approved sporting activity",
    "B — Other off-site activity",
    "Y2 — Travel disruption",
)
