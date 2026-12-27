"""Only a verified authenticator app counts as a second factor."""

from uuid import UUID

import pytest

from app.core.integrations.supabase_auth import ProviderFactor, ProviderUser, has_verified_totp
from app.systems.access.identity.mfa import requires_mfa

PROVIDER_ID = UUID("018f0000-0000-7000-8000-0000000c1001")
FACTOR_ID = UUID("018f0000-0000-7000-8000-0000000c1002")

FACTORS = [
    pytest.param([], False, id="none"),
    pytest.param([("totp", "verified")], True, id="verified totp"),
    pytest.param([("totp", "unverified")], False, id="unverified totp"),
    pytest.param([("phone", "verified")], False, id="verified phone"),
    pytest.param([("totp", "unverified"), ("phone", "verified")], False, id="split over two"),
    pytest.param([("phone", "verified"), ("totp", "verified")], True, id="second is totp"),
]


def _account(factors: list[tuple[str, str]]) -> ProviderUser:
    return ProviderUser(
        id=PROVIDER_ID,
        banned_until=None,
        factors=tuple(ProviderFactor(FACTOR_ID, kind, status) for kind, status in factors),
    )


@pytest.mark.parametrize(("factors", "expected"), FACTORS)
def test_a_verified_authenticator_app_makes_the_second_step_required(
    factors: list[tuple[str, str]], expected: bool
) -> None:
    assert has_verified_totp(_account(factors)) is expected
    assert requires_mfa(None, None, _account(factors)) is expected
