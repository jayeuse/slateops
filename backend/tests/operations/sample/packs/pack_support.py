"""Reads of one sample pack's text and records that the pack tests share."""

from __future__ import annotations

import re
from datetime import date

from operations.sample.blueprint import SampleDataset, SampleRecord
from operations.sample.packs.interface import OrganizationPack
from tests.operations.sample.test_sample_text import MARKERS, RESERVED_DOMAIN


def marked(pack: OrganizationPack, value: str) -> bool:
    """Whether `value` reads as test data; the pack's own trade phrases do not count."""
    cleaned = RESERVED_DOMAIN.sub(" ", value)
    for phrase in pack.text.trade_phrases:
        cleaned = re.sub(re.escape(phrase), " ", cleaned, flags=re.IGNORECASE)
    return bool(MARKERS.search(cleaned))


def strings(value: object) -> list[str]:
    """Every text inside `value`, at any depth."""
    if isinstance(value, str):
        return [value]
    if isinstance(value, dict):
        return [text for item in value.values() for text in strings(item)]
    if isinstance(value, list | tuple):
        return [text for item in value for text in strings(item)]
    return []


def field_value(dataset: SampleDataset, record: SampleRecord, field: str) -> object:
    return record.data.get(dataset.field_ids[record.module_key][field])


def field_number(dataset: SampleDataset, record: SampleRecord, field: str) -> float:
    value = field_value(dataset, record, field)
    assert isinstance(value, int | float), (record.logical_id, field)
    return float(value)


def field_day(dataset: SampleDataset, record: SampleRecord, field: str) -> date | None:
    value = field_value(dataset, record, field)
    return date.fromisoformat(value[:10]) if isinstance(value, str) else None


def edges(dataset: SampleDataset, key: str) -> list[tuple[str, str]]:
    relationship = dataset.relationship_ids[key]
    return [(e.source_record_id, e.target_record_id) for e in dataset.edges
            if e.relationship_id == relationship]  # fmt: skip
