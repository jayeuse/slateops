"""Every seed must give each record-created automation at least one authored record."""

from datetime import date

import pytest

from operations.sample.packs.registry import get_pack, pack_keys
from operations.sample.population.automations import validate_automation_candidates
from operations.sample.scenario import build_dataset

# Seven-pack run on 2026-10-30: Harbor seed 13780166122446134890 stopped at its
# baseline with "No authored record exercises automation urgent-request-created". The
# rule needs an Open, Urgent service request; status and priority were drawn
# separately, so 37 of 200 seeds had none.
SEEDS = (13780166122446134890, 42, 62, 101, *range(40))
SEED_GROUPS = tuple(
    pytest.param(SEEDS[index:index + 9], id=f"seeds-{index // 9 + 1}")
    for index in range(0, len(SEEDS), 9)
)


@pytest.mark.parametrize("seeds", SEED_GROUPS)
@pytest.mark.parametrize("pack_key", pack_keys())
def test_every_seed_authors_a_record_for_each_created_automation(
    pack_key: str, seeds: tuple[int, ...]
) -> None:
    pack = get_pack(pack_key)
    for seed in seeds:
        try:
            validate_automation_candidates(
                build_dataset("small", seed, date(2026, 10, 30), organization=pack)
            )
        except Exception as error:
            pytest.fail(f"{pack_key} automation candidate failure: seed {seed}: {error}")
