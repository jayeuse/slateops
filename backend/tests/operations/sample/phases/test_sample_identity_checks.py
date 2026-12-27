"""Each ID check of the sample controls keeps its level: loose or strict."""

from __future__ import annotations

import pytest

from operations.sample.controls import (
    account,
    account_partner,
    charts_receipts,
    mfa_verification,
    people_security_verification,
    version_prune,
    version_prune_verification,
)
from operations.sample.phases import verification_plan
from operations.sample.phases.actions import SamplePhaseActionError

NORMAL = "0190a0c4-7a5e-7c1d-9b42-3f6e5d4c2b1a"
CAPITALS = "0190A0C4-7A5E-7C1D-9B42-3F6E5D4C2B1A"
NO_DASHES = "0190a0c47a5e7c1d9b423f6e5d4c2b1a"


@pytest.mark.parametrize("control", [account, account_partner])
def test_a_loose_control_check_accepts_any_spelling_and_names_its_step(control) -> None:
    for spelling in (NORMAL, CAPITALS, NO_DASHES):
        assert control._uuid(spelling, "read_account") == NORMAL
    for wrong in ("not an ID", None):
        with pytest.raises(SamplePhaseActionError, match="identity is invalid") as refused:
            control._uuid(wrong, "read_account")
        assert refused.value.step == "read_account"


@pytest.mark.parametrize(
    "control", [mfa_verification, people_security_verification, version_prune]
)
def test_a_strict_control_check_accepts_one_spelling_and_names_its_step(control) -> None:
    assert control._uuid(NORMAL, "read_account") == NORMAL
    for wrong in (CAPITALS, NO_DASHES, "not an ID", None):
        with pytest.raises(SamplePhaseActionError) as refused:
            control._uuid(wrong, "read_account")
        assert refused.value.step == "read_account"


@pytest.mark.parametrize("reader", [charts_receipts, version_prune_verification])
def test_a_saved_receipt_check_accepts_one_spelling(reader) -> None:
    assert reader._receipt_uuid(NORMAL) == NORMAL
    for wrong in (CAPITALS, NO_DASHES, "not an ID", None):
        with pytest.raises(ValueError, match="not canonical"):
            reader._receipt_uuid(wrong)


def test_the_phase_reader_accepts_any_spelling_and_returns_nothing_for_other_text() -> None:
    for spelling in (NORMAL, CAPITALS, NO_DASHES):
        assert verification_plan._parsed_uuid(spelling) == NORMAL
    for wrong in ("not an ID", None):
        assert verification_plan._parsed_uuid(wrong) is None
