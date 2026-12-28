"""Notification policy matrix for the pure recipient helpers; no database or clock fixture."""

from datetime import UTC, datetime, timedelta

import pytest
from uuid6 import uuid7

from app.systems.comms.notifications import _eligible, _keyword, _muted
from app.systems.comms.settings.models import CommsMemberPreferences
from app.systems.comms.settings.resolution import SettingsValues

NOW = datetime(2026, 10, 19, 12, tzinfo=UTC)


def _preference(kind: str | None) -> CommsMemberPreferences | None:
    if kind is None:
        return None
    if kind == "notify-mute":
        return CommsMemberPreferences(notify="mute", mute="off")
    if kind == "conversation-mute":
        return CommsMemberPreferences(notify="all", mute="indefinite")
    if kind == "category-mute":
        return CommsMemberPreferences(
            category_id=uuid7(), notify=None, collapsed=False, mute="indefinite",
        )
    if kind == "timed-mute":
        return CommsMemberPreferences(
            notify="all", mute="until", muted_until=NOW + timedelta(seconds=1),
        )
    if kind == "expired-mute":
        return CommsMemberPreferences(
            notify="all", mute="until", muted_until=NOW - timedelta(seconds=1),
        )
    assert kind == "notify-mentions"
    return CommsMemberPreferences(notify="mentions", mute="off")


def _shared(patch: dict[str, object]) -> dict[str, object]:
    return {
        **SettingsValues().model_dump(mode="json", exclude={"dm_rule"}),
        "keywords": ["NeEdLe"],
        **patch,
    }


@pytest.mark.parametrize(
    (
        "scenario",
        "shared_patch",
        "personal",
        "body",
        "mentioned",
        "followed",
        "preference_kind",
        "expected_muted",
        "expected_eligible",
        "expected_keyword",
        "expected_result",
    ),
    [
        pytest.param(
            "notify-mute", {}, {}, "Private body", True, False, "notify-mute",
            True, True, False, None, id="notify-mute",
        ),
        pytest.param(
            "conversation-mute", {}, {}, "Private body", True, False, "conversation-mute",
            True, True, False, None, id="conversation-mute",
        ),
        pytest.param(
            "category-mute", {}, {}, "Private body", True, False, "category-mute",
            True, True, False, None, id="category-mute",
        ),
        pytest.param(
            "timed-mute", {}, {}, "Private body", True, False, "timed-mute",
            True, True, False, None, id="timed-mute",
        ),
        pytest.param(
            "expired-mute", {}, {}, "Private body", True, False, "expired-mute",
            False, True, False, "comms-mention", id="expired-mute",
        ),
        pytest.param(
            "shared-none", {"notification_mode": "none"}, {}, "Private body",
            True, False, None, False, False, False, None, id="shared-none",
        ),
        pytest.param(
            "personal-none", {}, {"notification_mode": "none"}, "Private body",
            True, False, None, False, False, False, None, id="personal-none",
        ),
        pytest.param(
            "cannot-widen", {"notification_mode": "none"},
            {"notification_mode": "all"}, "Private body",
            True, False, None, False, False, False, None, id="cannot-widen",
        ),
        pytest.param(
            "notify-mentions", {}, {}, "A NEEDLE in hay", False, False, "notify-mentions",
            False, False, True, None, id="notify-mentions",
        ),
        pytest.param(
            "shared-mentions", {"notification_mode": "mentions"}, {}, "Private body",
            False, False, None, False, False, False, None, id="shared-mentions",
        ),
        pytest.param(
            "keyword-mentions", {"notification_mode": "mentions"}, {}, "A NEEDLE in hay",
            False, False, None, False, True, True, "comms-keyword", id="keyword-mentions",
        ),
        pytest.param(
            "personal-keyword", {}, {"keywords": ["personal"]}, "A PERSONAL match",
            False, False, None, False, True, True, "comms-keyword", id="personal-keyword",
        ),
        pytest.param(
            "shared-follow-off", {"notify_followed_threads": False}, {}, "Private body",
            False, True, None, False, False, False, None, id="shared-follow-off",
        ),
        pytest.param(
            "personal-follow-off", {}, {"notify_followed_threads": False}, "Private body",
            False, True, None, False, False, False, None, id="personal-follow-off",
        ),
        pytest.param(
            "shared-quiet", {"quiet_hours_start": "00:00", "quiet_hours_end": "23:59"},
            {}, "Private body", True, False, None,
            False, True, False, "comms-mention", id="shared-quiet",
        ),
        pytest.param(
            "personal-quiet", {}, {"quiet_hours_start": "23:00", "quiet_hours_end": "22:00"},
            "Private body", True, False, None,
            False, True, False, "comms-mention", id="personal-quiet",
        ),
    ],
)
def test_notification_policy_matrix_matches_the_http_results(
    scenario,
    shared_patch,
    personal,
    body,
    mentioned,
    followed,
    preference_kind,
    expected_muted,
    expected_eligible,
    expected_keyword,
    expected_result,
):
    shared = _shared(shared_patch)
    preference = _preference(preference_kind)
    muted = _muted(preference, NOW)
    words = [*shared["keywords"], *personal.get("keywords", [])]
    keyword = _keyword(body, words)
    eligible = _eligible(
        shared,
        personal,
        body,
        mentioned=mentioned,
        followed=followed,
        preference=preference,
    )
    base_kind = (
        "comms-mention"
        if mentioned
        else "comms-thread-reply"
        if followed
        else "comms-keyword"
        if keyword
        else None
    )
    result = base_kind if not muted and base_kind is not None and eligible else None
    assert (scenario, muted, eligible, keyword, result) == (
        scenario,
        expected_muted,
        expected_eligible,
        expected_keyword,
        expected_result,
    )


def test_keyword_matches_trimmed_casefolded_words_and_ignores_blank_ones() -> None:
    assert _keyword("A NEEDLE in hay", ["  NeEdLe  ", "   "]) is True
    assert _keyword("A haystack", [" needle "]) is False


def test_timed_mute_is_strictly_before_its_instant() -> None:
    def until(instant: datetime) -> CommsMemberPreferences:
        return CommsMemberPreferences(notify="all", mute="until", muted_until=instant)

    assert _muted(until(NOW + timedelta(seconds=1)), NOW) is True
    assert _muted(until(NOW), NOW) is False
    assert _muted(until(NOW - timedelta(seconds=1)), NOW) is False
    assert _muted(CommsMemberPreferences(notify="all", mute="indefinite"), NOW) is True
