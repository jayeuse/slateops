"""SP-U3: status path validation, evaluation, messages, and caching unit tests (no DB)."""

from __future__ import annotations

import importlib
from datetime import UTC, datetime
from types import SimpleNamespace
from typing import Any
from uuid import UUID

import pytest
from fastapi import HTTPException
from pydantic import ValidationError
from uuid6 import uuid7

from app.systems.access.users.models import User
from app.systems.manage.audit.context import set_audit_actor
from app.systems.sandbox.calculated import rollups
from app.systems.sandbox.fields.models import Field, FieldType
from app.systems.sandbox.guards import evaluate, schemas, service
from app.systems.sandbox.guards.models import ModuleGuard
from app.systems.sandbox.records.importing import PreparedImportRow, evaluate_import_preview_guards
from app.systems.sandbox.records.models import Record

ORG_ID = UUID("018f0000-0000-7000-8000-0000000f0001")
DEPT_ID = UUID("018f0000-0000-7000-8000-0000000f0002")
MODULE_ID = UUID("018f0000-0000-7000-8000-0000000f0003")
NOW = datetime(2026, 12, 7, 8, 0, tzinfo=UTC)

OPT_DRAFT = str(uuid7())
OPT_SUBMITTED = str(uuid7())
OPT_APPROVED = str(uuid7())
OPT_REJECTED = str(uuid7())

PERSON_A = uuid7()
PERSON_B = uuid7()
PERSON_C = uuid7()
GROUP_LEADS = uuid7()
GROUP_OTHER = uuid7()


def _status_paths_mod() -> Any:
    return importlib.import_module("app.systems.sandbox.guards.status_paths")


def _field(
    field_id: UUID,
    name: str,
    field_type: FieldType,
    *,
    config: dict[str, Any] | None = None,
    deleted: bool = False,
    position: int = 0,
) -> Field:
    return Field(
        id=field_id,
        org_id=ORG_ID,
        module_id=MODULE_ID,
        name=name,
        type=field_type,
        required=False,
        position=position,
        is_deleted=deleted,
        config=config or {},
        created_at=NOW,
        updated_at=NOW,
    )


def _select_field(
    field_id: UUID | None = None,
    name: str = "Status",
    *,
    options: list[dict[str, str]] | None = None,
    default_value: str | None = None,
    deleted: bool = False,
) -> Field:
    opts = options if options is not None else [
        {"id": OPT_DRAFT, "label": "Draft"},
        {"id": OPT_SUBMITTED, "label": "Submitted"},
        {"id": OPT_APPROVED, "label": "Approved"},
    ]
    cfg: dict[str, Any] = {"options": opts}
    if default_value is not None:
        cfg["defaultValue"] = default_value
    return _field(field_id or uuid7(), name, FieldType.SELECT, config=cfg, deleted=deleted)


def _ac23_moves(approver_id: UUID, requested_by_id: UUID) -> list[dict[str, Any]]:
    return [
        {
            "from": None,
            "to": OPT_DRAFT,
            "who": {"group_ids": [], "user_field_ids": [], "except_user_field_ids": []},
        },
        {
            "from": OPT_DRAFT,
            "to": OPT_SUBMITTED,
            "who": {"group_ids": [], "user_field_ids": [], "except_user_field_ids": []},
        },
        {
            "from": OPT_SUBMITTED,
            "to": OPT_APPROVED,
            "who": {
                "group_ids": [],
                "user_field_ids": [str(approver_id)],
                "except_user_field_ids": [str(requested_by_id)],
            },
        },
    ]


def _status_guard(
    status_field_id: UUID,
    moves: list[dict[str, Any]],
    *,
    name: str = "Approval path",
    enabled: bool = True,
    repair: dict[str, Any] | None = None,
    deleted: bool = False,
) -> ModuleGuard:
    return ModuleGuard(
        id=uuid7(),
        org_id=ORG_ID,
        module_id=MODULE_ID,
        added_by_department_id=DEPT_ID,
        name=name,
        kind="status_path",
        severity="refuse",
        match="all",
        conditions=[],
        required_field_id=None,
        status_field_id=status_field_id,
        moves=moves,
        message=name,
        enabled=enabled,
        repair=repair,
        position=0,
        is_deleted=deleted,
        deleted_at=NOW if deleted else None,
        created_at=NOW,
        updated_at=NOW,
    )


def _actor() -> User:
    return User(
        id=uuid7(),
        username="mgr",
        email="mgr@example.com",
        status="active",
        is_deleted=False,
    )


def test_status_path_schemas_accept_moves_and_reject_invalid_shapes() -> None:
    """GuardCreateRequest and StatusMove enforce status_path wire contracts (spec 7)."""

    status_id = uuid7()
    approver_id = uuid7()
    requested_by_id = uuid7()

    req = schemas.GuardCreateRequest(
        name="Approval path",
        kind="status_path",
        severity="refuse",
        status_field_id=status_id,
        moves=_ac23_moves(approver_id, requested_by_id),
    )
    assert req.conditions == []
    assert req.message is None
    assert req.moves is not None and len(req.moves) == 3

    with pytest.raises(ValidationError):
        schemas.GuardCreateRequest(
            name="Bad severity",
            kind="status_path",
            severity="warn",
            status_field_id=status_id,
            moves=_ac23_moves(approver_id, requested_by_id),
        )

    with pytest.raises(ValidationError):
        schemas.StatusMove.model_validate({"from": None, "to": OPT_DRAFT, "extra": 1})


def test_validate_status_path_definition_checks_and_normalizes(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Save validation maps every invalid definition to 422 guard_invalid with its reason."""

    sp = _status_paths_mod()
    status = _select_field()
    approver = _field(uuid7(), "Approver", FieldType.USER, position=1)
    requested_by = _field(uuid7(), "Requested by", FieldType.USER, position=2)
    text_field = _field(uuid7(), "Notes", FieldType.TEXT, position=3)
    lookup_select = _field(
        uuid7(),
        "Lookup status",
        FieldType.CALCULATED,
        config={"kind": "lookup", "result_type": "select"},
        position=4,
    )
    deleted_user = _field(uuid7(), "Old user", FieldType.USER, deleted=True, position=5)
    fields = [status, approver, requested_by, text_field, lookup_select, deleted_user]

    monkeypatch.setattr(sp, "_manageable_group_ids", lambda _db, _org, _actor, gids: list(gids))

    valid = service.validate_guard_definition(
        fields=fields,
        kind="status_path",
        conditions=[],
        required_field_id=None,
        status_field_id=status.id,
        moves=_ac23_moves(approver.id, requested_by.id),
        actor=_actor(),
        db=SimpleNamespace(info={}),
    )
    assert valid["conditions"] == []
    assert valid["required_field_id"] is None
    assert valid["status_field_id"] == status.id
    assert valid["moves"] == _ac23_moves(approver.id, requested_by.id)

    def _expect_reason(expected_reason: str, **kwargs: Any) -> None:
        call_kwargs: dict[str, Any] = {
            "fields": fields,
            "kind": "status_path",
            "conditions": [],
            "required_field_id": None,
            "status_field_id": status.id,
            "moves": _ac23_moves(approver.id, requested_by.id),
            "actor": _actor(),
            "db": SimpleNamespace(info={}),
            **kwargs,
        }
        with pytest.raises(HTTPException) as err:
            service.validate_guard_definition(**call_kwargs)
        assert err.value.status_code == 422
        assert err.value.detail["code"] == "guard_invalid"
        assert err.value.detail["reason"] == expected_reason

    _expect_reason("status_field_invalid", status_field_id=None)
    _expect_reason("status_field_invalid", status_field_id=uuid7())
    _expect_reason("status_field_invalid", status_field_id=text_field.id)
    _expect_reason("status_field_invalid", status_field_id=lookup_select.id)

    _expect_reason("move_invalid", moves=[])
    _expect_reason(
        "move_invalid",
        moves=[{"from": None, "to": str(uuid7()), "who": {}}],
    )
    _expect_reason(
        "move_invalid",
        moves=[{"from": OPT_DRAFT, "to": OPT_DRAFT, "who": {}}],
    )
    _expect_reason(
        "move_invalid",
        moves=[
            {"from": None, "to": OPT_DRAFT, "who": {}},
            {"from": None, "to": OPT_DRAFT, "who": {}},
        ],
    )
    _expect_reason(
        "user_field_invalid",
        moves=[
            {
                "from": OPT_DRAFT,
                "to": OPT_SUBMITTED,
                "who": {"user_field_ids": [text_field.id]},
            }
        ],
    )
    _expect_reason(
        "user_field_invalid",
        moves=[
            {
                "from": OPT_DRAFT,
                "to": OPT_SUBMITTED,
                "who": {"except_user_field_ids": [deleted_user.id]},
            }
        ],
    )
    _expect_reason(
        "user_field_invalid",
        moves=[
            {
                "from": OPT_DRAFT,
                "to": OPT_SUBMITTED,
                "who": {"user_field_ids": [approver.id] * 6},
            }
        ],
    )
    _expect_reason(
        "start_person_field",
        moves=[{"from": None, "to": OPT_DRAFT, "who": {"user_field_ids": [approver.id]}}],
    )
    _expect_reason(
        "start_person_field",
        moves=[
            {
                "from": None,
                "to": OPT_DRAFT,
                "who": {"except_user_field_ids": [requested_by.id]},
            }
        ],
    )

    monkeypatch.setattr(sp, "_manageable_group_ids", lambda _db, _org, _actor, _gids: [])
    _expect_reason(
        "group_not_manageable",
        moves=[{"from": None, "to": OPT_DRAFT, "who": {"group_ids": [GROUP_LEADS]}}],
    )

    monkeypatch.setattr(sp, "_manageable_group_ids", lambda _db, _org, _actor, gids: list(gids))
    _expect_reason(
        "group_not_manageable",
        moves=[{"from": None, "to": OPT_DRAFT, "who": {"group_ids": [uuid7() for _ in range(11)]}}],
    )
    # Fail closed if no db/actor when group_ids present
    _expect_reason(
        "group_not_manageable",
        moves=[{"from": None, "to": OPT_DRAFT, "who": {"group_ids": [GROUP_LEADS]}}],
        db=None,
    )

    # defaultValue check
    status_with_default = _select_field(status.id, default_value=OPT_DRAFT)
    _expect_reason(
        "default_not_allowed",
        fields=[status_with_default, approver, requested_by],
        status_field_id=status_with_default.id,
        moves=[{"from": OPT_DRAFT, "to": OPT_SUBMITTED, "who": {}}],
    )


def test_condition_referenced_field_ids_includes_status_path_fields() -> None:
    """Repair and publish-review dependencies collect status_field_id and move User fields."""

    status_id, approver_id, requested_by_id = uuid7(), uuid7(), uuid7()
    guard = _status_guard(status_id, _ac23_moves(approver_id, requested_by_id))

    refs = service.condition_referenced_field_ids(guard)
    assert set(refs) == {status_id, approver_id, requested_by_id}


def test_status_path_move_matching_who_rules_and_messages(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Table of SP-D3, SP-D4, SP-D5, SP-D7, SP-D9, and label/message rules."""

    sp = _status_paths_mod()
    status = _select_field()
    approver = _field(uuid7(), "Approver", FieldType.USER, position=1)
    requested_by = _field(uuid7(), "Requested by", FieldType.USER, position=2)
    fields_by_id = {status.id: status, approver.id: approver, requested_by.id: requested_by}

    sk, ak, rk = str(status.id), str(approver.id), str(requested_by.id)
    moves = [
        {
            "from": None,
            "to": OPT_DRAFT,
            "who": {"group_ids": [], "user_field_ids": [], "except_user_field_ids": []},
        },
        {
            "from": OPT_DRAFT,
            "to": OPT_SUBMITTED,
            "who": {"group_ids": [], "user_field_ids": [], "except_user_field_ids": []},
        },
        {
            "from": OPT_SUBMITTED,
            "to": OPT_APPROVED,
            "who": {"group_ids": [], "user_field_ids": [ak], "except_user_field_ids": [rk]},
        },
        {
            "from": OPT_SUBMITTED,
            "to": OPT_REJECTED,
            "who": {
                "group_ids": [str(GROUP_LEADS)],
                "user_field_ids": [],
                "except_user_field_ids": [],
            },
        },
    ]

    CaseRow = tuple[
        str,
        bool,
        dict[str, Any] | None,
        dict[str, Any],
        UUID | None,
        frozenset[UUID],
        dict[str, Any] | None,
        bool,
        list[str],
    ]
    cases: list[CaseRow] = [
        ("create_empty_no_move", True, None, {}, PERSON_B, frozenset(), None, True, []),
        (
            "create_draft_allowed",
            True,
            None,
            {sk: OPT_DRAFT},
            PERSON_B,
            frozenset(),
            None,
            True,
            [],
        ),
        (
            "create_submitted_refused",
            True,
            None,
            {sk: OPT_SUBMITTED},
            PERSON_B,
            frozenset(),
            None,
            False,
            ["Approval path: (empty) → Submitted is not allowed.", "From (empty): Draft."],
        ),
        (
            "edit_d_to_s_no_person_allowed",
            False,
            {sk: OPT_DRAFT, ak: str(PERSON_A), rk: str(PERSON_B)},
            {sk: OPT_SUBMITTED, ak: str(PERSON_A), rk: str(PERSON_B)},
            None,
            frozenset(),
            None,
            True,
            [],
        ),
        (
            "edit_s_to_a_by_approver_allowed",
            False,
            {sk: OPT_SUBMITTED, ak: str(PERSON_A), rk: str(PERSON_B)},
            {sk: OPT_APPROVED, ak: str(PERSON_A), rk: str(PERSON_B)},
            PERSON_A,
            frozenset(),
            None,
            True,
            [],
        ),
        (
            "edit_s_to_a_by_requester_who_is_also_approver_refused",
            False,
            {sk: OPT_SUBMITTED, ak: str(PERSON_B), rk: str(PERSON_B)},
            {sk: OPT_APPROVED, ak: str(PERSON_B), rk: str(PERSON_B)},
            PERSON_B,
            frozenset(),
            None,
            False,
            [
                (
                    "Approval path: Submitted → Approved only by the person in Approver, "
                    "never the person in Requested by."
                ),
                "From Submitted: Approved, (removed option).",
            ],
        ),
        (
            "edit_s_to_a_self_promote_in_same_save_refused_by_stored_approver",
            False,
            {sk: OPT_SUBMITTED, ak: str(PERSON_A), rk: str(PERSON_C)},
            {sk: OPT_APPROVED, ak: str(PERSON_B), rk: str(PERSON_C)},
            PERSON_B,
            frozenset(),
            None,
            False,
            ["only by the person in Approver, never the person in Requested by."],
        ),
        (
            "edit_s_to_a_no_person_refused",
            False,
            {sk: OPT_SUBMITTED, ak: str(PERSON_A), rk: str(PERSON_B)},
            {sk: OPT_APPROVED, ak: str(PERSON_A), rk: str(PERSON_B)},
            None,
            frozenset(),
            None,
            False,
            ["Approval path: Submitted → Approved needs a person; automations cannot make it."],
        ),
        (
            "edit_s_to_rejected_group_member_allowed",
            False,
            {sk: OPT_SUBMITTED},
            {sk: OPT_REJECTED},
            PERSON_A,
            frozenset({GROUP_LEADS}),
            None,
            True,
            [],
        ),
        (
            "edit_s_to_rejected_non_member_refused_without_group_name",
            False,
            {sk: OPT_SUBMITTED},
            {sk: OPT_REJECTED},
            PERSON_B,
            frozenset({GROUP_OTHER}),
            None,
            False,
            ["only by members of a permitted group."],
        ),
        (
            "edit_d_to_a_unlisted_refused",
            False,
            {sk: OPT_DRAFT},
            {sk: OPT_APPROVED},
            PERSON_A,
            frozenset(),
            None,
            False,
            ["Approval path: Draft → Approved is not allowed. From Draft: Submitted."],
        ),
        (
            "edit_a_to_d_no_moves_from_approved",
            False,
            {sk: OPT_APPROVED},
            {sk: OPT_DRAFT},
            PERSON_A,
            frozenset(),
            None,
            False,
            ["Approval path: Approved → Draft is not allowed. From Approved: no moves."],
        ),
        (
            "edit_clear_status_refused",
            False,
            {sk: OPT_SUBMITTED},
            {sk: None},
            PERSON_A,
            frozenset(),
            None,
            False,
            ["Approval path: Submitted → (empty) is not allowed."],
        ),
        (
            "edit_except_field_fixed_refused_without_status_move",
            False,
            {sk: OPT_SUBMITTED, rk: str(PERSON_B)},
            {sk: OPT_SUBMITTED, rk: str(PERSON_C)},
            PERSON_B,
            frozenset(),
            None,
            False,
            [
                "Requested by cannot change after it is set (status path Approval path).",
                "From Submitted:",
            ],
        ),
        (
            "edit_except_field_set_from_empty_allowed",
            False,
            {sk: OPT_SUBMITTED, rk: None},
            {sk: OPT_SUBMITTED, rk: str(PERSON_B)},
            PERSON_B,
            frozenset(),
            None,
            True,
            [],
        ),
        (
            "restore_or_link_no_created_no_previous_skipped",
            False,
            None,
            {sk: OPT_APPROVED},
            PERSON_B,
            frozenset(),
            None,
            True,
            [],
        ),
        (
            "repair_refuses_move",
            False,
            {sk: OPT_DRAFT},
            {sk: OPT_SUBMITTED},
            PERSON_A,
            frozenset(),
            {"reason": "field_closed", "field_id": ak},
            False,
            [
                "Status path Approval path needs repair; ask a department manager",
                "From Draft: Submitted.",
            ],
        ),
    ]

    for (
        label,
        created,
        previous_data,
        data,
        person,
        person_groups,
        repair,
        expected_ok,
        expected_parts,
    ) in cases:
        guard = _status_guard(
            status.id,
            moves,
            enabled=(repair is None),
            repair=repair,
        )
        record = Record(id=uuid7(), org_id=ORG_ID, module_id=MODULE_ID, is_deleted=False, data=data)
        errors = sp.evaluate_status_paths_for_change(
            [guard],
            record,
            created=created,
            previous_data=previous_data,
            fields_by_id=fields_by_id,
            person=person,
            get_groups=lambda _uid, groups=person_groups: groups,
        )
        if expected_ok:
            assert errors == [], f"case {label} unexpectedly refused: {errors}"
        else:
            assert len(errors) == 1, f"case {label} expected 1 error, got {errors}"
            msg = errors[0].message
            assert len(msg) <= 300, f"case {label} exceeded 300 chars: {len(msg)}"
            for part in expected_parts:
                assert part in msg, f"case {label}: expected {part!r} in {msg!r}"


def test_status_path_message_caps_at_300_chars_and_caches_group_lookup(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Messages stay <= 300 chars keeping allowed moves, and live_group_ids is cached per settle."""

    sp = _status_paths_mod()
    many_options = [
        {"id": str(uuid7()), "label": f"Stage {i:02d} With Long Name"} for i in range(15)
    ]
    status = _select_field(options=many_options)
    moves = [
        {"from": many_options[0]["id"], "to": opt["id"], "who": {"group_ids": [str(GROUP_LEADS)]}}
        for opt in many_options[1:]
    ]
    guard = _status_guard(status.id, moves, name="A" * 100)

    group_calls = 0

    def _fake_live_groups(_db: Any, _uid: UUID) -> frozenset[UUID]:
        nonlocal group_calls
        group_calls += 1
        return frozenset()

    monkeypatch.setattr(sp.policy_service, "live_group_ids", _fake_live_groups)
    monkeypatch.setattr(evaluate, "has_org_guards", lambda _db, _org: True)
    monkeypatch.setattr(rollups, "has_feature", lambda _db, _f: True)

    class _StatusDB:
        def __init__(self) -> None:
            self.info: dict[str, Any] = {}

        def scalars(self, statement: Any, *_a: Any, **_kw: Any) -> Any:
            desc = getattr(statement, "column_descriptions", ())
            entity = desc[0].get("entity") if desc else None
            if entity is ModuleGuard:
                return SimpleNamespace(all=lambda: [guard])
            return SimpleNamespace(all=lambda: [])

    db = _StatusDB()
    set_audit_actor(db, PERSON_B)  # type: ignore[arg-type]
    rec1 = Record(
        id=uuid7(), org_id=ORG_ID, module_id=MODULE_ID, is_deleted=False,
        data={str(status.id): many_options[1]["id"]},
    )
    rec2 = Record(
        id=uuid7(), org_id=ORG_ID, module_id=MODULE_ID, is_deleted=False,
        data={str(status.id): many_options[2]["id"]},
    )
    prev_zero = {str(status.id): many_options[0]["id"]}
    changes = [
        SimpleNamespace(record=rec1, created=False, previous_data=prev_zero),
        SimpleNamespace(record=rec2, created=False, previous_data=prev_zero),
    ]
    errors = sp.evaluate_status_paths(db, ORG_ID, changes, [status])
    assert len(errors) == 2
    assert group_calls == 1
    assert all(len(e.message) <= 300 for e in errors)
    assert all("From Stage 00 With Long Name:" in e.message for e in errors)


def test_settle_and_import_preview_run_when_only_guard_is_status_path(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Status-path-only modules are not skipped by condition-guard early returns (spec 4.3, 4.5)."""

    sp = _status_paths_mod()
    status = _select_field()
    guard = _status_guard(
        status.id,
        [
            {
                "from": None,
                "to": OPT_DRAFT,
                "who": {"group_ids": [], "user_field_ids": [], "except_user_field_ids": []},
            }
        ],
    )

    class _OnlyStatusDB:
        def __init__(self) -> None:
            self.info: dict[str, Any] = {}

        def scalar(self, *_a: Any, **_kw: Any) -> Any:
            return True

        def scalars(self, statement: Any, *_a: Any, **_kw: Any) -> Any:
            desc = getattr(statement, "column_descriptions", ())
            entity = desc[0].get("entity") if desc else None
            if entity is ModuleGuard:
                return SimpleNamespace(all=lambda: [guard])
            return SimpleNamespace(all=lambda: [])

    monkeypatch.setattr(rollups, "has_feature", lambda _db, _f: True)
    monkeypatch.setattr(sp.policy_service, "live_group_ids", lambda _db, _uid: frozenset())

    db = _OnlyStatusDB()
    set_audit_actor(db, PERSON_A)  # type: ignore[arg-type]

    # Settle step raises GuardRefused even with no condition guards
    rec = Record(
        id=uuid7(), org_id=ORG_ID, module_id=MODULE_ID, is_deleted=False,
        data={str(status.id): OPT_SUBMITTED},
    )
    with pytest.raises(evaluate.GuardRefused) as refused:
        evaluate.evaluate_settle_step(
            db,  # type: ignore[arg-type]
            ORG_ID,
            [SimpleNamespace(record=rec, created=True, previous_data=None)],
            {},
            (),
            [status],
        )
    assert len(refused.value.errors) == 1
    assert "From (empty): Draft." in refused.value.errors[0].message

    # Import preview adds guard_refused issue even with no condition guards
    rows = [
        PreparedImportRow(2, {str(status.id): OPT_DRAFT}),
        PreparedImportRow(3, {str(status.id): OPT_SUBMITTED}),
    ]
    evaluate_import_preview_guards(db, MODULE_ID, [status], rows)  # type: ignore[arg-type]
    assert rows[0].issues == []
    assert len(rows[1].issues) == 1
    assert rows[1].issues[0].code == "guard_refused"
    assert "From (empty): Draft." in rows[1].issues[0].message


def test_status_path_labels_combinations_and_combined_guard_refused(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Covers renamed labels, except-only / group+user combinations, and combined GuardRefused."""

    sp = _status_paths_mod()
    status = _select_field(
        options=[
            {"id": OPT_DRAFT, "label": "Draft"},
            {"id": OPT_SUBMITTED, "label": "Submitted"},
            {"id": OPT_APPROVED, "label": "Signed Off"},  # renamed label
        ]
    )
    approver = _field(uuid7(), "Approver", FieldType.USER, position=1)
    requested_by = _field(uuid7(), "Requested by", FieldType.USER, position=2)
    amount = _field(uuid7(), "Amount", FieldType.DECIMAL, position=3)
    fields_by_id = {
        status.id: status,
        approver.id: approver,
        requested_by.id: requested_by,
        amount.id: amount,
    }
    sk, ak, rk = str(status.id), str(approver.id), str(requested_by.id)
    moves = [
        {
            "from": OPT_DRAFT,
            "to": OPT_SUBMITTED,
            "who": {"group_ids": [], "user_field_ids": [], "except_user_field_ids": [rk]},
        },
        {
            "from": OPT_SUBMITTED,
            "to": OPT_APPROVED,
            "who": {
                "group_ids": [str(GROUP_LEADS)],
                "user_field_ids": [ak],
                "except_user_field_ids": [rk],
            },
        },
    ]
    guard = _status_guard(status.id, moves)
    rec = Record(
        id=uuid7(),
        org_id=ORG_ID,
        module_id=MODULE_ID,
        is_deleted=False,
        data={sk: OPT_APPROVED, ak: str(PERSON_A), rk: str(PERSON_B), str(amount.id): "-5"},
    )

    # Renamed label appears immediately in refusal message
    unlisted = sp.evaluate_status_paths_for_change(
        [guard],
        rec,
        created=False,
        previous_data={sk: OPT_DRAFT, rk: str(PERSON_B)},
        fields_by_id=fields_by_id,
        person=PERSON_A,
        get_groups=lambda _u: frozenset(),
    )
    assert len(unlisted) == 1
    assert "Draft → Signed Off is not allowed." in unlisted[0].message

    # Except-only with no person refuses; non-except person allowed; except person refused
    rec_d_to_s = Record(
        id=uuid7(),
        org_id=ORG_ID,
        module_id=MODULE_ID,
        is_deleted=False,
        data={sk: OPT_SUBMITTED, rk: str(PERSON_B)},
    )
    no_person_errs = sp.evaluate_status_paths_for_change(
        [guard],
        rec_d_to_s,
        created=False,
        previous_data={sk: OPT_DRAFT, rk: str(PERSON_B)},
        fields_by_id=fields_by_id,
        person=None,
        get_groups=lambda _u: frozenset(),
    )
    assert len(no_person_errs) == 1
    assert "needs a person; automations cannot make it." in no_person_errs[0].message

    except_errs = sp.evaluate_status_paths_for_change(
        [guard],
        rec_d_to_s,
        created=False,
        previous_data={sk: OPT_DRAFT, rk: str(PERSON_B)},
        fields_by_id=fields_by_id,
        person=PERSON_B,
        get_groups=lambda _u: frozenset(),
    )
    assert len(except_errs) == 1
    assert "never by the person in Requested by." in except_errs[0].message

    assert (
        sp.evaluate_status_paths_for_change(
            [guard],
            rec_d_to_s,
            created=False,
            previous_data={sk: OPT_DRAFT, rk: str(PERSON_B)},
            fields_by_id=fields_by_id,
            person=PERSON_A,
            get_groups=lambda _u: frozenset(),
        )
        == []
    )

    # Group + User + Except combination message
    combo_errs = sp.evaluate_status_paths_for_change(
        [guard],
        rec,
        created=False,
        previous_data={sk: OPT_SUBMITTED, ak: str(PERSON_A), rk: str(PERSON_B)},
        fields_by_id=fields_by_id,
        person=PERSON_C,
        get_groups=lambda _u: frozenset(),
    )
    assert len(combo_errs) == 1
    assert (
        "only by members of a permitted group or the person in Approver, "
        "never the person in Requested by. From Submitted: Signed Off."
    ) in combo_errs[0].message

    # Combined GuardRefused from status_path + condition refuse + warn guard
    cond_refuse = ModuleGuard(
        id=uuid7(),
        org_id=ORG_ID,
        module_id=MODULE_ID,
        added_by_department_id=DEPT_ID,
        name="Positive amount",
        kind="condition",
        severity="refuse",
        match="all",
        conditions=[{"left": f"{{f:{amount.id}}}", "operator": "<", "right": {"literal": "0"}}],
        required_field_id=None,
        message="Amount negative",
        enabled=True,
        repair=None,
        position=1,
        is_deleted=False,
        deleted_at=None,
        created_at=NOW,
        updated_at=NOW,
    )
    cond_warn = ModuleGuard(
        id=uuid7(),
        org_id=ORG_ID,
        module_id=MODULE_ID,
        added_by_department_id=DEPT_ID,
        name="Signed Off note",
        kind="condition",
        severity="warn",
        match="all",
        conditions=[
            {"left": f"{{f:{status.id}}}", "operator": "=", "right": {"literal": OPT_APPROVED}}
        ],
        required_field_id=None,
        message="Check signed off",
        enabled=True,
        repair=None,
        position=2,
        is_deleted=False,
        deleted_at=None,
        created_at=NOW,
        updated_at=NOW,
    )

    class _MixedDB:
        def __init__(self) -> None:
            self.info: dict[str, Any] = {}

        def scalar(self, *_a: Any, **_kw: Any) -> Any:
            return True

        def scalars(self, statement: Any, *_a: Any, **_kw: Any) -> Any:
            compiled = str(statement.compile(compile_kwargs={"literal_binds": True}))
            if "!= 'status_path'" in compiled:
                return SimpleNamespace(all=lambda: [cond_refuse, cond_warn])
            return SimpleNamespace(all=lambda: [guard])

    monkeypatch.setattr(rollups, "has_feature", lambda _db, _f: True)
    monkeypatch.setattr(sp.policy_service, "live_group_ids", lambda _db, _uid: frozenset())

    db = _MixedDB()
    set_audit_actor(db, PERSON_C)  # type: ignore[arg-type]
    with pytest.raises(evaluate.GuardRefused) as refused:
        evaluate.evaluate_settle_step(
            db,  # type: ignore[arg-type]
            ORG_ID,
            [
                SimpleNamespace(
                    record=rec,
                    created=False,
                    previous_data={sk: OPT_SUBMITTED, ak: str(PERSON_A), rk: str(PERSON_B)},
                )
            ],
            {},
            (),
            [status, approver, requested_by, amount],
        )
    assert [e.guard_id for e in refused.value.errors] == [guard.id, cond_refuse.id]
    assert [w.message for w in refused.value.warnings] == ["Check signed off"]


def test_router_rejects_kind_change_and_sets_message_to_name(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Router forbids kind change to/from status_path and enforces 409 duplicate."""

    from fastapi import FastAPI
    from fastapi.testclient import TestClient

    from app.common.dependencies.auth import CurrentIdentity, get_current_identity, get_current_user
    from app.core.database import get_db
    from app.systems.openview.automations import guards_router as router_mod
    from app.systems.openview.automations import service as calc_service
    from app.systems.sandbox.departments.models import Department
    from app.systems.sandbox.modules.models import Module

    sp = _status_paths_mod()
    status = _select_field()
    guard = _status_guard(
        status.id,
        [
            {
                "from": None,
                "to": OPT_DRAFT,
                "who": {"group_ids": [], "user_field_ids": [], "except_user_field_ids": []},
            }
        ],
        name="Approval path",
    )
    dept = Department(id=DEPT_ID, org_id=ORG_ID, department_name="Payroll", is_deleted=False)
    dept.deleted_at = None
    mod = Module(
        id=MODULE_ID, org_id=ORG_ID, department_id=DEPT_ID, module_name="Requests", is_deleted=False
    )
    mod.deleted_at = None
    actor = _actor()

    class _RouterDB:
        def __init__(self) -> None:
            self.info: dict[str, Any] = {}
            self.scalars_result: list[ModuleGuard] = []
            self.added: list[ModuleGuard] = []

        def get(self, model: Any, _id: Any, **_kw: Any) -> Any:
            if model is Module:
                return mod
            if model is ModuleGuard:
                return guard
            return None

        def scalar(self, *_a: Any, **_kw: Any) -> Any:
            return dept

        def scalars(self, *_a: Any, **_kw: Any) -> Any:
            return SimpleNamespace(all=lambda: list(self.scalars_result))

        def add(self, obj: Any) -> None:
            if isinstance(obj, ModuleGuard):
                obj.id = obj.id or uuid7()
                obj.created_at = NOW
                obj.updated_at = NOW
                obj.is_deleted = False
                obj.deleted_at = None
            self.added.append(obj)

        def commit(self) -> None:
            return None

        def rollback(self) -> None:
            return None

        def refresh(self, _obj: Any) -> None:
            return None

    db = _RouterDB()
    app = FastAPI()
    app.include_router(router_mod.router, prefix="/api")
    app.dependency_overrides[get_db] = lambda: db
    app.dependency_overrides[get_current_user] = lambda: actor
    app.dependency_overrides[get_current_identity] = lambda: CurrentIdentity(
        actor, uuid7(), False, False
    )
    monkeypatch.setattr(router_mod, "_managed_module", lambda _db, _id, _mid: (mod, actor))
    monkeypatch.setattr(router_mod, "_lock_department_module", lambda *_a, **_kw: None)
    monkeypatch.setattr(router_mod, "lock_row", lambda *_a, **_kw: guard)
    monkeypatch.setattr(calc_service, "active_fields", lambda _db, _mid: [status])
    monkeypatch.setattr(rollups, "has_feature", lambda _db, _f: True)
    monkeypatch.setattr(sp, "_manageable_group_ids", lambda _db, _org, _act, gids: list(gids))

    client = TestClient(app)

    # Create sets message to name
    res = client.post(
        f"/api/modules/{MODULE_ID}/guards",
        json={
            "name": "Status flow",
            "kind": "status_path",
            "status_field_id": str(status.id),
            "moves": [{"from": None, "to": OPT_DRAFT, "who": {}}],
        },
    )
    assert res.status_code == 201
    assert db.added[0].message == "Status flow"
    assert res.json()["message"] == "Status flow"

    # Second status path on same field -> 409 status_path_exists
    db.scalars_result = [guard]
    dup = client.post(
        f"/api/modules/{MODULE_ID}/guards",
        json={
            "name": "Second flow",
            "kind": "status_path",
            "status_field_id": str(status.id),
            "moves": [{"from": None, "to": OPT_DRAFT, "who": {}}],
        },
    )
    assert dup.status_code == 409
    assert dup.json()["detail"]["code"] == "status_path_exists"

    # Kind change from status_path -> 422 kind_change_not_allowed
    kind_err = client.patch(
        f"/api/guards/{guard.id}",
        json={"kind": "condition"},
        headers={"If-Match": f'"{guard.updated_at.isoformat()}"'},
    )
    assert kind_err.status_code == 422
    assert kind_err.json()["detail"]["reason"] == "kind_change_not_allowed"

