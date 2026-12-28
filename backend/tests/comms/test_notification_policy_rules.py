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
        "shared_patch", "personal", "body", "mentioned", "followed", "preference_kind",
        "expected_muted", "expected_eligible", "expected_keyword",
    ),
    [
        pytest.param(
            {}, {}, "Private body", True, False, "notify-mute",
            True, True, False, id="notify-mute",
        ),
        pytest.param(
            {}, {}, "Private body", True, False, "conversation-mute",
            True, True, False, id="conversation-mute",
        ),
        pytest.param(
            {}, {}, "Private body", True, False, "category-mute",
            True, True, False, id="category-mute",
        ),
        pytest.param(
            {}, {}, "Private body", True, False, "timed-mute",
            True, True, False, id="timed-mute",
        ),
        pytest.param(
            {}, {}, "Private body", True, False, "expired-mute",
            False, True, False, id="expired-mute",
        ),
        pytest.param(
            {"notification_mode": "none"}, {}, "Private body", True, False, None,
            False, False, False, id="shared-none",
        ),
        pytest.param(
            {}, {"notification_mode": "none"}, "Private body", True, False, None,
            False, False, False, id="personal-none",
        ),
        pytest.param(
            {"notification_mode": "none"}, {"notification_mode": "all"},
            "Private body", True, False, None,
            False, False, False, id="cannot-widen",
        ),
        pytest.param(
            {}, {}, "A NEEDLE in hay", False, False, "notify-mentions",
            False, False, True, id="notify-mentions",
        ),
        pytest.param(
            {}, {}, "Private body", True, False, "notify-mentions",
            False, True, False, id="notify-mentions-and-mentioned",
        ),
        pytest.param(
            {"notification_mode": "mentions"}, {}, "Private body", False, False, None,
            False, False, False, id="shared-mentions",
        ),
        pytest.param(
            {"notification_mode": "mentions"}, {}, "A NEEDLE in hay", False, False, None,
            False, True, True, id="keyword-mentions",
        ),
        pytest.param(
            {}, {"keywords": ["personal"]}, "A PERSONAL match", False, False, None,
            False, True, True, id="personal-keyword",
        ),
        pytest.param(
            {"notify_followed_threads": False}, {}, "Private body", False, True, None,
            False, False, False, id="shared-follow-off",
        ),
        pytest.param(
            {}, {"notify_followed_threads": False}, "Private body", False, True, None,
            False, False, False, id="personal-follow-off",
        ),
        pytest.param(
            {"quiet_hours_start": "00:00", "quiet_hours_end": "23:59"}, {},
            "Private body", True, False, None,
            False, True, False, id="shared-quiet",
        ),
        pytest.param(
            {}, {"quiet_hours_start": "23:00", "quiet_hours_end": "22:00"},
            "Private body", True, False, None,
            False, True, False, id="personal-quiet",
        ),
    ],
)
def test_notification_policy_matrix(
    shared_patch, personal, body, mentioned, followed, preference_kind,
    expected_muted, expected_eligible, expected_keyword,
):
    """The message is delivered only to a person who is not muted and is eligible."""

    shared = _shared(shared_patch)
    preference = _preference(preference_kind)
    words = [*shared["keywords"], *personal.get("keywords", [])]
    eligible = _eligible(
        shared, personal, body, mentioned=mentioned, followed=followed, preference=preference,
    )
    assert (_muted(preference, NOW), eligible, _keyword(body, words)) == (
        expected_muted, expected_eligible, expected_keyword,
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
