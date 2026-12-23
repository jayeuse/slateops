# Migrations Guide

Alembic owns `backend/migrations/`, which records only the Slate Operations application schema, derived from the application models. Supabase initializes and upgrades Auth, Storage, and other provider schemas; never model or migrate those tables here.

## Required workflow

Every schema change starts in `backend/app/systems/<page>/<capability>/models.py`, never in a hand-written migration or raw SQL.

1. Edit the model. Register a new ORM class in `backend/app/core/database/model_registry.py`, or autogenerate cannot see it.
2. From `backend/`, run `uv run alembic revision --autogenerate -m "<change>"`.
3. Review the revision operation by operation against the models: dropped/renamed columns, unintended types, missing partial or expression indexes, changed constraints/foreign keys, and anything autogenerate misrepresents. Fix the model or deliberately adjust the revision before you apply it.
4. Run `uv run alembic upgrade head`, then `uv run alembic check`; a second autogenerate must be clean.

## Hard rules

- Add needed application roles, grants, functions, or data backfills deliberately to the generated revision. Keep operations inside the application schema and the documented Slate Operations grants. The runtime model has no provider-schema ownership.
- Never edit an applied revision or the applied baseline. Repair through a reviewed forward migration or a supported backup restoration, never by modifying provider-owned objects.
- A new organization table carries `org_id NOT NULL`, a `UniqueConstraint("org_id", "id")`, and composite `(org_id, <ref>_id)` foreign keys to other organization tables (D09). Organization-scoped uniques include `org_id`. Exception (K38): `audit_seals` follows `audit_logs`, with a nullable `org_id` for the installation chain and no pair key, because no table refers to a seal.
- Add a new table's RLS policy deliberately in the generated revision, following the `POLICIES` of root `e46611902f25` (policy for `slateops_app` on `nullif(current_setting('slateops.org_id', true), '')::uuid`, no `FORCE`). `organizations`, `memberships`, `users`, `platform_settings`, and `platform_operators` stay without RLS.
- Never change or delete `audit_logs` rows in a revision while `audit_seals` exists (K36): seals hash every row, so `operations/verify_audit_seals.py` reports a changed row. Only a downgrade below `b1b3908e844b`, which drops every seal first, may change them (`635864bb4a1c` does).

## Root revision

- `versions/` holds the only migration chain. Its root `e46611902f25` requires a fresh application schema and does not import old data. Earlier chains are in Git history at commit `7cecbdd9`.
- Do not replace the root without an explicit owner decision. Two authorized replacements exist: S04/D13 (root `8db89b6c6c35`) and the rebrand (`docs/plans/rebrand-slate-operations.md`, root `e46611902f25`, with the `slateops` role, setting and bucket names).
- A replacement is one model-generated root. Preserve the triggers, grants, default privileges and retention function deliberately; seed no organization, Sandbox document or Company Board.
- An existing development installation then needs a verified backup and an owner-authorized rebuild of only the `slateops_owner` objects in `public`. Preserve provider schemas, credentials and volumes. Never stamp the old database onto the new root.
