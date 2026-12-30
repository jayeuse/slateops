"""Unit tests for cloud invite link codes, status rules, schemas, classification and migration."""

import importlib.util
import re
from datetime import UTC, datetime, timedelta
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock

import pytest
from fastapi import HTTPException
from pydantic import SecretStr, ValidationError
from uuid6 import uuid7

from app.systems.access.invite_links import joining, links
from app.systems.access.invite_links.models import OrganizationInviteLink
from app.systems.access.invite_links.schemas import (
    InviteLinkCreateRequest,
    JoinCodeRequest,
)
from app.systems.access.users.models import Membership, User, UserStatus
from app.systems.platform.scheduling.models import InAppNotification

NOW = datetime(2026, 12, 30, 12, 0, tzinfo=UTC)


def test_invite_link_code_generation_normalization_and_hashing(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Break: generated codes are too short or non-URL-safe, hashing ignores the server key,
    # or the URL puts the code in the query string instead of the fragment.
    settings = SimpleNamespace(
        security_event_server_key=SecretStr("key-one"),
        public_origin="https://cloud.example.test",
    )
    monkeypatch.setattr(links, "get_settings", lambda: settings)

    first = links.generate_code()
    second = links.generate_code()
    assert first != second
    assert len(first) >= 32
    assert re.fullmatch(r"[A-Za-z0-9_-]+", first)
    assert links.invite_link_url(first) == f"https://cloud.example.test/join#{first}"

    first_hash = links.hash_code(f"  {first}  ")
    assert re.fullmatch(r"[0-9a-f]{64}", first_hash)
    assert first_hash == links.hash_code(first)
    assert first not in first_hash

    settings.security_event_server_key = SecretStr("key-two")
    assert links.hash_code(first) != first_hash

    for bad in ("", "   ", "short", "a" * 31, "a" * 129, "a" * 31 + "!"):
        with pytest.raises(ValueError, match="Invalid invite link code"):
            links.normalize_code(bad)


@pytest.mark.parametrize(
    ("turned_off", "ends_delta", "uses", "max_uses", "maker_admin", "expected"),
    [
        (False, timedelta(minutes=1), 0, 5, True, "active"),
        (False, timedelta(minutes=1), 4, 5, True, "active"),
        (False, timedelta(minutes=1), 5, 5, True, "full"),
        (False, timedelta(seconds=0), 0, 5, True, "ended"),
        (False, timedelta(seconds=-1), 5, 5, True, "ended"),
        (True, timedelta(minutes=1), 0, 5, True, "off"),
        (True, timedelta(seconds=-1), 5, 5, True, "off"),
        (False, timedelta(minutes=1), 0, 5, False, "off"),
        (False, timedelta(seconds=-1), 0, 5, False, "off"),
    ],
)
def test_invite_link_status_precedence(
    turned_off: bool,
    ends_delta: timedelta,
    uses: int,
    max_uses: int,
    maker_admin: bool,
    expected: str,
) -> None:
    # Break: ended, full, turned-off or former-admin links stay active or report wrong status.
    row = OrganizationInviteLink(
        org_id=uuid7(),
        code_hash="a" * 64,
        role="member",
        approval=True,
        ends_at=NOW + ends_delta,
        max_uses=max_uses,
        maker_user_id=uuid7(),
        turned_off_at=NOW - timedelta(minutes=1) if turned_off else None,
    )
    assert links.link_status(row, uses=uses, maker_is_admin=maker_admin, now=NOW) == expected


def test_invite_link_create_schema_enforces_bounds_and_guest_end_rules() -> None:
    # Break: member links accept guest end dates, guest links omit them, or bounds accept bools.
    future = NOW + timedelta(days=10)
    member = InviteLinkCreateRequest(role="member")
    assert member.note == ""
    assert member.approval is True
    assert member.days == 7
    assert member.max_uses == 25
    assert member.guest_access_ends_at is None

    guest = InviteLinkCreateRequest(
        note="  Partners  ",
        role="guest",
        approval=False,
        days=30,
        max_uses=100,
        guest_access_ends_at=future,
    )
    assert guest.note == "Partners"
    assert guest.guest_access_ends_at == future

    bad_payloads: list[dict[str, object]] = [
        {"role": "admin"},
        {"role": "member", "guest_access_ends_at": future.isoformat()},
        {"role": "guest"},
        {"role": "guest", "guest_access_ends_at": "2027-01-10T12:00:00"},
        {"role": "member", "note": "x" * 101},
        {"role": "member", "days": 0},
        {"role": "member", "days": 31},
        {"role": "member", "days": True},
        {"role": "member", "max_uses": 0},
        {"role": "member", "max_uses": 101},
        {"role": "member", "max_uses": False},
        {"role": "member", "extra": "nope"},
    ]
    for payload in bad_payloads:
        with pytest.raises(ValidationError):
            InviteLinkCreateRequest.model_validate(payload)


def test_join_code_request_schema_forbids_blank_and_extra() -> None:
    # Break: blank codes or extra fields pass request validation.
    assert JoinCodeRequest(code="  abc  ").code == "abc"
    for payload in ({"code": ""}, {"code": "   "}, {"code": "a" * 129}, {"code": "a", "x": 1}):
        with pytest.raises(ValidationError):
            JoinCodeRequest.model_validate(payload)


def _user() -> User:
    return User(
        id=uuid7(),
        email="ana@example.test",
        username="ana",
        status=UserStatus.ACTIVE.value,
        is_deleted=False,
    )


def _membership(
    *,
    role: str = "member",
    status: str = "active",
    is_deleted: bool = False,
    accepted: bool = True,
    sent_at: datetime | None = None,
    expires_at: datetime | None = None,
) -> Membership:
    return Membership(
        org_id=uuid7(),
        user_id=uuid7(),
        role=role,
        status=status,
        is_deleted=is_deleted,
        deleted_at=NOW if is_deleted else None,
        invitation_accepted_at=NOW if accepted else None,
        invitation_sent_at=sent_at,
        expires_at=expires_at,
    )


@pytest.mark.parametrize(
    (
        "membership",
        "link_role",
        "link_approval",
        "has_waiting",
        "expected_state",
        "expected_reason",
    ),
    [
        # New person
        (None, "member", False, False, "open", None),
        (None, "member", True, False, "open", "approval"),
        (None, "guest", False, False, "open", None),
        # Already waiting request wins over membership checks
        (None, "member", False, True, "waiting", None),
        # Active memberships
        (_membership(role="admin"), "member", False, False, "member", None),
        (_membership(role="member"), "member", False, False, "member", None),
        (_membership(role="member"), "guest", False, False, "member", None),
        (
            _membership(role="guest", expires_at=NOW + timedelta(days=5)),
            "guest",
            False,
            False,
            "member",
            None,
        ),
        # L8: active guest with member link -> always a request with reason "guest"
        (
            _membership(role="guest", expires_at=NOW + timedelta(days=5)),
            "member",
            False,
            False,
            "open",
            "guest",
        ),
        # L8: removed (or left) -> always a request with reason "removed"
        (_membership(role="member", is_deleted=True), "member", False, False, "open", "removed"),
        (_membership(role="guest", is_deleted=True), "guest", False, False, "open", "removed"),
        # L8: disabled -> always a request with reason "paused"
        (_membership(role="member", status="disabled"), "member", False, False, "open", "paused"),
        (_membership(role="guest", status="disabled"), "member", False, False, "open", "paused"),
        # L8: expired guest -> member link gives "guest", guest link gives "paused"
        (
            _membership(role="guest", expires_at=NOW - timedelta(seconds=1)),
            "member",
            False,
            False,
            "open",
            "guest",
        ),
        (
            _membership(role="guest", expires_at=NOW - timedelta(seconds=1)),
            "guest",
            False,
            False,
            "open",
            "paused",
        ),
        # Live waiting invitation vs cancelled/expired invitation: then an administrator decides
        (
            _membership(status="pending", accepted=False, sent_at=NOW - timedelta(days=1)),
            "member",
            False,
            False,
            "invited",
            None,
        ),
        (
            _membership(status="pending", accepted=False, sent_at=NOW - timedelta(days=7)),
            "member",
            False,
            False,
            "open",
            "approval",
        ),
        (
            _membership(status="pending", accepted=False, sent_at=None),
            "member",
            False,
            False,
            "open",
            "approval",
        ),
    ],
)
def test_join_classification_rules(
    membership: Membership | None,
    link_role: str,
    link_approval: bool,
    has_waiting: bool,
    expected_state: str,
    expected_reason: str | None,
) -> None:
    # Break: L8 skips approval for a guest/paused/removed person, treats an expired invitation
    # as live, or replaces an active member with a guest link.
    actor = _user()
    if membership is not None:
        membership.user_id = actor.id
    decision = joining.classify_join(
        actor=actor,
        membership=membership,
        has_waiting_request=has_waiting,
        link_role=link_role,
        link_approval=link_approval,
        invitation_expiry_days=7,
        now=NOW,
    )
    assert decision.state == expected_state
    assert decision.reason == expected_reason


def test_newest_migration_reference_check_matches_model() -> None:
    # Break: migration check constraint drifts from InAppNotification or wrong down_revision.
    versions = Path(__file__).resolve().parents[2] / "migrations" / "versions"
    matches = sorted(versions.glob("*_device_recovery_and_notice_kinds.py"))
    assert len(matches) == 1
    spec = importlib.util.spec_from_file_location("migration_device_recovery", matches[0])
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    assert module.down_revision == "e2b6c9a4d7f1"
    constraints = {
        constraint.name: str(constraint.sqltext)
        for constraint in InAppNotification.__table__.constraints
        if constraint.name == "ck_in_app_notifications_reference"
    }
    assert constraints["ck_in_app_notifications_reference"] == module._NEW_REFERENCE_CHECK


def test_join_limit_counts_one_ipv6_network_together_and_names_the_wait(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Break: each address of one IPv6 network gets its own limit, or the answer names no wait.
    keys: list[str] = []

    def full(_db: object, items: tuple[tuple[object, str], ...], **_options: object) -> int:
        keys.append(items[0][1])
        return 45

    monkeypatch.setattr(links, "consume_budgets", full)
    for source in ("2001:db8:1:2::1", "2001:db8:1:2:ffff::9", "198.18.0.1"):
        db = Mock()
        with pytest.raises(HTTPException) as refused:
            links.enforce_join_rate_limit(db, source=source, now=NOW, enforce=True)
        assert refused.value.status_code == 429
        assert refused.value.headers == {"Cache-Control": "no-store", "Retry-After": "45"}
        db.commit.assert_called_once()
    assert keys == ["2001:db8:1:2::/64", "2001:db8:1:2::/64", "198.18.0.1"]
