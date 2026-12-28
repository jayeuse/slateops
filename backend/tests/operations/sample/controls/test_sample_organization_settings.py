"""Every registered pack can write its workspace settings (live Clinic run stopped here)."""

import pytest

from operations.sample.controls.manage import organization_settings
from operations.sample.packs.registry import pack_keys
from tests.operations.sample.sample_datasets import sample_dataset


@pytest.mark.parametrize("pack", pack_keys())
def test_every_pack_has_an_iso_currency_for_its_workspace(pack: str) -> None:
    settings = organization_settings(sample_dataset("small", pack=pack))

    assert len(settings["currency"]) == 3 and settings["currency"].isupper()
