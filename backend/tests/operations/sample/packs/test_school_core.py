from operations.sample.packs import get_pack


def test_school_pack_exposes_the_approved_standard_record_budget() -> None:
    pack = get_pack("school")

    assert pack.identity.key == "school"
    assert len(pack.catalog.modules) == 24
    assert sum(pack.catalog.counts_by_profile["standard"].values()) == 6_183
