"""Unit tests for automation rule routes, permissions, preconditions, and error mapping (no DB)."""

from __future__ import annotations

from datetime import UTC, datetime
from types import SimpleNamespace
from typing import Any, cast
from uuid import UUID

import pytest
from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient
from sqlalchemy.exc import IntegrityError, SQLAlchemyError
from sqlalchemy.orm import Session
from uuid6 import uuid7

from app.common.dependencies.auth import CurrentIdentity, get_current_identity, get_current_user
from app.core.database import get_db
from app.systems.access.users.models import User
from app.systems.manage.licensing.editions import Feature
from app.systems.manage.licensing.limits import edition_required
from app.systems.openview.automations import _routing
from app.systems.openview.automations import rules_router as router_mod
from app.systems.sandbox.automations import service as rule_service
from app.systems.sandbox.automations import targets as targets_module
from app.systems.sandbox.automations import validate as rule_validate
from app.systems.sandbox.automations.models import Automation, AutomationPost, AutomationRun
from app.systems.sandbox.departments.models import Department
from app.systems.sandbox.modules.models import Module
from app.systems.sandbox.relationships.errors import RelationshipConflict

ORG_ID = UUID("018f0000-0000-7000-8000-0000000f2001")
DEPT_ID = UUID("018f0000-0000-7000-8000-0000000f2002")
MODULE_ID = UUID("018f0000-0000-7000-8000-0000000f2003")
ACTOR_ID = UUID("018f0000-0000-7000-8000-0000000f2004")
OTHER_ACTOR_ID = UUID("018f0000-0000-7000-8000-0000000f2005")
NOW = datetime(2026, 12, 6, 14, 0, tzinfo=UTC)


def _module(module_id: UUID = MODULE_ID, name: str = "Paylist") -> Module:
    module = Module(
        id=module_id,
        org_id=ORG_ID,
        department_id=DEPT_ID,
        module_name=name,
        is_deleted=False,
    )
    module.deleted_at = None
    return module


def _department() -> Department:
    department = Department(
        id=DEPT_ID,
        org_id=ORG_ID,
        department_name="Payroll",
        is_deleted=False,
    )
    department.deleted_at = None
    return department


def _actor(user_id: UUID = ACTOR_ID) -> User:
    return User(
        id=user_id,
        username="mgr",
        email="mgr@example.com",
        status="active",
        is_deleted=False,
    )


def _automation(
    rule_id: UUID | None = None,
    *,
    name: str = "Rule",
    enabled: bool = False,
    enabled_by: UUID | None = None,
    repair: dict[str, Any] | None = None,
    actions: list[dict[str, Any]] | None = None,
    position: int = 0,
) -> Automation:
    return Automation(
        id=rule_id or uuid7(),
        org_id=ORG_ID,
        module_id=MODULE_ID,
        added_by_department_id=DEPT_ID,
        name=name,
        enabled=enabled,
        enabled_by=enabled_by,
        when_kind="record-created",
        when_field_id=None,
        when_condition=None,
        match="all",
        conditions=[],
        actions=actions
        if actions is not None
        else [{"kind": "set_field", "field_id": str(uuid7()), "value": {"literal": 1}}],
        repair=repair,
        position=position,
        is_deleted=False,
        deleted_at=None,
        created_at=NOW,
        updated_at=NOW,
    )


class _FakeDB:
    def __init__(self, *, module: Module | None, rule: Automation | None = None) -> None:
        self.info: dict[str, Any] = {}
        self.module = module
        self.rule = rule
        self.department: Department | None = _department()
        self.scalars_result: list[Any] = []
        self.added: list[Any] = []
        self.commits = 0
        self.rollbacks = 0
        self.refreshes = 0
        self.commit_error: Exception | None = None

    def get(self, model: Any, ident: Any, **_kw: Any) -> Any:
        if model is Module:
            return self.module
        if model is Automation:
            return self.rule
        if model is Department:
            return self.department
        return None

    def scalar(self, *_a: Any, **_kw: Any) -> Any:
        return self.department

    def scalars(self, stmt: Any = None, *_a: Any, **_kw: Any) -> Any:
        if stmt is not None and "FROM automation_approvals" in str(stmt):
            return SimpleNamespace(all=lambda: [])
        return SimpleNamespace(all=lambda: list(self.scalars_result))

    def add(self, obj: Any) -> None:
        if isinstance(obj, Automation):
            if obj.id is None:
                obj.id = uuid7()
            if obj.created_at is None:
                obj.created_at = NOW
            if obj.updated_at is None:
                obj.updated_at = NOW
            obj.is_deleted = False
        self.added.append(obj)

    def commit(self) -> None:
        if self.commit_error is not None:
            raise self.commit_error
        self.commits += 1

    def rollback(self) -> None:
        self.rollbacks += 1

    def flush(self) -> None:
        return None

    def refresh(self, _obj: Any) -> None:
        self.refreshes += 1


def _client(
    db: _FakeDB, monkeypatch: pytest.MonkeyPatch, *, actor_id: UUID = ACTOR_ID
) -> TestClient:
    import app.systems.manage.licensing.limits as limits

    monkeypatch.setattr(limits, "require_feature", lambda _db, _feature: None)
    app = FastAPI()
    app.include_router(router_mod.router, prefix="/api")
    actor = _actor(actor_id)
    app.dependency_overrides[get_db] = lambda: db
    app.dependency_overrides[get_current_user] = lambda: actor
    app.dependency_overrides[get_current_identity] = lambda: CurrentIdentity(
        actor, uuid7(), False, False
    )
    return TestClient(app)


def _allow(monkeypatch: pytest.MonkeyPatch, *, actor_id: UUID = ACTOR_ID) -> None:
    actor = _actor(actor_id)
    monkeypatch.setattr(_routing, "require_module_access", lambda *_a, **_kw: None)
    monkeypatch.setattr(_routing, "require_fresh_module_access", lambda *_a, **_kw: actor)
    monkeypatch.setattr(router_mod, "require_department_manage", lambda *_a, **_kw: None)
    monkeypatch.setattr(_routing, "require_department_manage", lambda *_a, **_kw: None)
    monkeypatch.setattr(_routing, "wait_briefly_for_locks", lambda _db: None)
    monkeypatch.setattr(_routing, "lock_modules", lambda _db, _ids: {})


def _payload(name: str = "Rule") -> dict[str, Any]:
    return {
        "name": name,
        "when_kind": "record-created",
        "match": "all",
        "conditions": [],
        "actions": [{"kind": "set_field", "field_id": str(uuid7()), "value": {"literal": 1}}],
    }


def test_desk_edition_blocks_all_rule_routes(monkeypatch: pytest.MonkeyPatch) -> None:
    """AC-E8: Desk edition refuses automation routes with 403 edition_required."""

    import app.systems.manage.licensing.limits as limits

    def _deny(_db: Any, feature: Feature) -> None:
        if feature is Feature.AUTOMATIONS:
            raise edition_required(feature)

    monkeypatch.setattr(limits, "require_feature", _deny)
    app = FastAPI()
    app.include_router(router_mod.router, prefix="/api")
    db = _FakeDB(module=_module())
    actor = _actor()
    app.dependency_overrides[get_db] = lambda: db
    app.dependency_overrides[get_current_user] = lambda: actor
    app.dependency_overrides[get_current_identity] = lambda: CurrentIdentity(
        actor, uuid7(), False, False
    )
    client = TestClient(app)

    for method, path in (
        ("GET", f"/api/modules/{MODULE_ID}/automations"),
        ("POST", f"/api/modules/{MODULE_ID}/automations"),
        ("GET", f"/api/automations/{uuid7()}"),
        ("PATCH", f"/api/automations/{uuid7()}"),
        ("DELETE", f"/api/automations/{uuid7()}"),
        ("GET", f"/api/automations/{uuid7()}/runs"),
        ("GET", f"/api/modules/{MODULE_ID}/automation-targets"),
        ("GET", f"/api/departments/{DEPT_ID}/automations"),
    ):
        res = client.request(method, path)
        assert res.status_code == 403
        assert res.json()["detail"]["code"] == "edition_required"


def test_route_errors_map_relationship_integrity_and_database_failures(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    db = _FakeDB(module=_module())
    client = _client(db, monkeypatch)

    monkeypatch.setattr(
        router_mod,
        "_managed_module",
        lambda *_a, **_kw: (_ for _ in ()).throw(RelationshipConflict("Link unavailable")),
    )
    response = client.get(f"/api/modules/{MODULE_ID}/automations")
    assert response.status_code == 409
    assert response.json()["detail"] == "Link unavailable"
    assert response.headers["cache-control"] == "private, no-store"

    _allow(monkeypatch)
    monkeypatch.setattr(
        router_mod, "_managed_module", lambda _db, _identity, _mid: (_module(), _actor())
    )
    monkeypatch.setattr(router_mod, "_lock_department_module", lambda *_a, **_kw: None)
    monkeypatch.setattr(
        rule_validate,
        "validate_automation_definition",
        lambda **_kw: {
            "when_kind": "record-created",
            "when_field_id": None,
            "when_condition": None,
            "conditions": [],
            "actions": _payload()["actions"],
        },
    )

    db.commit_error = IntegrityError("INSERT", {}, Exception("duplicate"))
    response = client.post(f"/api/modules/{MODULE_ID}/automations", json=_payload())
    assert response.status_code == 409
    assert response.json()["detail"] == "Unable to save the automation"
    assert db.rollbacks == 2

    db.commit_error = SQLAlchemyError("database down")
    response = client.post(f"/api/modules/{MODULE_ID}/automations", json=_payload())
    assert response.status_code == 503
    assert response.json()["detail"] == "Automations are temporarily unavailable"
    assert db.rollbacks == 3


def test_create_starts_off_sets_location_and_enforces_name_and_limit(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    db = _FakeDB(module=_module())
    client = _client(db, monkeypatch)
    _allow(monkeypatch)
    monkeypatch.setattr(
        rule_validate,
        "validate_automation_definition",
        lambda **_kw: {
            "when_kind": "record-created",
            "when_field_id": None,
            "when_condition": None,
            "conditions": [],
            "actions": _payload()["actions"],
        },
    )

    res = client.post(f"/api/modules/{MODULE_ID}/automations", json=_payload("First"))
    assert res.status_code == 201
    body = res.json()
    assert body["enabled"] is False
    assert body["enabled_by"] is None
    assert body["module_name"] == "Paylist"
    assert body["last_run"] is None
    assert res.headers["location"] == f"/api/automations/{body['id']}"

    db.scalars_result = [_automation(name="First")]
    conflict_res = client.post(f"/api/modules/{MODULE_ID}/automations", json=_payload("First"))
    assert conflict_res.status_code == 409
    assert conflict_res.json()["detail"]["code"] == "name_conflict"

    db.scalars_result = [_automation(name=f"R{i}", position=i) for i in range(50)]
    limit_res = client.post(f"/api/modules/{MODULE_ID}/automations", json=_payload("51st"))
    assert limit_res.status_code == 409
    assert limit_res.json()["detail"]["code"] == "limit_reached"


def test_patch_preconditions_repair_and_post_author_checks(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    channel_id = uuid7()
    rule = _automation(
        name="Notify channel",
        enabled=False,
        repair={"reason": "field_closed", "field_id": str(uuid7())},
        actions=[{"kind": "post", "conversation_id": str(channel_id), "message": "Hi"}],
    )
    db = _FakeDB(module=_module(), rule=rule)
    client = _client(db, monkeypatch)
    _allow(monkeypatch)
    monkeypatch.setattr(router_mod, "_locked_automation", lambda _db, _rid: rule)

    missing_hdr = client.patch(f"/api/automations/{rule.id}", json={"name": "Renamed"})
    assert missing_hdr.status_code == 428

    stale_hdr = client.patch(
        f"/api/automations/{rule.id}",
        json={"name": "Renamed"},
        headers={"If-Match": '"2026-01-01T00:00:00+00:00"'},
    )
    assert stale_hdr.status_code == 412

    if_match = f'"{NOW.isoformat()}"'
    in_repair = client.patch(
        f"/api/automations/{rule.id}",
        json={"enabled": True},
        headers={"If-Match": if_match},
    )
    assert in_repair.status_code == 409
    assert in_repair.json()["detail"]["code"] == "automation_needs_repair"

    # Saving a valid definition clears repair and leaves rule off (D12 / spec 6).
    monkeypatch.setattr(
        rule_validate,
        "validate_automation_definition",
        lambda **_kw: {
            "when_kind": "record-created",
            "when_field_id": None,
            "when_condition": None,
            "conditions": [],
            "actions": rule.actions,
        },
    )
    repaired_res = client.patch(
        f"/api/automations/{rule.id}",
        json={"actions": rule.actions},
        headers={"If-Match": if_match},
    )
    assert repaired_res.status_code == 200
    assert repaired_res.json()["repair"] is None
    assert repaired_res.json()["enabled"] is False

    # Switching on with a post action checks authorize_send; denied => 409 poster_cannot_post.
    monkeypatch.setattr(
        rule_service,
        "authorize_send",
        lambda *_a, **_kw: (_ for _ in ()).throw(HTTPException(403, detail="denied")),
    )
    denied_post = client.patch(
        f"/api/automations/{rule.id}",
        json={"enabled": True},
        headers={"If-Match": if_match},
    )
    assert denied_post.status_code == 409
    assert denied_post.json()["detail"]["code"] == "poster_cannot_post"

    # Allowed => enabled=True and enabled_by=ACTOR_ID.
    monkeypatch.setattr(rule_service, "authorize_send", lambda *_a, **_kw: None)
    enabled_res = client.patch(
        f"/api/automations/{rule.id}",
        json={"enabled": True},
        headers={"If-Match": if_match},
    )
    assert enabled_res.status_code == 200
    assert enabled_res.json()["enabled"] is True
    assert enabled_res.json()["enabled_by"] == str(ACTOR_ID)

    # Another manager edits the post action of an enabled rule => enabled_by becomes OTHER_ACTOR_ID.
    other_client = _client(db, monkeypatch, actor_id=OTHER_ACTOR_ID)
    _allow(monkeypatch, actor_id=OTHER_ACTOR_ID)
    new_actions = [{"kind": "post", "conversation_id": str(channel_id), "message": "Updated"}]
    monkeypatch.setattr(
        rule_validate,
        "validate_automation_definition",
        lambda **_kw: {
            "when_kind": "record-created",
            "when_field_id": None,
            "when_condition": None,
            "conditions": [],
            "actions": new_actions,
        },
    )
    changed_post = other_client.patch(
        f"/api/automations/{rule.id}",
        json={"actions": new_actions},
        headers={"If-Match": if_match},
    )
    assert changed_post.status_code == 200
    assert changed_post.json()["enabled_by"] == str(OTHER_ACTOR_ID)


def test_close_compacts_positions_and_department_index_and_runs_respond(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    r0 = _automation(name="R0", position=0)
    r1 = _automation(name="R1", position=1)
    r2 = _automation(name="R2", position=2)
    db = _FakeDB(module=_module(), rule=r1)
    db.scalars_result = [r0, r1, r2]
    client = _client(db, monkeypatch)
    _allow(monkeypatch)
    monkeypatch.setattr(router_mod, "_locked_automation", lambda _db, _rid: r1)

    del_res = client.delete(f"/api/automations/{r1.id}")
    assert del_res.status_code == 204
    assert r1.is_deleted is True
    assert r2.position == 1

    # Department index refuses module-level manage (403) and lists when allowed (200).
    from sqlalchemy import true as sa_true

    monkeypatch.setattr(router_mod, "department_filter", lambda *_a, **_kw: sa_true())
    monkeypatch.setattr(
        router_mod,
        "execute_standard_list",
        lambda *_a, **_kw: SimpleNamespace(
            items=[r0],
            pagination={
                "limit": 25,
                "offset": 0,
                "count": 1,
                "total": 1,
                "total_is_capped": False,
                "has_more": False,
            },
        ),
    )
    monkeypatch.setattr(router_mod, "_last_runs_map", lambda *_a, **_kw: {})
    monkeypatch.setattr(router_mod, "_module_names_map", lambda *_a, **_kw: {MODULE_ID: "Paylist"})
    dept_ok = client.get(f"/api/departments/{DEPT_ID}/automations")
    assert dept_ok.status_code == 200
    assert dept_ok.json()["items"][0]["module_name"] == "Paylist"

    monkeypatch.setattr(
        router_mod,
        "require_department_manage",
        lambda *_a, **_kw: (_ for _ in ()).throw(HTTPException(403, detail="Forbidden")),
    )
    dept_denied = client.get(f"/api/departments/{DEPT_ID}/automations")
    assert dept_denied.status_code == 403


def test_read_list_runs_and_targets_routes(monkeypatch: pytest.MonkeyPatch) -> None:
    rule = _automation(name="Read me")
    db = _FakeDB(module=_module(), rule=rule)
    client = _client(db, monkeypatch)
    _allow(monkeypatch)

    read_res = client.get(f"/api/automations/{rule.id}")
    assert read_res.status_code == 200
    assert read_res.json()["name"] == "Read me"

    db.rule = None
    assert client.get(f"/api/automations/{rule.id}").status_code == 404
    db.rule = rule

    monkeypatch.setattr(
        router_mod,
        "execute_standard_list",
        lambda *_a, **_kw: SimpleNamespace(
            items=[rule],
            pagination={
                "limit": 25,
                "offset": 0,
                "count": 1,
                "total": 1,
                "total_is_capped": False,
                "has_more": False,
            },
        ),
    )
    list_res = client.get(f"/api/modules/{MODULE_ID}/automations")
    assert list_res.status_code == 200
    assert list_res.json()["items"][0]["module_name"] == "Paylist"

    run = AutomationRun(
        id=uuid7(),
        org_id=ORG_ID,
        event_id=uuid7(),
        automation_id=rule.id,
        record_id=uuid7(),
        state="succeeded",
        message=None,
        summary=[{"index": 0, "kind": "post", "outcome": "applied"}],
        created_at=NOW,
    )
    monkeypatch.setattr(
        router_mod,
        "execute_standard_list",
        lambda *_a, **_kw: SimpleNamespace(
            items=[run],
            pagination={
                "limit": 25,
                "offset": 0,
                "count": 1,
                "total": 1,
                "total_is_capped": False,
                "has_more": False,
            },
        ),
    )
    monkeypatch.setattr(
        rule_service,
        "build_run_responses",
        lambda _db, _mod, _actor, runs: [
            {
                "id": r.id,
                "created_at": r.created_at,
                "record_id": r.record_id,
                "record_title": "Paylist #1",
                "state": r.state,
                "message": r.message,
                "summary": r.summary,
                "posts": [{"state": "sent", "failure": None}],
            }
            for r in runs
        ],
    )
    runs_res = client.get(f"/api/automations/{rule.id}/runs?state=succeeded")
    assert runs_res.status_code == 200
    assert runs_res.json()["items"][0]["record_title"] == "Paylist #1"
    assert runs_res.json()["items"][0]["posts"] == [{"state": "sent", "failure": None}]

    monkeypatch.setattr(
        rule_service,
        "build_targets_response",
        lambda _db, _mod, _actor: {
            "modules": [],
            "channels": [],
            "board": None,
            "groups": [],
            "people": [],
        },
    )
    targets_res = client.get(f"/api/modules/{MODULE_ID}/automation-targets")
    assert targets_res.status_code == 200
    assert targets_res.json()["board"] is None

    db.department = None
    assert client.get(f"/api/departments/{DEPT_ID}/automations").status_code == 404

    db.department = _department()
    db.module = None
    assert client.get(f"/api/modules/{MODULE_ID}/automations").status_code == 404


def test_service_helpers_and_update_transitions(monkeypatch: pytest.MonkeyPatch) -> None:
    empty_db = cast(Session, _FakeDB(module=None))
    assert rule_service.last_runs_map(empty_db, []) == {}
    assert rule_service.module_names_map(empty_db, []) == {}
    assert rule_service.build_automation_responses(empty_db, []) == []
    assert rule_service.build_run_responses(empty_db, _module(), _actor(), []) == []

    rule = _automation(name="Existing", enabled=True, enabled_by=ACTOR_ID)
    other = _automation(name="Other", position=1)
    db = cast(Session, _FakeDB(module=_module(), rule=rule))

    with pytest.raises(HTTPException) as bad_rev:
        rule_service.require_current_automation_revision(rule, '"not-a-date"')
    assert bad_rev.value.status_code == 412

    with pytest.raises(HTTPException) as conflict_err:
        rule_service.apply_automation_update(
            db,
            module=_module(),
            actor=_actor(),
            rule=rule,
            payload=rule_service.AutomationUpdateRequest(name="Other"),
            rules=[rule, other],
            validate_fn=lambda **_kw: {},
        )
    assert conflict_err.value.status_code == 409

    # Transition threshold-crossed -> record-created clears when_field_id & when_condition.
    rule.when_kind = "threshold-crossed"
    rule.when_field_id = uuid7()
    rule.when_condition = {
        "left": f"{{f:{rule.when_field_id}}}",
        "operator": "<",
        "right": {"literal": 0},
    }
    captured: list[Any] = []

    def _capture_validate(**kw: Any) -> dict[str, Any]:
        captured.append(kw["payload"])
        return {
            "when_kind": kw["payload"].when_kind,
            "when_field_id": kw["payload"].when_field_id,
            "when_condition": None,
            "conditions": [],
            "actions": rule.actions,
        }

    rule_service.apply_automation_update(
        db,
        module=_module(),
        actor=_actor(),
        rule=rule,
        payload=rule_service.AutomationUpdateRequest(
            when_kind="record-created", enabled=False, position=2
        ),
        rules=[rule],
        validate_fn=_capture_validate,
    )
    assert captured[0].when_field_id is None
    assert captured[0].when_condition is None
    assert rule.enabled is False
    assert rule.position == 2

    # build_run_responses populates posts and record_title when readable.
    run = AutomationRun(
        id=uuid7(),
        org_id=ORG_ID,
        event_id=uuid7(),
        automation_id=rule.id,
        record_id=uuid7(),
        state="succeeded",
        message=None,
        summary=[],
        created_at=NOW,
    )
    post = AutomationPost(
        id=uuid7(),
        org_id=ORG_ID,
        run_id=run.id,
        action_index=0,
        conversation_id=uuid7(),
        author_id=ACTOR_ID,
        client_key=uuid7(),
        body="Automation: Rule — Hi",
        state="sent",
        attempts=1,
        next_attempt_at=NOW,
        created_at=NOW,
        updated_at=NOW,
    )
    rec = SimpleNamespace(id=run.record_id, module_id=MODULE_ID, data={}, is_deleted=False)
    monkeypatch.setattr(rule_service, "can_read_module", lambda *_a, **_kw: True)
    monkeypatch.setattr(rule_service, "record_title", lambda *_a, **_kw: "Rec Title")

    class _RunDB:
        def scalars(self, stmt: Any) -> Any:
            sql = str(stmt)
            if "automation_posts" in sql:
                return SimpleNamespace(all=lambda: [post])
            return SimpleNamespace(all=lambda: [rec])

    built = rule_service.build_run_responses(cast(Session, _RunDB()), _module(), _actor(), [run])
    assert len(built) == 1
    assert built[0].record_title == "Rec Title"
    assert [p.state for p in built[0].posts] == ["sent"]


def test_build_targets_response_and_enrichment_unit(monkeypatch: pytest.MonkeyPatch) -> None:
    from app.systems.sandbox.fields.models import Field, FieldType

    mod = _module()
    other_mod = Module(
        id=uuid7(),
        org_id=ORG_ID,
        department_id=DEPT_ID,
        module_name="Disbursements",
    )
    status_field = Field(
        id=uuid7(),
        org_id=ORG_ID,
        module_id=mod.id,
        name="Status",
        type=FieldType.SELECT,
        required=True,
        position=0,
        config={
            "options": [
                {"id": "pending", "label": "Pending"},
                {"id": "paid", "label": "Paid"},
            ]
        },
    )
    link_to_this = Field(
        id=uuid7(),
        org_id=ORG_ID,
        module_id=other_mod.id,
        name="Paylist",
        type=FieldType.RELATIONSHIP,
        required=False,
        position=0,
        config={},
        relationship_target_module_id=mod.id,
        relationship_multiple_targets=False,
        relationship_multiple_sources=True,
    )
    rule = _automation()
    channel = SimpleNamespace(id=uuid7(), name="#payroll")
    board = SimpleNamespace(id=uuid7())
    stage = SimpleNamespace(id=uuid7(), name="Open")
    group = SimpleNamespace(id=uuid7(), name="Payroll Team")
    person = _actor()

    class _TargetsDB:
        def scalars(self, stmt: Any) -> Any:
            sql = str(stmt)
            if "FROM modules" in sql:
                return SimpleNamespace(all=lambda: [mod, other_mod])
            if "FROM fields" in sql:
                return SimpleNamespace(all=lambda: [status_field, link_to_this])
            if "FROM comms_conversations" in sql:
                return SimpleNamespace(all=lambda: [channel])
            if "FROM board_stages" in sql:
                return SimpleNamespace(all=lambda: [stage])
            if "FROM groups" in sql:
                return SimpleNamespace(all=lambda: [group])
            if "FROM users" in sql:
                return SimpleNamespace(all=lambda: [person])
            if "FROM automation_runs" in sql:
                return SimpleNamespace(
                    all=lambda: [
                        AutomationRun(
                            id=uuid7(),
                            org_id=ORG_ID,
                            event_id=uuid7(),
                            automation_id=rule.id,
                            record_id=uuid7(),
                            state="succeeded",
                            message=None,
                            summary=[],
                            created_at=NOW,
                        )
                    ]
                )
            return SimpleNamespace(all=lambda: [])

        def scalar(self, stmt: Any) -> Any:
            if "FROM boards" in str(stmt):
                return board
            return None

        def execute(self, _stmt: Any) -> Any:
            return SimpleNamespace(all=lambda: [(mod.id, mod.module_name)])

    monkeypatch.setattr(targets_module, "effective_levels", lambda *_a, **_kw: set())
    monkeypatch.setattr(targets_module, "module_filter", lambda *_a, **_kw: True)
    monkeypatch.setattr(targets_module, "manageable_group_clause", lambda *_a, **_kw: True)
    monkeypatch.setattr(targets_module, "module_reader_ids", lambda *_a, **_kw: {person.id})

    db = cast(Session, _TargetsDB())
    targets = rule_service.build_targets_response(db, mod, person)
    assert [m.name for m in targets.modules] == ["Paylist", "Disbursements"]
    assert [opt["label"] for opt in targets.modules[0].fields[0].options or []] == [
        "Pending",
        "Paid",
    ]
    assert [lnk.name for lnk in targets.modules[1].links_to_this] == ["Paylist"]
    assert [c.name for c in targets.channels] == ["#payroll"]
    assert targets.board is not None and [s.name for s in targets.board.stages] == ["Open"]
    assert [g.name for g in targets.groups] == ["Payroll Team"]
    assert [p.id for p in targets.people] == [person.id]

    enriched = rule_service.build_automation_responses(db, [rule])
    assert len(enriched) == 1
    assert enriched[0].module_name == "Paylist"
    assert enriched[0].last_run is not None
    assert enriched[0].last_run.state == "succeeded"
