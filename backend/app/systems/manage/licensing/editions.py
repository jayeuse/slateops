"""The self-hosted editions: limits, Office features and prices (DEC-0029, spec editions.md)."""

from collections.abc import Mapping
from dataclasses import dataclass, replace
from enum import StrEnum


class Edition(StrEnum):
    DESK = "desk"
    OFFICE = "office"
    HEADQUARTERS = "headquarters"
    # Development and test installations without a license file (never production).
    DEVELOPMENT = "development"


class Feature(StrEnum):
    OPENCOMMS = "opencomms"
    DASHBOARDS = "dashboards"
    REPORTS = "reports"
    AUTOMATIONS = "automations"
    GANTT = "gantt"
    AUDIT_VIEWER = "audit_viewer"


class Limit(StrEnum):
    SEATS = "seats"
    GUESTS = "guests"
    DEPARTMENTS = "departments"
    MODULES = "modules"
    RECORDS = "records"
    SHEETS = "sheets"
    SHEET_ROWS = "sheet_rows"
    INVITATION_EMAILS = "invitation_emails"


@dataclass(frozen=True)
class EditionTerms:
    edition: Edition
    name: str
    monthly_usd: int
    yearly_usd: int
    features: frozenset[Feature]
    # None is "no limit". Seats and guests come from the license file for paid editions.
    limits: dict[Limit, int | None]


ALL_FEATURES = frozenset(Feature)
# On-premise editions omit invitation_emails so it never appears in on-premise answers.
_NO_LIMITS: dict[Limit, int | None] = dict.fromkeys(
    limit for limit in Limit if limit is not Limit.INVITATION_EMAILS
)

DESK = EditionTerms(
    Edition.DESK, "Desk", 0, 0, frozenset(),
    {
        Limit.SEATS: 2, Limit.GUESTS: 0, Limit.DEPARTMENTS: 2, Limit.MODULES: 3,
        Limit.RECORDS: 1_000, Limit.SHEETS: 10, Limit.SHEET_ROWS: 1_000,
    },
)
OFFICE = EditionTerms(Edition.OFFICE, "Office", 39, 390, ALL_FEATURES, _NO_LIMITS)
HEADQUARTERS = EditionTerms(
    Edition.HEADQUARTERS, "Headquarters", 89, 890, ALL_FEATURES, _NO_LIMITS
)
DEVELOPMENT = EditionTerms(
    Edition.DEVELOPMENT, "Development", 0, 0, ALL_FEATURES, _NO_LIMITS
)
PAID_SEATS = {Edition.OFFICE: 25, Edition.HEADQUARTERS: 100}
SELLABLE = (DESK, OFFICE, HEADQUARTERS)
TERMS = {terms.edition: terms for terms in (*SELLABLE, DEVELOPMENT)}


def paid_terms(edition: Edition, seats: int) -> EditionTerms:
    """Office or Headquarters with the seats of its license file; guests are 2 per seat."""

    base = TERMS[edition]
    return EditionTerms(
        base.edition, base.name, base.monthly_usd, base.yearly_usd, base.features,
        {**base.limits, Limit.SEATS: seats, Limit.GUESTS: seats * 2},
    )


# The cloud (spec cloud-accounts.md, P3 and P10 to P12). Free has the numbers of Desk. The page
# Licenses changes a number inside these bounds; the features of a level stay in this file.
class Level(StrEnum):
    FREE = "free"
    OFFICE = "office"
    HEADQUARTERS = "headquarters"


CLOUD_FREE = EditionTerms(
    Edition.DESK, "Free", 0, 0, DESK.features, {**DESK.limits, Limit.INVITATION_EMAILS: 10}
)
CLOUD_OFFICE = EditionTerms(
    Edition.OFFICE, "Office", 59, 590, ALL_FEATURES,
    {
        **_NO_LIMITS,
        Limit.SEATS: 25,
        Limit.GUESTS: 50,
        Limit.SHEET_ROWS: 10_000,
        Limit.INVITATION_EMAILS: 100,
    },
)
CLOUD_HEADQUARTERS = EditionTerms(
    Edition.HEADQUARTERS, "Headquarters", 129, 1_290, ALL_FEATURES,
    {
        **_NO_LIMITS,
        Limit.SEATS: 100,
        Limit.GUESTS: 200,
        Limit.SHEET_ROWS: 10_000,
        Limit.INVITATION_EMAILS: 100,
    },
)
CLOUD_TERMS = {
    Level.FREE: CLOUD_FREE,
    Level.OFFICE: CLOUD_OFFICE,
    Level.HEADQUARTERS: CLOUD_HEADQUARTERS,
}
# A typing mistake cannot stop the server: no level and no account goes above these.
HIGHEST_NUMBERS: dict[Limit, int] = {
    Limit.SEATS: 1_000, Limit.GUESTS: 2_000, Limit.DEPARTMENTS: 200, Limit.MODULES: 100,
    Limit.RECORDS: 1_000_000, Limit.SHEETS: 1_000, Limit.SHEET_ROWS: 10_000,
    Limit.INVITATION_EMAILS: 1_000,
}


def lowest_number(limit: Limit) -> int:
    """An organization always has its owner, so a level holds at least one person."""

    return 1 if limit is Limit.SEATS else 0


def cloud_terms(level: Level, *numbers: Mapping[str, int]) -> EditionTerms:
    """The terms of a level with its changed numbers, then with the numbers of one account.

    A later mapping wins. An unknown name or a number outside the bounds is ignored, so a row
    from another release cannot open or stop an organization.
    """

    base = CLOUD_TERMS[level]
    limits = dict(base.limits)
    for changed in numbers:
        for limit in Limit:
            number = changed.get(limit.value)
            if type(number) is int and lowest_number(limit) <= number <= HIGHEST_NUMBERS[limit]:
                limits[limit] = number
    return replace(base, limits=limits)
