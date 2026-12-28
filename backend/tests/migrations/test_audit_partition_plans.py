"""Plans of the audit list on the partitioned table, as the runtime reads them (K10, K11).

Pages and plan shape only, with parallel workers off (plan rules 9 and 10). The statements
come from the real list service and are replayed in a runtime session.
"""

from collections.abc import Iterator
from dataclasses import dataclass
from datetime import datetime
from typing import Any
from uuid import UUID

import pytest
from fastapi import HTTPException, Response
from sqlalchemy import Connection, Engine, event, text
from sqlalchemy.orm import Session
from uuid6 import uuid7

from app.common.listing import KeysetListRequest, SortOrder
from app.core.database.organization_scope import scope_session
from app.core.database.session import AuditSession
from app.systems.access.policy.models import AccessLevel
from app.systems.access.users.models import User, UserRole
from app.systems.boards.management.activity_router import list_board_activity
from app.systems.boards.management.activity_schemas import BoardActivityListRequest
from app.systems.comms.settings import history_replay
from app.systems.comms.settings.models import CommsSettings
from app.systems.manage.audit.models import AuditAction
from app.systems.manage.audit.service import AuditLogSortField, list_audit_logs
from app.systems.manage.workspace.models import WorkspaceProfile
from app.systems.sandbox.fields.models import Field, FieldType
from app.systems.sandbox.records.models import Record
from app.systems.sandbox.relationships.models import RelationshipEdge
from tests.boards.support import project_board
from tests.conftest import create_member
from tests.migrations.audit_partition_support import (
    AuditEngines,
    module_audit_engines,
    month_starts,
    partition_name,
    prepared_plan_pages,
)
from tests.migrations.audit_partition_support import committed_history as _committed_history
from tests.migrations.audit_partition_support import plan_nodes as _nodes
from tests.migrations.audit_partition_support import plan_pages as _pages
from tests.migrations.plan_profiles import PROFILES, apply_profile
from tests.rbac.support import add_department, add_module, add_user, make_group_access

pytestmark = pytest.mark.integration

ROWS_PER_MONTH = 8_000
SMALL_ROWS_PER_MONTH = 10
# A small organization's list reads 15 pages here; without an index that leads with org_id,
# each statement reads all the pages of the three loaded months, which is about 1,400.
SMALL_ORGANIZATION_PAGE_CEILING = 60
# More audit entries than links, as on a real installation: each link has a long history.
LINKS = 300
LINK_ENTRIES = 9_000
# The department's other entries, which have no link to look for.
OTHER_ENTRIES = 9_000
FEW_MONTHS, MANY_MONTHS = 2, 6
# A deep cursor page reads one more index descent for each leaf at most.
DEPTH_PAGE_MARGIN = 20
LINK_TABLES = {"relationship_edges", "records"}
PARENT_INDEX = {
    "department_id": "ix_audit_logs_department_created_at_id",
    "performed_by": "ix_audit_logs_actor",
    "request_id": "ix_audit_logs_request",
    "action": "ix_audit_logs_action",
}


@dataclass(frozen=True)
class _Plans:
    engines: AuditEngines
    large: UUID
    small: UUID
    large_admin: UUID
    small_admin: UUID
    manager: UUID
    actor: UUID
    department: UUID
    request_id: UUID
    months: list[str]

    @property
    def leaves(self) -> list[str]:
        return [partition_name(first_day) for first_day in self.months]


def _add_organization(connection: Connection) -> UUID:
    org_id = uuid7()
    connection.execute(
        WorkspaceProfile.__table__.insert().values(
            id=org_id, slug=f"plans-{org_id}", display_name="Plans", timezone="UTC",
            locale="en-US",
        )
    )
    return org_id


def _load_month(connection: Connection, world: dict[str, Any], first_day: str) -> None:
    # About 1 row in 100 matches each selective filter, so an index is the plan to expect.
    connection.execute(
        text(
            "INSERT INTO public.audit_logs (id, org_id, created_at, performed_by, action, "
            "entity_type, entity_id, department_id, request_id, after) "
            "SELECT gen_random_uuid(), :large, CAST(:first_day AS timestamptz) "
            "  + make_interval(mins => step), "
            "  CASE WHEN step % 100 = 0 THEN CAST(:actor AS uuid) END, "
            "  CASE WHEN step % 100 = 1 THEN 'delete' ELSE 'update' END, 'records', "
            "  gen_random_uuid(), "
            "  CASE WHEN step % 100 = 2 THEN CAST(:department AS uuid) "
            "       WHEN step % 3 = 0 THEN gen_random_uuid() END, "
            "  CASE WHEN step % 100 = 3 THEN CAST(:request_id AS uuid) "
            "       ELSE gen_random_uuid() END, "
            "  jsonb_build_object('padding', repeat('x', 300)) "
            "FROM generate_series(1, :rows) AS step"
        ),
        {**world, "first_day": first_day, "rows": ROWS_PER_MONTH},
    )
    connection.execute(
        text(
            "INSERT INTO public.audit_logs (id, org_id, created_at, action, entity_type) "
            "SELECT gen_random_uuid(), :small, "
            "  CAST(:first_day AS timestamptz) + make_interval(hours => step), "
            "  'create', 'records' FROM generate_series(1, :rows) AS step"
        ),
        {**world, "first_day": first_day, "rows": SMALL_ROWS_PER_MONTH},
    )


def _vacuum_audit_logs(owner: Engine) -> None:
    """Remove the dead audit entries that earlier tests in the same database left behind.

    Integration tests roll back, and rolled-back or deleted rows stay as dead entries in the
    audit indexes until a vacuum. The account arm of a small organization's statement reads
    every `users` entry, dead ones included, and the organization arm reads past the dead
    entries of earlier fixtures, so the pages that these plan tests bound would depend on
    the tests that ran before them (61 pages on one CI shard). VACUUM runs outside a
    transaction, so it uses an autocommit connection; on the partitioned parent it reaches
    every leaf.
    """

    with owner.connect().execution_options(isolation_level="AUTOCOMMIT") as connection:
        connection.execute(text("VACUUM (INDEX_CLEANUP ON) public.audit_logs"))


@pytest.fixture(scope="module")
def plans_engines() -> Iterator[AuditEngines]:
    with module_audit_engines() as engines:
        yield engines


# One load serves every plan test, which only reads. Keep these tests above the tests that use
# `committed_history`: its `downgrade base` removes the rows.
@pytest.fixture(scope="module")
def plans(plans_engines: AuditEngines) -> Iterator[_Plans]:
    with AuditSession(bind=plans_engines.owner, expire_on_commit=False) as setup:
        connection = setup.connection()
        large, small = _add_organization(connection), _add_organization(connection)
        large_org, small_org = setup.get_one(WorkspaceProfile, large), setup.get_one(
            WorkspaceProfile, small
        )
        name = uuid7().hex
        large_admin, _member = create_member(
            setup, large_org, UserRole.ADMIN.value,
            email=f"plans-large-{name}@example.test", username=f"plans-large-{name}",
        )
        small_admin, _member = create_member(
            setup, small_org, UserRole.ADMIN.value,
            email=f"plans-small-{name}@example.test", username=f"plans-small-{name}",
        )
        # A department manager's list takes the member path: the link check above the leaves.
        manager, _member = create_member(
            setup, large_org, UserRole.MEMBER.value,
            email=f"plans-manager-{name}@example.test", username=f"plans-manager-{name}",
        )
        setup.commit()
        large_admin_id, small_admin_id, manager_id = large_admin.id, small_admin.id, manager.id
    world = {
        "large": large,
        "small": small,
        "actor": large_admin_id,
        "department": uuid7(),
        "request_id": uuid7(),
    }
    with plans_engines.owner.begin() as connection:
        months = month_starts(connection)
        for first_day in months:
            _load_month(connection, world, first_day)
        connection.execute(text("ANALYZE public.audit_logs"))
    _vacuum_audit_logs(plans_engines.owner)
    try:
        yield _Plans(
            plans_engines, large, small, large_admin_id, small_admin_id, manager_id,
            world["actor"], world["department"], world["request_id"], months,
        )
    finally:
        ids = {
            "large": large, "small": small, "users": [large_admin_id, small_admin_id, manager_id],
        }
        with plans_engines.owner.begin() as connection:
            connection.execute(
                text("DELETE FROM public.audit_logs WHERE org_id IN (:large, :small)"), ids
            )
            connection.execute(
                text("DELETE FROM public.memberships WHERE org_id IN (:large, :small)"), ids
            )
            connection.execute(text("DELETE FROM public.users WHERE id = ANY(:users)"), ids)
            connection.execute(
                text("DELETE FROM public.organizations WHERE id IN (:large, :small)"), ids
            )


def _captured_list(
    world: Any,
    org_id: UUID,
    reader_id: UUID,
    *,
    order: SortOrder = SortOrder.ASC,
    workers: bool = False,
    cursor: str | None = None,
    profile: str = "development",
    **filters: Any,
) -> list[dict[str, Any]]:
    """Run the real list, then read the plan of each of its audit statements as the runtime."""

    captured: list[tuple[str, Any]] = []

    def capture(_connection, _cursor, statement, parameters, _context, _many) -> None:
        if "FROM audit_logs" in statement and not statement.startswith("EXPLAIN"):
            captured.append((statement, parameters))

    runtime = world.engines.runtime
    with AuditSession(bind=runtime) as db:
        scope_session(db, org_id)
        reader = db.get_one(User, reader_id)
        event.listen(runtime, "before_cursor_execute", capture)
        try:
            list_audit_logs(
                db,
                KeysetListRequest[AuditLogSortField](
                    sort_by=AuditLogSortField.CREATED_AT, sort_order=order, cursor=cursor
                ),
                reader=reader,
                **filters,
            )
        finally:
            event.remove(runtime, "before_cursor_execute", capture)
        assert captured
        raw = db.connection().connection.cursor()
        if not workers:
            raw.execute("SET LOCAL max_parallel_workers_per_gather = 0")
        else:
            # The fixture's leaves are below the parallel size limits; at production volume
            # they are not, so the plan read lets the planner weigh a parallel plan (K64).
            raw.execute("SET LOCAL min_parallel_table_scan_size = 0")
            raw.execute("SET LOCAL min_parallel_index_scan_size = 0")
        apply_profile(raw, profile)
        plans = []
        for statement, parameters in captured:
            raw.execute("EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) " + statement, parameters)
            plans.append(raw.fetchone()[0][0]["Plan"])
        db.rollback()
    return plans


def _cursor_after(world: Any, org_id: UUID, reader_id: UUID, rows: int, **filters: Any) -> str:
    """The cursor that the newest-first list gives after its first `rows` rows."""

    with AuditSession(bind=world.engines.runtime) as db:
        scope_session(db, org_id)
        result = list_audit_logs(
            db,
            KeysetListRequest[AuditLogSortField](
                sort_by=AuditLogSortField.CREATED_AT, sort_order=SortOrder.DESC,
                limit=1, offset=rows - 1,
            ),
            reader=db.get_one(User, reader_id),
            **filters,
        )
        db.rollback()
    cursor = getattr(result.pagination, "next_cursor", None)
    assert isinstance(cursor, str)
    return cursor


def _child_indexes(world: _Plans, parent_index: str) -> dict[str, str]:
    """The child of `parent_index` on each leaf."""

    with world.engines.owner.connect() as connection:
        rows = connection.execute(
            text(
                "SELECT leaf.relname, child.relname FROM pg_inherits AS link "
                "JOIN pg_class AS child ON child.oid = link.inhrelid "
                "JOIN pg_index AS details ON details.indexrelid = child.oid "
                "JOIN pg_class AS leaf ON leaf.oid = details.indrelid "
                "WHERE link.inhparent = to_regclass(:parent)"
            ),
            {"parent": f"public.{parent_index}"},
        )
        return dict(rows.all())


def test_a_small_organization_reads_a_few_pages_beside_a_large_one_k10(plans: _Plans) -> None:
    world = plans
    with world.engines.owner.connect() as connection:
        loaded_pages = sum(
            connection.scalar(
                text(
                    "SELECT pg_relation_size(to_regclass(:leaf)) "
                    "/ current_setting('block_size')::bigint"
                ),
                {"leaf": f"public.{leaf}"},
            )
            for leaf in world.leaves
        )
    assert loaded_pages > 5 * SMALL_ORGANIZATION_PAGE_CEILING

    statements = _captured_list(world, world.small, world.small_admin)

    pages = [_pages(plan) for plan in statements]
    assert max(pages) <= SMALL_ORGANIZATION_PAGE_CEILING, pages
    scans = [
        node["Relation Name"]
        for plan in statements
        for node in _nodes(plan)
        if node["Node Type"] == "Seq Scan" and node.get("Relation Name") in world.leaves
    ]
    assert scans == []


# The two arms of the administrator's organization condition, as the leaf index names end.
ORGANIZATION_ARM, ACCOUNT_ARM = "_org_id_created_at_id_idx", "_entity_type_entity_id_created_at_idx"
# One b-tree descent for each leaf: the root, at most one internal page, and the leaf pages
# that hold the organization's few entries (two, or three once earlier fixtures leave dead
# entries in the same database).
ORGANIZATION_ARM_PAGES_PER_LEAF = 4


def _assert_reads_only_the_two_arms(world: _Plans, plan: dict[str, Any]) -> None:
    """K64: a small organization's statement reaches the audit leaves only through the two arms.

    No sequential scan of a loaded leaf and no walk of another index, so its cost cannot
    follow the large organization's heap or an all-organization order; its own arm reads a
    few index pages. The total-page ceiling, asserted beside this check, bounds the account
    arm, which reads every `users` audit entry of the database (see `_vacuum_audit_logs`).
    """

    scans = [
        (node["Node Type"], node.get("Relation Name"))
        for node in _nodes(plan)
        if node["Node Type"] == "Seq Scan"
        and node.get("Relation Name") in world.leaves
        and node["Actual Loops"] > 0
    ]
    assert scans == []
    indexes = [
        node for node in _nodes(plan) if str(node.get("Index Name", "")).startswith("audit_logs_")
    ]
    assert all(node["Index Name"].endswith((ORGANIZATION_ARM, ACCOUNT_ARM)) for node in indexes), [
        node["Index Name"] for node in indexes
    ]
    own_arm = sum(_pages(node) for node in indexes if node["Index Name"].endswith(ORGANIZATION_ARM))
    assert own_arm <= ORGANIZATION_ARM_PAGES_PER_LEAF * len(world.leaves), own_arm


@pytest.mark.parametrize("profile", PROFILES)
@pytest.mark.parametrize("reader", ["admin", "department manager", "small organization"])
def test_the_first_page_reads_in_index_order_with_no_sort_p1(
    plans: _Plans, reader: str, profile: str
) -> None:
    # The page needs no Sort when the sort matches an index: no NULLS LAST on a NOT NULL
    # column, and the organization condition stated once (contract 2.4, the Harbor shape).
    world = plans
    org, user, filters = {
        "admin": (world.large, world.large_admin, {}),
        "department manager": (world.large, world.manager, {"department_id": world.department}),
        "small organization": (world.small, world.small_admin, {}),
    }[reader]

    # Newest first, as the audit route reads it.
    *_counts, page = _captured_list(
        world, org, user, order=SortOrder.DESC, profile=profile, **filters
    )

    sorts = [node for node in _nodes(page) if "Sort" in node["Node Type"]]
    if reader != "small organization":
        assert sorts == []
        return
    # The administrator's condition is an OR of two arms, so a small organization's page
    # sorts its own rows from a BitmapOr (contract 2.2, the partner admin row). It never
    # reads the large organization: only the two arms' indexes, under the K10 ceiling.
    leaf_scans = {
        node["Index Name"]
        for node in _nodes(page)
        if "Index Name" in node and str(node.get("Relation Name")).startswith("audit_logs_")
    }
    assert all(
        name.endswith(("_org_id_created_at_id_idx", "_entity_type_entity_id_created_at_idx"))
        for name in leaf_scans
    ), leaf_scans
    assert _pages(page) <= SMALL_ORGANIZATION_PAGE_CEILING, _pages(page)
    _assert_reads_only_the_two_arms(world, page)


@pytest.mark.parametrize("profile", PROFILES)
def test_the_capped_count_of_a_small_organization_stays_small_with_workers_on_c5(
    plans: _Plans, profile: str
) -> None:
    # K64: `LIMIT 10001` lets the planner pick a parallel sequential scan that stops after
    # 10,001 matches, so its cost follows the heap order. The small organization's rows are
    # written after the large one's, and parallel workers stay on, as in production.
    world = plans

    count, _page = _captured_list(
        world, world.small, world.small_admin, workers=True, profile=profile
    )

    assert _pages(count) <= SMALL_ORGANIZATION_PAGE_CEILING, _pages(count)
    _assert_reads_only_the_two_arms(world, count)


@pytest.mark.parametrize(
    ("reader", "rows"),
    # The department holds 240 entries in the fixture, so its cursor sits after 200.
    [("admin", 2_500), ("department manager", 200)],
)
def test_a_page_after_many_rows_reads_as_few_pages_as_page_1_p2(
    plans: _Plans, reader: str, rows: int
) -> None:
    world = plans
    user, filters = {
        "admin": (world.large_admin, {}),
        "department manager": (world.manager, {"department_id": world.department}),
    }[reader]
    cursor = _cursor_after(world, world.large, user, rows, **filters)

    *_counts, first = _captured_list(world, world.large, user, order=SortOrder.DESC, **filters)
    *_counts, deep = _captured_list(
        world, world.large, user, order=SortOrder.DESC, cursor=cursor, **filters
    )

    assert _pages(deep) <= _pages(first) + DEPTH_PAGE_MARGIN, (_pages(first), _pages(deep))


@pytest.mark.parametrize("reader", ["admin", "department manager"])
def test_a_page_statement_run_again_keeps_its_custom_plan_p8(plans: _Plans, reader: str) -> None:
    # psycopg prepares a statement after five runs; a generic plan would not see the bound
    # organization or the cursor (K71). After 12 runs PostgreSQL still plans it per value.
    world = plans
    user, filters = {
        "admin": (world.large_admin, {}),
        "department manager": (world.manager, {"department_id": world.department}),
    }[reader]
    cursor = _cursor_after(world, world.large, user, 200, **filters)
    captured: list[tuple[str, Any]] = []

    def capture(_connection, _cursor, statement, parameters, _context, _many) -> None:
        if "FROM audit_logs" in statement:
            captured.append((statement, parameters))

    runtime = world.engines.runtime
    with AuditSession(bind=runtime) as db:
        scope_session(db, world.large)
        event.listen(runtime, "before_cursor_execute", capture)
        try:
            list_audit_logs(
                db,
                KeysetListRequest[AuditLogSortField](sort_order=SortOrder.DESC, cursor=cursor),
                reader=db.get_one(User, user),
                **filters,
            )
        finally:
            event.remove(runtime, "before_cursor_execute", capture)
        # The count runs first; the page statement is the last one.
        statement, parameters = captured[-1]
        generic, generic_pages = prepared_plan_pages(
            db.connection().connection.cursor(), statement, parameters
        )
        db.rollback()
    *_counts, first = _captured_list(world, world.large, user, order=SortOrder.DESC, **filters)

    # P8: no generic plan, or a generic plan within the P2 ceiling.
    assert generic == 0 or generic_pages <= _pages(first) + DEPTH_PAGE_MARGIN, (
        generic, generic_pages, _pages(first),
    )


@pytest.mark.parametrize("name", sorted(PARENT_INDEX))
def test_each_filter_uses_its_index_in_each_loaded_month(plans: _Plans, name: str) -> None:
    world = plans
    filters: dict[str, Any] = {
        "department_id": {"department_id": world.department},
        "performed_by": {"performed_by": world.actor},
        "request_id": {"request_id": world.request_id},
        "action": {"action": AuditAction.DELETE},
    }[name]

    statements = _captured_list(world, world.large, world.large_admin, **filters)

    children = _child_indexes(world, PARENT_INDEX[name])
    for plan in statements:
        nodes = list(_nodes(plan))
        used = {node.get("Index Name") for node in nodes}
        assert {children[leaf] for leaf in world.leaves} <= used, used
        assert [
            node["Relation Name"]
            for node in nodes
            if node["Node Type"] == "Seq Scan" and node.get("Relation Name") in world.leaves
        ] == []


def test_a_date_range_removes_the_other_months(plans: _Plans) -> None:
    world = plans
    first_day = world.months[1]
    statements = _captured_list(
        world,
        world.large,
        world.large_admin,
        created_after=datetime.fromisoformat(f"{first_day}T01:00:00+00:00"),
        created_before=datetime.fromisoformat(f"{first_day}T02:00:00+00:00"),
    )

    for plan in statements:
        touched = {
            node["Relation Name"]
            for node in _nodes(plan)
            if str(node.get("Relation Name", "")).startswith("audit_logs_")
        }
        assert touched == {world.leaves[1]}


@dataclass(frozen=True)
class _LinkHistory:
    engines: AuditEngines
    org: UUID
    manager: UUID
    department: UUID
    edges: list[UUID]
    months: list[str]


def _create_months(db: Session) -> list[str]:
    """`MANY_MONTHS` partitions first, so that the partition count stays the same."""

    months = month_starts(db.connection(), MANY_MONTHS)
    for first_day in months:
        db.execute(
            text("SELECT public.create_audit_partition(CAST(:day AS date))"), {"day": first_day}
        )
    db.commit()
    return months


@pytest.fixture
def link_history() -> Iterator[_LinkHistory]:
    """A department manager who reads every link."""

    with _committed_history() as engines, Session(
        bind=engines.owner, expire_on_commit=False
    ) as db:
        # Autovacuum must not analyze the links during the test: with statistics the planner
        # reads both small tables in one pass, far below the pages that the test needs to
        # compare. The fixture's `downgrade base` drops the tables with this setting.
        for table in sorted(LINK_TABLES):
            db.execute(text(f"ALTER TABLE public.{table} SET (autovacuum_enabled = false)"))
        department = add_department(db)
        module = add_module(db, department)
        manager = add_user(db, role=UserRole.MEMBER)
        make_group_access(db, [manager], department, level=AccessLevel.MANAGE)
        field = Field(
            org_id=department.org_id,
            module_id=module.id,
            name="Link",
            type=FieldType.RELATIONSHIP,
            position=0,
            relationship_target_module_id=module.id,
            relationship_multiple_targets=True,
            relationship_multiple_sources=True,
        )
        source = Record(org_id=department.org_id, module_id=module.id, data={})
        targets = [
            Record(org_id=department.org_id, module_id=module.id, data={})
            for _target in range(LINKS)
        ]
        db.add_all([field, source, *targets])
        db.flush()
        edges = [
            RelationshipEdge(
                org_id=department.org_id,
                field_id=field.id,
                source_record_id=source.id,
                target_record_id=target.id,
            )
            for target in targets
        ]
        db.add_all(edges)
        db.commit()
        months = _create_months(db)
        yield _LinkHistory(
            engines,
            department.org_id,
            manager.id,
            department.id,
            [edge.id for edge in edges],
            months,
        )


def _spread_entries(world: _LinkHistory, month_count: int) -> None:
    """The same audit entries, now over `month_count` months."""

    with world.engines.owner.begin() as connection:
        # The pages count audit leaves, so each spread starts on empty leaves; rows that other
        # tests deleted would leave dead tuples. The fixture's `downgrade base` removes all.
        connection.execute(text("TRUNCATE public.audit_logs"))
        connection.execute(
            text(
                "INSERT INTO public.audit_logs (id, org_id, created_at, action, entity_type, "
                "entity_id, department_id) "
                "SELECT gen_random_uuid(), :org, "
                "  (CAST(:months AS timestamptz[]))[1 + step % :month_count] "
                "  + make_interval(mins => step), 'update', "
                "  CASE WHEN step < :entries THEN 'relationship_edges' ELSE 'reports' END, "
                "  CASE WHEN step < :entries THEN (CAST(:edges AS uuid[]))[1 + step % :links] "
                "       ELSE gen_random_uuid() END, :department "
                "FROM generate_series(0, :entries + :others - 1) AS step"
            ),
            {
                "org": world.org,
                "months": world.months,
                "month_count": month_count,
                "edges": world.edges,
                "links": LINKS,
                "department": world.department,
                "entries": LINK_ENTRIES,
                "others": OTHER_ENTRIES,
            },
        )
        connection.execute(text("ANALYZE public.audit_logs"))


def _link_pages(plan: dict[str, Any]) -> int:
    """The pages that the link check reads; the audit tables do not count."""

    return sum(_pages(node) for node in _nodes(plan) if node.get("Relation Name") in LINK_TABLES)


def test_the_link_check_of_a_member_list_reads_the_same_pages_at_any_month_count(
    link_history: _LinkHistory,
) -> None:
    # REQ-0006: each populated month built its own hash of the link set, so the cost of a
    # manager's list grew with the months. The check runs once for the statement. Pages, not
    # plan shape, because the planner can pick a hash or a probe for each entry.
    world = link_history
    pages = {}
    for month_count in (FEW_MONTHS, MANY_MONTHS):
        _spread_entries(world, month_count)
        statements = _captured_list(
            world, world.org, world.manager, department_id=world.department
        )
        pages[month_count] = max(_link_pages(plan) for plan in statements)

    assert pages[FEW_MONTHS] >= LINKS, pages
    assert pages[MANY_MONTHS] <= pages[FEW_MONTHS] * 5 // 4, pages


# REQ-0007: the rows that each activity reader looks for, and as many that it must skip.
IDENTITIES = 300
IDENTITY_ENTRIES = 9_000
SKIPPED_ENTRIES = 9_000
BOARD_ACTIVITY, SETTINGS_HISTORY = "board activity", "settings history"


@dataclass(frozen=True)
class _ActivityHistory:
    engines: AuditEngines
    org: UUID
    admin: UUID
    board: UUID
    other_board: UUID
    group_rows: list[UUID]
    settings: list[UUID]
    months: list[str]


@pytest.fixture
def activity_history() -> Iterator[_ActivityHistory]:
    """An administrator who reads one Board's activity and the workspace settings history."""

    with _committed_history() as engines, Session(
        bind=engines.owner, expire_on_commit=False
    ) as db:
        admin = add_user(db, role=UserRole.ADMIN)
        board, other_board = project_board(db), project_board(db)
        # A live settings row, so that the identity read of the history has both arms.
        settings = CommsSettings(org_id=board.org_id, scope="workspace", values={})
        db.add(settings)
        db.commit()
        months = _create_months(db)
        yield _ActivityHistory(
            engines,
            board.org_id,
            admin.id,
            board.id,
            other_board.id,
            [uuid7() for _row in range(IDENTITIES)],
            [settings.id, *(uuid7() for _row in range(IDENTITIES - 1))],
            months,
        )


def _spread_activity(world: _ActivityHistory, month_count: int) -> None:
    """The same group and settings entries, now over `month_count` months."""

    spread = (
        "(CAST(:months AS timestamptz[]))[1 + step % :month_count] + make_interval(mins => step)"
    )
    values = {
        "org": world.org,
        "months": world.months,
        "month_count": month_count,
        "entries": IDENTITY_ENTRIES,
        "skipped": SKIPPED_ENTRIES,
        "identities": IDENTITIES,
        "board": str(world.board),
        "other_board": str(world.other_board),
        "group_rows": world.group_rows,
        "settings": world.settings,
    }
    with world.engines.owner.begin() as connection:
        # The pages count audit leaves, so each spread starts on empty leaves. The fixture's
        # `downgrade base` removes every row anyway.
        connection.execute(text("TRUNCATE public.audit_logs"))
        # The other Board's group rows are the rows that the identity read must skip.
        connection.execute(
            text(
                "INSERT INTO public.audit_logs (id, org_id, created_at, action, entity_type, "
                "entity_id, after) "
                f"SELECT gen_random_uuid(), :org, {spread}, 'update', 'board_groups', "
                "  CASE WHEN step < :entries "
                "       THEN (CAST(:group_rows AS uuid[]))[1 + step % :identities] "
                "       ELSE gen_random_uuid() END, "
                "  jsonb_build_object('level', 'read', 'board_id', "
                "    CASE WHEN step < :entries THEN :board ELSE :other_board END) "
                "FROM generate_series(0, :entries + :skipped - 1) AS step"
            ),
            values,
        )
        connection.execute(
            text(
                "INSERT INTO public.audit_logs (id, org_id, created_at, action, entity_type, "
                "entity_id, before, after) "
                f"SELECT gen_random_uuid(), :org, {spread}, 'update', 'comms_settings', "
                "  (CAST(:settings AS uuid[]))[1 + step % :identities], "
                "  '{\"scope\": \"workspace\", \"values\": {}}', "
                "  '{\"scope\": \"workspace\", \"values\": {\"slow_mode_seconds\": 5}}' "
                "FROM generate_series(0, :entries - 1) AS step"
            ),
            values,
        )
        connection.execute(text("ANALYZE public.audit_logs"))


def _read_activity(db: AuditSession, world: _ActivityHistory, reader: str) -> None:
    if reader == BOARD_ACTIVITY:
        list_board_activity(
            world.board, db.get_one(User, world.admin), db, Response(), BoardActivityListRequest()
        )
        return
    # The seeded entries do not replay against the live row. Only their statements count.
    with pytest.raises(HTTPException):
        history_replay.history(db, {"kind": "workspace"})


def _activity_plans(world: _ActivityHistory, reader: str) -> list[dict[str, Any]]:
    """Run the real reader, then read the plan of each of its audit statements as the runtime."""

    captured: list[tuple[str, Any]] = []

    def capture(_connection, _cursor, statement, parameters, _context, _many) -> None:
        if "audit_logs" in statement and not statement.startswith("EXPLAIN"):
            captured.append((statement, parameters))

    runtime = world.engines.runtime
    with AuditSession(bind=runtime) as db:
        scope_session(db, world.org)
        event.listen(runtime, "before_cursor_execute", capture)
        try:
            _read_activity(db, world, reader)
        finally:
            event.remove(runtime, "before_cursor_execute", capture)
        cursor = db.connection().connection.cursor()
        cursor.execute("SET LOCAL max_parallel_workers_per_gather = 0")
        plans = []
        for statement, parameters in captured:
            cursor.execute("EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) " + statement, parameters)
            plans.append(cursor.fetchone()[0][0]["Plan"])
        db.rollback()
    return plans


def _identity_scans(
    plan: dict[str, Any], leaves: set[str], inside: bool = False
) -> Iterator[dict[str, Any]]:
    """The audit leaf scans that run inside a subplan, which is where an identity read runs."""

    inside = inside or plan.get("Parent Relationship") in {"SubPlan", "InitPlan"}
    if inside and plan.get("Relation Name") in leaves:
        yield plan
    for child in plan.get("Plans", ()):
        yield from _identity_scans(child, leaves, inside)


@pytest.mark.parametrize("reader", [BOARD_ACTIVITY, SETTINGS_HISTORY])
def test_activity_readers_read_their_identities_once_at_any_month_count(
    activity_history: _ActivityHistory, reader: str
) -> None:
    # REQ-0007: an `IN (subquery)` under `OR` stayed a subplan in each partition's filter, so
    # each populated month ran the identity read again. A probe plan shows as loops for each
    # candidate row, a hashed plan as loops for each month; the pages also guard other folds.
    world = activity_history
    leaves = {partition_name(first_day) for first_day in world.months}
    pages = {}
    for month_count in (FEW_MONTHS, MANY_MONTHS):
        _spread_activity(world, month_count)
        scans = [
            scan
            for plan in _activity_plans(world, reader)
            for scan in _identity_scans(plan, leaves)
        ]
        assert [
            (scan["Relation Name"], scan["Actual Loops"])
            for scan in scans
            if scan["Actual Loops"] > 1
        ] == []
        pages[month_count] = sum(_pages(scan) for scan in scans)

    assert pages[FEW_MONTHS] > 0, pages
    assert pages[MANY_MONTHS] <= pages[FEW_MONTHS] * 5 // 4, pages


def _link_scans_under_leaves(plan: dict[str, Any], leaves: set[str]) -> list[str]:
    """Link table scans inside an audit leaf scan, where each month would repeat them."""

    found = []
    for node in _nodes(plan):
        if node.get("Relation Name") in leaves:
            found += [
                inner["Relation Name"]
                for inner in _nodes(node)
                if inner.get("Relation Name") in LINK_TABLES
            ]
    return found


def test_the_keyset_page_and_count_cost_the_same_at_any_month_count_p4_p5(
    link_history: _LinkHistory,
) -> None:
    # A row comparison does not prune months, so each populated leaf adds one index descent to
    # the page (contract 2.7). The capped count and the link check stay within a quarter, and
    # the link check stays above the leaves on both statements (REQ-0006).
    world = link_history
    leaves = {partition_name(first_day) for first_day in world.months}
    pages = {}
    for month_count in (FEW_MONTHS, MANY_MONTHS):
        _spread_entries(world, month_count)
        cursor = _cursor_after(
            world, world.org, world.manager, 2_500, department_id=world.department
        )
        count, page = _captured_list(
            world, world.org, world.manager, order=SortOrder.DESC, cursor=cursor,
            department_id=world.department,
        )
        assert _link_scans_under_leaves(count, leaves) == []
        assert _link_scans_under_leaves(page, leaves) == []
        leaf_pages = sum(
            _pages(node) for node in _nodes(page) if node.get("Relation Name") in leaves
        )
        link_pages = max(_link_pages(count), _link_pages(page))
        pages[month_count] = (_pages(count), leaf_pages, link_pages)

    (few_count, few_leaves, few_links) = pages[FEW_MONTHS]
    (many_count, many_leaves, many_links) = pages[MANY_MONTHS]
    assert many_count <= few_count * 5 // 4, pages
    assert many_links <= few_links * 5 // 4, pages
    assert many_leaves <= few_leaves * 5 // 4 + (MANY_MONTHS - FEW_MONTHS), pages
