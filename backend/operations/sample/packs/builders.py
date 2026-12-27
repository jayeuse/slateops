"""The builders that the sample packs share.

A builder that differs in one pack stays in that pack; none here has a mode for one pack.
A builder that needs a pack's own data takes it first, and the pack binds it with ``partial``.
"""

from __future__ import annotations

import random
from collections.abc import Callable, Collection, Mapping
from datetime import date, timedelta
from typing import Any

from operations.sample.packs.interface import FieldValueGenerator, OrganizationPack
from operations.sample.packs.types import (
    OMIT,
    Cardinality,
    FieldSpec,
    FieldType,
    JsonValue,
    ModuleSpec,
    PersonSpec,
    RelationshipSpec,
)
from operations.sample.realism import (
    DIRT,
    DateCluster,
    DateShape,
    dirty_text,
    dirty_value,
    easter_sunday,
    nth_weekday,
)

# The first records of each module are named cases; their values stay exact.
PINNED = 10


# Catalog


def _field(
    key: str,
    name: str,
    type_: FieldType,
    value_kind: str,
    *,
    required: bool = False,
    options: tuple[str, ...] = (),
    default: JsonValue = None,
    has_default: bool = False,
    minimum: int | float | None = None,
    maximum: int | float | None = None,
    step: int | float | None = None,
) -> FieldSpec:
    return FieldSpec(
        key,
        name,
        type_,
        value_kind,
        required,
        options,
        default,
        has_default,
        minimum,
        maximum,
        step,
    )


def _choice(
    key: str,
    name: str,
    options: tuple[str, ...],
    *,
    required: bool = False,
    default: str | None = None,
    value_kind: str = "choice",
) -> FieldSpec:
    """A Select with a default: the first option unless another is named."""
    selected = default if default is not None else options[0]
    return _field(
        key,
        name,
        "Select",
        value_kind,
        required=required,
        options=options,
        default=selected,
        has_default=True,
    )


def _optional_choice(key: str, name: str, options: tuple[str, ...], value_kind: str) -> FieldSpec:
    """A Select that stays empty until it applies."""
    return _field(key, name, "Select", value_kind, options=options)


def _flag(key: str, name: str) -> FieldSpec:
    """A follow-up flag that a Set-field rule turns on; people leave it off."""
    return _field(key, name, "Checkbox", "flag", default=False, has_default=True)


def _check(key: str, name: str) -> FieldSpec:
    return _field(key, name, "Checkbox", "boolean", default=False, has_default=True)


def _money(key: str, name: str, value_kind: str, *, required: bool = False) -> FieldSpec:
    return _field(key, name, "Number", value_kind, required=required, minimum=0, step=0.01)


def _module(
    key: str,
    name: str,
    department: str,
    prefix: str,
    date_name: str,
    statuses: tuple[str, ...],
    standard_count: int,
    fields: tuple[FieldSpec, ...],
) -> ModuleSpec:
    common = (
        _field("name", "Name", "Text", "title", required=True),
        _choice("status", "Status", statuses, required=True, value_kind="status"),
        _field("owner", "Assigned to", "User", "owner"),
        _field("notes", "Notes", "Long text", "notes", default="", has_default=True),
    )
    return ModuleSpec(
        key,
        name,
        department,
        prefix,
        date_name,
        statuses,
        standard_count,
        (*common, *fields),
    )


def _link(
    key: str, name: str, source: str, target: str, cardinality: Cardinality = "one-to-many"
) -> RelationshipSpec:
    """A link inside one department: the later (target) record links to its parent."""
    return RelationshipSpec(key, name, source, target, cardinality)


def _names(
    key: str, name: str, source: str, target: str, cardinality: Cardinality = "many-to-many"
) -> RelationshipSpec:
    """The record that names another one links itself once both exist (plan rule 11).

    A child that names one parent with several children stays many-to-many (contract rule 5).
    """
    return RelationshipSpec(key, name, source, target, cardinality, child="source")


# People


def _email(name: str, domain: str) -> tuple[str, str]:
    first, last = name.lower().split()
    return f"{first}.{last}@{domain}", f"{first}_{last}"


def _member(
    domain: str,
    key: str,
    name: str,
    title: str,
    groups: tuple[str, ...],
    *,
    status: str = "active",
    actor: str | None = None,
) -> PersonSpec:
    email, username = _email(name, domain)
    return PersonSpec(
        key=key,
        email=email,
        username=username,
        name=name,
        title=title,
        role="member",
        status=status,
        groups=groups,
        actor=actor,
    )


def _guest(key: str, name: str, title: str, domain: str, group: str, sponsor: str) -> PersonSpec:
    email, username = _email(name, domain)
    return PersonSpec(
        key=key,
        email=email,
        username=username,
        name=name,
        title=title,
        role="guest",
        status="active",
        groups=(group,),
        sponsor=sponsor,
    )


def _rows(
    department: str, modules: tuple[str, ...], level: str
) -> tuple[tuple[str, str | None, str], ...]:
    return tuple((department, module, level) for module in modules)


# Text


def _words(value: str) -> tuple[str, ...]:
    return tuple(part.strip() for part in value.split("|"))


def board_kind(board: Mapping[str, Any]) -> str:
    department = board.get("department_key")
    if department is None:
        return "company"
    return f"project:{department}" if board.get("scope") == "project" else str(department)


def dashboard_name(department_name: str) -> str:
    return f"{department_name} overview"


def report_names(
    module_label: Callable[[str], str], module_key: str, cadence: str, group_name: str | None
) -> tuple[str, str]:
    title = f"{cadence.title()} {module_label(module_key).lower()} summary"
    subtitle = f"Grouped by {group_name.lower()}" if group_name else "All records with row count"
    return title, subtitle


# Dates


def philippine_holidays(year: int) -> set[date]:
    """The Philippine holidays that every pack closes on; a pack adds its own days."""
    easter = easter_sunday(year)
    fixed = ((1, 1), (4, 9), (5, 1), (6, 12), (8, 21), (11, 1), (11, 30), (12, 8), (12, 25),
             (12, 30), (12, 31))  # fmt: skip
    return {
        *(date(year, month, day) for month, day in fixed),
        easter - timedelta(days=3),  # Maundy Thursday
        easter - timedelta(days=2),  # Good Friday
        nth_weekday(year, 8, 0, -1),  # National Heroes Day
    }


def last_working_day(holidays: Callable[[date], Collection[date]], anchor: date) -> date:
    day = anchor
    while day.weekday() >= 5 or day in holidays(anchor):
        day -= timedelta(days=1)
    return day


def date_cluster(
    holidays: Callable[[date], frozenset[date]],
    seasons: Mapping[str, Mapping[int, float]],
    go_live_share: float,
    season: str,
    anchor: date,
    earliest: int,
    latest: int,
) -> DateCluster:
    return DateCluster(
        DateShape(
            start=anchor + timedelta(days=earliest),
            end=anchor + timedelta(days=latest),
            holidays=holidays(anchor),
            seasons=seasons.get(season, {}),
            go_live_share=go_live_share,
        )
    )


# Field values


def _user(key: str) -> str:
    return f"@user:{key}"


def _frozen(counts: Mapping[str, int]) -> tuple[tuple[str, int], ...]:
    return tuple(sorted(counts.items()))


_DIRTY_KINDS = frozenset({"title", "notes", "phone", "email", "url"})


def _field_value(
    clean_field_value: FieldValueGenerator,
    near_duplicate_modules: Collection[str],
    country_code: str,
    organization: OrganizationPack,
    module: ModuleSpec,
    field: FieldSpec,
    index: int,
    seed: int,
    anchor: date,
    counts: Mapping[str, int],
) -> JsonValue | object:
    """The value as people type it (spec R6, R7); pinned records stay exact."""
    value = clean_field_value(organization, module, field, index, seed, anchor, counts)
    if index < PINNED or value is OMIT or field.value_kind not in _DIRTY_KINDS:
        return value
    kind = field.value_kind
    previous = index - 1 >= PINNED
    if kind == "title" and module.key in near_duplicate_modules and index >= 2 * PINNED:
        rng = random.Random(f"{seed}:{module.key}:{index}:near-duplicate")
        if rng.random() < 0.03:
            other = clean_field_value(organization, module, field, index - 7, seed, anchor, counts)
            if isinstance(other, str):
                return dirty_text(rng, other)
    note = (clean_field_value(organization, module, field, index - 1, seed, anchor, counts)
            if kind == "notes" and previous else None)  # fmt: skip
    return dirty_value(
        random.Random(f"{seed}:{module.key}:{index}:{field.key}:dirt"),
        kind,
        value,
        required=field.required,
        country_code=country_code,
        quick_entry=random.Random(f"{seed}:{module.key}:{index}:quick").random() < DIRT.quick_entry,
        previous_note=note if isinstance(note, str) else None,
    )
