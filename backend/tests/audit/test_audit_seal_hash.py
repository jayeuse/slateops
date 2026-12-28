"""The chain hash of the audit seal, without PostgreSQL."""

from datetime import timedelta

import pytest

from app.systems.manage.audit import seals
from tests.audit.seal_support import DAY


def test_the_chain_hash_refuses_an_hour_that_is_not_whole() -> None:
    # The hash holds whole seconds, so 00:00:00.5 would share the hash of 00:00.
    with pytest.raises(ValueError, match="whole UTC hour"):
        seals.chain_hash(
            seals.FIRST_PREVIOUS, None, DAY + timedelta(milliseconds=500), 0, seals.EMPTY_HASH
        )
