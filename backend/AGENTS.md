# Backend Guide

FastAPI application data API: Python 3.12 syntax (it runs on 3.12 to 3.14; CI and the server image use 3.14), synchronous SQLAlchemy 2 + Alembic, and Supabase Auth identity mapped to Slate Operations profiles and revocable sessions. Run commands from `backend/` (`uv run ...`); the project is not installed as a package. Global rules are in `../AGENTS.md`; deeper architecture is in `../docs/architecture/README.md`.

Keep the synchronous stack: plain `sqlalchemy.orm.Session` from `get_db`, `create_engine`, and `db.commit()` in routes/services. Do not introduce async SQLAlchemy, keyset pagination beyond D4 and D1, or per-organization schemas without an explicit decision.

## Organization scope

One installation holds several organizations in shared tables with `org_id` (decision D01, `docs/plans/supabase-foundation.md`).

- Run every organization query in a bound transaction (`app/core/database/organization_scope.py`).
- Join `memberships` through `bound_membership_join()` or an explicit `org_id`.
- Workers loop `active_organization_ids()` under `worker_organization()`.
- Exception (K38): the audit seal job and `operations/verify_audit_seals.py` read every `organizations` row, so a chain never stops when an organization changes state.

## Layout

- `app/core/`: cross-cutting infrastructure (typed config, database/`AuditSession`/model registry, Supabase JWT verification and Auth integration, middleware, other integrations).
- `app/common/`: shared dependencies/auth, standard listing, documented exceptions, and normalization.
- `app/systems/<page>/<capability>/`: domain features (`models.py`, `schemas.py`, `router.py`). Add `service.py` only for coordination such as locking or multi-entity invariants.
  - `sandbox`: departments, modules, fields, records, relationships, lifecycle. `access`: auth and users. `openview`: views. `boards`: company, department and project Boards. `manage`: workspace and audit. `platform`: files. `comms`: durable conversations/messages, settings, moderation, and their jobs.
  - `reports`, `businesses`, and `admin` remain nested placeholders. This grouping does not restrict cross-domain audit, lifecycle, or file services.

## Style

- Keep every file under `backend/` at 500 lines or less. Migration files are exempt. For test files, 500 lines is a review signal, not a limit: keep one behavior area in one file instead of splitting it into parts that repeat imports and fixtures.
- Ruff and strict mypy settings are in `pyproject.toml`. SQLAlchemy needs no mypy plugin, because models use `Mapped`.
- Prefer typed code: `Mapped[...]` ORM columns, `Annotated[..., Depends(...)]`, `StrEnum`, and typed Pydantic v2 schemas. Responses use `from_attributes=True`; request models use `extra="forbid"` when silently ignored input is unsafe.
- Keep simple use cases in routers. Do not add generic repositories, a global error envelope, or service-per-feature layers without an explicit need.

## Persistence invariants

- Domain models inherit `app.core.base_model.BaseModel` (`UUIDv7 id`, timestamps, soft-delete fields, and `performed_by`). Audit/lifecycle support tables inherit `Base` directly and disable audit.
- Register every ORM model in `app/core/database/model_registry.py`, including the user/profile, revocable session, and rate-limit tables. Read `migrations/AGENTS.md` before schema work.
- Do not map Supabase Auth and Storage schemas as application models or migrate their tables. The runtime's narrow read of provider session identity is an explicit integration exception, not ownership.
- Soft delete is explicit (`is_deleted`/`deleted_at`); `BaseModel` does not filter automatically. Deleted-aware lists use `execute_standard_list`.

## Mutations and audit

- Every mutation uses the request-provided `AuditSession` (`get_db`) and individual ORM instance changes. Audit listeners reject bulk ORM `update()`/`delete()` and raw ORM mutations.
- Routes/services own `commit()` and `rollback()`. Roll back before you translate `IntegrityError` or concurrency failures into safe HTTP responses.
- Audit does not cover Alembic or direct SQL. Record minimal diffs and redact keys such as `password`, `token`, `secret`, and `api_key`.

## API conventions

- Routers register under `/api` in `app/main.py`. The auth router aggregates users and invitations; do not register them separately.
- Take every read and write filter from `app/systems/access/policy/scope.py` (`effective_levels`, `allowed_module_ids`, `level_for`) through `policy/checks.py`. Never add a parallel permission check.
- Users, groups, invitations, purge, the Sandbox, audit detail/export, and security events are administrator-only. Record export (CSV and Excel) needs module `read` (Tier 2 D12).
- A department manager may list audit entries only for an explicitly selected department where they have department-level `manage`; module-level `manage` is insufficient.
- A user with department `manage` may also read and replace the members of a group whose live access rows all fall inside departments they manage (`policy/delegation.py`, `EffectiveAccess.manages_all`). Renaming a group or changing its access stays administrator-only.
- List endpoints use `StandardListRequest`/`StandardListResponse` and `ListQuerySpec`: explicit sort enum, allowlisted columns, default sort, UUID tie-breaker, and offset pagination. A shared-helper list counts at most 10,000 rows (`total_is_capped`); Records lists keep their exact count (`exact_total`).
  - Exception D4: OpenComms message and reply history use exclusive `seq` keysets (before/after/around).
  - Exception D1: the audit log (list and record history) and the relationship list also accept a `cursor` on their default `created_at` order (`KeysetListRequest`, `ListQuerySpec.keyset`, `next_cursor`).
  - Notifications stay on offset paging (D23).
- Keep errors in route-local `HTTPException` shapes, for example lifecycle `{"detail":{"code","message"}}` and record validation with `code`, `message`, `errors`, `truncated`.
- Departments, modules, and fields expose only `GET` routes; the Sandbox publish is the only way to change them. Exception (D4): department managers add, edit and close calculated fields, in-department links and (Office) rules through the OpenView `automations` routes.
- Hierarchical close/reopen/purge belongs to lifecycle, never CRUD.

## Operations scripts

Before you add, move, or run a script in `operations/`, or a test in `tests/operations/`, read `operations/README.md`. It lists the commands and holds the layout, naming, and guarded reset rules.

## Tests and coverage

- The root testing rules decide when to run. Runner, shard, and combined-coverage detail is in `../docs/architecture/16-testing-architecture.md`.
- Use `uv run pytest --no-cov -k <name>` for focused iteration; this does not satisfy the coverage gate.
- PostgreSQL integration tests (`pytest.mark.integration`) require the runner-owned disposable Supabase stack and application database at the current Alembic head, the explicit mutation flag, a generated run identity, and the private credentials manifest. Never reuse a personal or customer instance.
- Override `get_db`/`get_current_user` with `dependency_overrides`, and build rows with local `make_*` helpers. Move a helper or fixture to the area's `conftest.py` or support module when a second file needs it; do not add a factory library.
- Full backend verification requires **90% changed executable production-line coverage** against the task's base revision and **90% overall `app` coverage**. Report them separately. A missing CI measurement or a failed gate is **NOT READY TO MERGE**.
- `--reset-acceptance-only` is not the full-stack/browser `--acceptance-only`; those journeys are separately requested acceptance, and release smoke is release-only. Unified container checks verify packaging, not deployment.
