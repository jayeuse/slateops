"""The digest that publications and import previews store or compare."""

from app.common.digests import canonical_json_sha256


def test_the_digest_of_a_value_never_changes() -> None:
    # The hash comes from the code before the shared helper. A stored digest must still match.
    value = {"b": [1, 2.5, None, True], "a": {"é": "x y", "n": "1"}}
    assert (
        canonical_json_sha256(value)
        == "c8ce10feb9de515627e1ad88df7870ac41a954d7f1f04eb516959a11eed3afcd"
    )
