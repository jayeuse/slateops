"""The short name of an organization comes from its name (cloud-accounts.md O1)."""

import pytest

from app.systems.manage.workspace.provisioning import short_name


@pytest.mark.parametrize(("name", "expected"), [
    ("Reyes & Sons Trading", "reyes-sons-trading"),
    ("  Café  São Paulo!  ", "cafe-sao-paulo"),
    ("株式会社", "organization"),
    ("---", "organization"),
    ("a" * 80, "a" * 60),
    ("b" * 59 + " c", "b" * 59),
], ids=["words", "accents", "no-latin-letter", "only-dashes", "long", "dash-at-the-cut"])
def test_the_short_name_is_always_a_valid_address(name: str, expected: str) -> None:
    assert short_name(name) == expected
