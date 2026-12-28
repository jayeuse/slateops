from types import SimpleNamespace

import pytest
from fastapi import FastAPI, HTTPException
from pydantic import ValidationError
from sqlalchemy import false, true
from uuid6 import uuid7

from app.systems.access.policy import checks
from app.systems.access.policy.models import AccessLevel
from app.systems.access.policy.scope import EffectiveAccess
from app.systems.access.users.models import Membership, User
from app.systems.manage.audit.snapshots import REDACTED, build_update_snapshot
from app.systems.openview.views import router as views_router
from app.systems.openview.views.models import SavedView
from app.systems.openview.views.schemas import ViewCreate, ViewPresentation, ViewUpdate
from app.systems.platform.events.models import event_for_entity
from tests.rbac.support import make_user


def test_presentation_uses_bounded_field_id_wire_projection() -> None:
    field_id = uuid7()
    presentation = ViewPresentation.model_validate(
        {
            "version": 1,
            "layout": "table",
            "column_field_ids": [str(field_id)],
            "pinned_field_ids": [str(field_id)],
            "density": "compact",
            "wrap": True,
            "card_size": "comfortable",
            "primary_field_id": str(field_id),
            "secondary_field_id": None,
            "group_by_field_id": None,
        }
    )

    assert presentation.model_dump(mode="json") == {
        "version": 1,
        "layout": "table",
        "column_field_ids": [str(field_id)],
        "pinned_field_ids": [str(field_id)],
        "density": "compact",
        "wrap": True,
        "card_size": "comfortable",
        "primary_field_id": str(field_id),
        "secondary_field_id": None,
        "group_by_field_id": None,
    }


# N7 and BR77: OpenView keeps Table and Grid. A removed layout or one of the seven calendar
# and timeline settings is refused by the request schema, before any route logic runs.
@pytest.mark.parametrize(
    ("method", "presentation", "loc", "error_type"),
    [
        pytest.param("POST", {"layout": "gallery"}, "layout", "literal_error", id="gallery-create"),
        pytest.param(
            "PATCH", {"layout": "gallery"}, "layout", "literal_error", id="gallery-update"
        ),
        pytest.param("POST", {"layout": "kanban"}, "layout", "literal_error", id="kanban"),
        pytest.param("POST", {"layout": "calendar"}, "layout", "literal_error", id="calendar"),
        pytest.param("PATCH", {"layout": "timeline"}, "layout", "literal_error", id="timeline"),
        *(
            pytest.param("POST", {name: value}, name, "extra_forbidden", id=name)
            for name, value in (
                ("date_field_id", None),
                ("timeline_start_field_id", None),
                ("timeline_end_field_id", None),
                ("timeline_deadline_field_id", None),
                ("timeline_progress_field_id", None),
                ("date_range", "month"),
                ("scale", None),
            )
        ),
    ],
)
def test_removed_layout_or_setting_is_refused_with_422(
    application: FastAPI,
    method: str,
    presentation: dict[str, object],
    loc: str,
    error_type: str,
) -> None:
    from tests.rbac.support import _client

    client = _client(application, _admin())
    body: dict[str, object] = {"presentation": {"version": 1, **presentation}}
    if method == "POST":
        body |= {"module_id": str(uuid7()), "name": "Removed layout", "definition": {}}
        path = "/api/views"
    else:
        body |= {"revision": 1}
        path = f"/api/views/{uuid7()}"

    response = client.request(method, path, json=body)

    assert response.status_code == 422
    [error] = response.json()["detail"]
    assert error["loc"] == ["body", "presentation", loc]
    assert error["type"] == error_type


def test_presentation_rejects_more_than_one_pinned_field() -> None:
    with pytest.raises(ValidationError):
        ViewPresentation(pinned_field_ids=[uuid7(), uuid7()])


@pytest.mark.parametrize(
    ("access", "expected"),
    [
        (EffectiveAccess(unrestricted=True), True),
        ("manage", True),
        ("write", False),
        ("read", False),
        (None, False),
    ],
)
def test_can_edit_requires_manage_on_the_view_module(
    access: EffectiveAccess | str | None, expected: bool
) -> None:
    from types import SimpleNamespace

    from app.systems.openview.views.router import _can_edit

    module_id = uuid7()
    if not isinstance(access, EffectiveAccess):
        access = EffectiveAccess(
            modules={} if access is None else {module_id: AccessLevel(access)},
        )
    view = SimpleNamespace(module_id=module_id)

    assert _can_edit(access, view) is expected  # type: ignore[arg-type]


def test_one_active_default_view_per_module_is_a_partial_unique_index() -> None:
    index = next(
        index
        for index in SavedView.__table__.indexes
        if index.name == "uq_saved_views_module_default"
    )

    assert index.unique is True
    assert [column.name for column in index.columns] == ["module_id"]
    assert str(index.dialect_options["postgresql"]["where"]) == (
        "is_default IS TRUE AND is_deleted IS FALSE"
    )
    assert {"owner_id", "visibility", "audience_kind", "audience_user_id"}.isdisjoint(
        SavedView.__table__.c.keys()
    )


def test_saved_view_changes_keep_definitions_and_layouts_out_of_audit_snapshots() -> None:
    snapshot = build_update_snapshot(
        {
            "definition": ({"filters": []}, {"filters": [{"value": "private"}]}),
            "presentation": ({"layout": "table"}, {"layout": "grid"}),
        },
        SavedView.__audit_redacted_fields__,
    )

    assert snapshot == {
        "before": {"definition": REDACTED, "presentation": REDACTED},
        "after": {"definition": REDACTED, "presentation": REDACTED},
    }


def test_saved_view_invalidation_omits_row_ids_and_carries_its_module() -> None:
    module_id = uuid7()
    event = event_for_entity("saved_views", uuid7(), module_id=module_id)

    assert event is not None
    assert event.to_payload() == {
        "entity": "saved_views",
        "module_id": str(module_id),
    }


def test_stale_saved_view_conflict_includes_current_revision() -> None:
    from types import SimpleNamespace

    from app.systems.openview.views.router import update_view
    from app.systems.openview.views.schemas import ViewUpdate

    user_id = uuid7()
    view = SimpleNamespace(
        id=uuid7(),
        module_id=uuid7(),
        revision=9,
        is_deleted=False,
    )
    # An administrator needs no database lookup for the module level.
    user, membership = make_user("view-admin")
    user.id = user_id
    membership.user_id = user_id

    class ViewResultSession:
        def flush(self) -> None:

            pass  # the access function flushes before reading memberships

        dirty = set()

        def scalars(self, _statement):
            return SimpleNamespace(all=lambda: [membership])

        def scalar(self, _statement: object) -> object:
            return view

    with pytest.raises(HTTPException) as error:
        update_view(
            view.id,
            ViewUpdate(revision=7, name="Stale"),
            user,
            ViewResultSession(),  # type: ignore[arg-type]
        )

    assert error.value.status_code == 409
    assert error.value.detail == {
        "code": "stale_revision",
        "message": "View changed; reload before saving",
        "current_revision": 9,
    }


def test_view_mutation_rejects_owner_audience_and_empty_patch():
    for extra in ({"owner_id": uuid7()}, {"visibility": "workspace"}, {"audience": {}}):
        with pytest.raises(ValidationError):
            ViewCreate.model_validate(
                {"module_id": uuid7(), "name": "Shared", "definition": {}, **extra}
            )
    assert ViewUpdate(revision=1, is_default=True).is_default is True
    with pytest.raises(ValidationError):
        ViewUpdate(revision=1)
    with pytest.raises(ValidationError):
        ViewUpdate.model_validate({"revision": 1, "visibility": "workspace"})


def _admin() -> tuple[User, Membership]:
    # An administrator needs no database lookup for the module level.
    return make_user("view-admin")


class _NoRowSession:
    def flush(self) -> None:

        pass  # the access function flushes before reading memberships

    def __init__(self, membership=None):
        self.dirty = set()
        self.membership = membership

    def scalars(self, _statement):
        return SimpleNamespace(all=lambda: [self.membership])

    def scalar(self, _statement: object) -> None:
        return None


def test_missing_or_hidden_view_reads_as_not_found() -> None:
    from app.systems.openview.views.router import read_view

    admin, membership = _admin()
    with pytest.raises(HTTPException) as error:
        read_view(uuid7(), admin, _NoRowSession(membership))

    assert error.value.status_code == 404
    assert error.value.detail == "View not found"


def test_view_change_on_an_unavailable_module_is_refused() -> None:
    from app.systems.openview.views.router import _active_module

    with pytest.raises(HTTPException) as error:
        _active_module(_NoRowSession(), uuid7())

    assert error.value.status_code == 409
    assert error.value.detail == {"code": "view_invalid", "message": "The module is unavailable"}


def test_constraint_failure_on_save_rolls_back_and_reports_view_invalid() -> None:
    from sqlalchemy.exc import IntegrityError

    from app.systems.openview.views.router import commit

    class RefusingSession:
        rolled_back = False

        def commit(self) -> None:
            raise IntegrityError("INSERT", {}, Exception("uq_saved_views_module_default"))

        def rollback(self) -> None:
            self.rolled_back = True

    session = RefusingSession()
    with pytest.raises(HTTPException) as error:
        commit(session)

    assert session.rolled_back is True
    assert error.value.status_code == 409
    assert error.value.detail == {"code": "view_invalid", "message": "Unable to save view"}


@pytest.mark.parametrize(
    ("column_deleted", "refused"),
    [
        pytest.param(False, False, id="every referenced field is active"),
        pytest.param(True, True, id="a query column names a deleted field"),
    ],
)
def test_saved_view_definition_refuses_a_deleted_field(column_deleted: bool, refused: bool) -> None:
    from app.systems.openview.views.router import _validate_definition
    from app.systems.sandbox.fields.models import Field, FieldType
    from app.systems.sandbox.modules.models import Module
    from app.systems.sandbox.records.query_schemas import FieldReference, QueryDefinition

    module = Module(id=uuid7())
    active = Field(id=uuid7(), module_id=module.id, type=FieldType.TEXT, is_deleted=False)
    column = Field(id=uuid7(), module_id=module.id, type=FieldType.TEXT, is_deleted=column_deleted)

    class ModuleFieldSession:
        def flush(self) -> None:

            pass  # the access function flushes before reading memberships

        dirty = set()

        def get(self, model: type, ident: object) -> object:
            return module if model is Module and ident == module.id else None

        def scalars(self, _statement: object) -> list[Field]:
            if _statement.column_descriptions[0]["entity"] is Membership:
                return SimpleNamespace(all=lambda: [membership])
            return [active, column]

    definition = QueryDefinition(
        columns=[FieldReference(field_id=column.id, expected_type="text")],
        sort=[{"field_id": active.id, "expected_type": "text", "direction": "asc"}],
    )

    session = ModuleFieldSession()
    admin, membership = _admin()
    if not refused:
        _validate_definition(session, admin, module.id, definition)
        return
    with pytest.raises(HTTPException) as error:
        _validate_definition(session, admin, module.id, definition)
    assert error.value.status_code == 409
    assert error.value.detail == {
        "code": "view_invalid",
        "message": "A referenced field is no longer active",
    }


class _Access:
    def __init__(self, level=None, departments=None):
        self._level = level
        self._departments = departments
        self.seen_module = None

    def module_level(self, module_id):
        self.seen_module = module_id
        return self._level

    def department_ids(self):
        return self._departments


class _Column:
    def __init__(self):
        self.in_values = None

    def in_(self, values):
        self.in_values = values
        return ("in", values)


def test_http_error_details_are_the_documented_contract() -> None:
    assert (checks.forbidden().status_code, checks.forbidden().detail) == (403, "Forbidden")
    assert (checks.module_hidden().status_code, checks.module_hidden().detail) == (
        404,
        "Module not found",
    )


def test_module_checks_pass_the_exact_module_and_level(monkeypatch) -> None:
    module_id = uuid7()
    access = _Access(level=AccessLevel.MANAGE)
    seen = {}
    monkeypatch.setattr(checks, "effective_levels", lambda db, user: access)

    def includes(granted, level):
        seen["level"] = level
        return True

    monkeypatch.setattr(checks, "includes", includes)

    assert checks.module_level(None, None, module_id) is AccessLevel.MANAGE
    assert access.seen_module == module_id
    checks.require_module_access(None, None, module_id, AccessLevel.MANAGE)
    assert access.seen_module == module_id
    assert seen["level"] == AccessLevel.MANAGE


def test_module_checks_hide_a_missing_module_and_forbid_a_smaller_level(monkeypatch) -> None:
    monkeypatch.setattr(checks, "effective_levels", lambda db, user: _Access(level=None))
    with pytest.raises(HTTPException) as hidden:
        checks.require_module_access(None, None, uuid7(), AccessLevel.READ)
    assert hidden.value.status_code == 404

    monkeypatch.setattr(checks, "effective_levels", lambda db, user: _Access(AccessLevel.READ))
    monkeypatch.setattr(checks, "includes", lambda granted, level: False)
    with pytest.raises(HTTPException) as refused:
        checks.require_module_access(None, None, uuid7(), AccessLevel.MANAGE)
    assert refused.value.status_code == 403


def test_module_filter_builds_a_bounded_condition(monkeypatch) -> None:
    first, second = uuid7(), uuid7()
    seen = {}

    def allowed(db, user, level):
        seen["level"] = level
        return {second, first}

    monkeypatch.setattr(checks, "allowed_module_ids", allowed)
    column = _Column()

    assert checks.module_filter(None, None, AccessLevel.READ, column) == (
        "in",
        sorted([first, second]),
    )
    assert seen["level"] == AccessLevel.READ

    monkeypatch.setattr(checks, "allowed_module_ids", lambda db, user, level: None)
    assert str(checks.module_filter(None, None, AccessLevel.READ, _Column())) == str(true())

    monkeypatch.setattr(checks, "allowed_module_ids", lambda db, user, level: set())
    assert str(checks.module_filter(None, None, AccessLevel.READ, _Column())) == str(false())


def test_department_filter_builds_a_bounded_condition(monkeypatch) -> None:
    first, second = uuid7(), uuid7()
    monkeypatch.setattr(
        checks,
        "effective_levels",
        lambda db, user: _Access(departments={second, first}),
    )
    column = _Column()

    assert checks.department_filter(None, None, column) == ("in", sorted([first, second]))

    monkeypatch.setattr(checks, "effective_levels", lambda db, user: _Access(departments=None))
    assert str(checks.department_filter(None, None, _Column())) == str(true())

    monkeypatch.setattr(checks, "effective_levels", lambda db, user: _Access(departments=set()))
    assert str(checks.department_filter(None, None, _Column())) == str(false())


def test_get_view_write_rechecks_access_with_the_view_module(monkeypatch) -> None:
    module_id = uuid7()
    view = SimpleNamespace(id=uuid7(), module_id=module_id)
    user = SimpleNamespace(id=uuid7())
    db = SimpleNamespace(scalar=lambda statement: view)
    seen = {}

    monkeypatch.setattr(views_router, "visible_to", lambda db, user: true())
    monkeypatch.setattr(
        views_router, "forget_access", lambda db, actor: seen.setdefault("actor", actor)
    )
    monkeypatch.setattr(
        views_router,
        "require_module_access",
        lambda db, user, module, level: seen.update(module=module, level=level),
    )

    assert views_router.get_view(db, user, view.id, write=True) is view
    assert seen == {"actor": user.id, "module": module_id, "level": AccessLevel.MANAGE}


def _legacy_gallery_view(*, is_deleted: bool = False):
    from datetime import UTC, datetime

    field_id = uuid7()
    now = datetime.now(UTC)
    presentation = {
        "version": 1,
        "layout": "gallery",
        "column_field_ids": [str(field_id)],
        "pinned_field_ids": [],
        "density": "comfortable",
        "wrap": False,
        "card_size": "compact",
        "primary_field_id": str(field_id),
        "secondary_field_id": None,
        "group_by_field_id": None,
    }
    definition = {
        "version": 1,
        "logic": "and",
        "columns": [{"field_id": str(field_id), "expected_type": "text"}],
        "filters": [
            {
                "field_id": str(field_id),
                "expected_type": "text",
                "operator": "eq",
                "value": "pump",
            }
        ],
        "sort": [],
        "deleted": "exclude",
        "search": None,
        "search_fields": [],
    }
    return (
        SavedView(
            id=uuid7(),
            module_id=uuid7(),
            name="Legacy gallery",
            is_default=False,
            revision=2,
            definition=definition,
            presentation=presentation.copy(),
            is_deleted=is_deleted,
            deleted_at=now if is_deleted else None,
            created_at=now,
            updated_at=now,
        ),
        presentation,
        definition,
    )


def test_stored_gallery_view_reads_as_grid_on_read_list_and_restore(monkeypatch) -> None:
    from app.common.listing import PaginationMetadata
    from app.systems.openview.views.router import ViewList, list_views, read_view, restore_view
    from app.systems.openview.views.schemas import ViewRestore

    view, stored_presentation, stored_definition = _legacy_gallery_view()
    admin, membership = _admin()
    session = _NoRowSession(membership)
    monkeypatch.setattr(views_router, "get_view", lambda *_args, **_kwargs: view)
    monkeypatch.setattr(
        views_router, "effective_levels", lambda *_args: EffectiveAccess(unrestricted=True)
    )
    monkeypatch.setattr(
        views_router,
        "execute_standard_list",
        lambda *_args: SimpleNamespace(
            items=[view],
            pagination=PaginationMetadata(
                limit=20, offset=0, count=1, total=1, has_more=False, total_is_capped=False
            ),
        ),
    )

    single = read_view(view.id, admin, session)
    listed = list_views(admin, session, ViewList(), SimpleNamespace(query_params={}))

    assert single.presentation.layout == "grid"
    assert single.presentation.card_size == "compact"
    assert single.presentation.column_field_ids == listed.items[0].presentation.column_field_ids
    assert single.definition.model_dump(mode="json") == stored_definition
    assert listed.items[0].presentation.layout == "grid"
    assert view.presentation == stored_presentation

    archived_view, archived_presentation, _ = _legacy_gallery_view(is_deleted=True)
    monkeypatch.setattr(views_router, "get_view", lambda *_args, **_kwargs: archived_view)
    monkeypatch.setattr(views_router, "require_module_access", lambda *_args: None)
    monkeypatch.setattr(views_router, "_active_module", lambda *_args: None)
    monkeypatch.setattr(views_router, "commit", lambda *_args: None)
    monkeypatch.setattr(session, "refresh", lambda _obj: None, raising=False)
    restored = restore_view(archived_view.id, ViewRestore(revision=2), admin, session)
    assert restored.presentation.layout == "grid"
    assert archived_view.presentation == archived_presentation


@pytest.mark.parametrize(
    ("next_name", "expected_revision", "commits"),
    [
        pytest.param("Renamed gallery", 3, True, id="rename"),
        pytest.param("Legacy gallery", 2, False, id="noop-rename"),
    ],
)
def test_stored_gallery_view_rename_returns_grid_without_rewriting_storage(
    monkeypatch, next_name: str, expected_revision: int, commits: bool
) -> None:
    from unittest.mock import Mock

    from app.systems.openview.views.router import update_view

    view, stored_presentation, stored_definition = _legacy_gallery_view()
    admin, membership = _admin()
    database = Mock()
    save = Mock()
    monkeypatch.setattr(views_router, "get_view", lambda *_args, **_kwargs: view)
    monkeypatch.setattr(views_router, "require_module_access", lambda *_args: None)
    monkeypatch.setattr(views_router, "_active_module", lambda *_args: None)
    monkeypatch.setattr(views_router, "_validate_definition", lambda *_args: None)
    monkeypatch.setattr(views_router, "_validate_presentation", lambda *_args: None)
    monkeypatch.setattr(views_router, "commit", save)

    result = update_view(view.id, ViewUpdate(revision=2, name=next_name), admin, database)

    assert result.name == next_name
    assert result.revision == expected_revision
    assert result.presentation.layout == "grid"
    assert result.presentation.card_size == "compact"
    assert result.definition.model_dump(mode="json") == stored_definition
    assert view.presentation == stored_presentation
    assert save.called is commits
