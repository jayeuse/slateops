# Sandbox Manual Acceptance Guide

> **Status: reference (test plan).** Build, History, publish, template, import and export steps stand; see [removal](plans/trigger-removal.md) for the retired Triggers and Test steps.

## Purpose

Use this guide to verify the complete low-tech Sandbox journey: **Build →
History → Review & Publish**. A successful run proves that
the shared draft, history, and published live structure
all use PostgreSQL. Templates must never create operational records.
Record rules live in OpenView as automations now; the Sandbox holds structure only.

Run destructive checks only against a disposable local workspace. If the draft
matters, export it first from **More Sandbox actions → Import or export**.

## 1. Empty-state and navigation check

1. Open `/sandbox` in a fresh disposable database.
2. Confirm the page shows an empty organization builder: no departments,
   modules, fields, relationships, or history.
3. Confirm the only main work areas are **Build** and **History**.
4. Confirm the primary action is **Review & Publish**. The secondary menu should
    contain **Start from a template**, **Save checkpoint**, **Import or export**,
   and **Discard draft changes**.
5. Reload the page. The empty state must remain empty; no sample organization or
   sample records may appear.

## 2. Build from scratch

| Action | Expected success |
| --- | --- |
| Create an `Operations` department. | It appears in the structure panel and graph; reload retains it. |
| Add `Inventory` and `Suppliers` modules. | Both appear under Operations and as graph cards. |
| Add required `SKU` and `Supplier name` text fields, numeric `Unit cost`, select `Status`, and date `Last reviewed`. | Each type and setting remains correct after reload. |
| Reorder two fields, rename one, and move one module inside its department. | Structure, graph, and inspector stay synchronized. |
| Connect Suppliers to Inventory with a one-to-many relationship. | The graph shows one link and the relationship appears in both module inspectors. |
| Undo, redo, zoom, fit, center, collapse, expand, search, and jump to selection. | Every control visibly changes the current view or draft and never creates live records. |

## 3. Checkpoints, compare, restore, import, and export

| Action | Expected success |
| --- | --- |
| Save a named checkpoint. | History shows it with its note and timestamp. |
| Save a second checkpoint after changing a field, then compare the two checkpoints. | The comparison names the changed item and property. |
| Restore the checkpoint. | A new draft revision is created with the checkpoint content. |
| Rename or delete a checkpoint. | The change persists; a published version remains immutable. |
| Export JSON. | The downloaded file is formatted, schema version 5 (`DOCUMENT_SCHEMA_VERSION`), and contains structure but no business records. |
| Import the same JSON. | The draft is replaced atomically and an imported history entry is created. |
| Discard draft changes. | A safety checkpoint is created first; the latest published design is restored, or an empty draft is used when nothing has been published. |

## 4. Organization templates

Repeat this for Inventory & procurement; Finance, accounting & sales; Retail &
commerce; Professional services; Field service & maintenance; and Light
manufacturing.

1. Open **Start from a template**, select a card, and inspect the displayed
   department, module, field, and relationship counts. Selection
   alone must not modify the shared draft.
2. Choose **Use template**. Confirm the draft changes and an imported history
   entry appears.
3. Reload and inspect at least one field and one relationship.
4. Complete **Review & Publish**. Every built-in template must be publishable.
   A relationship may target a module in the same or another department;
   cross-department placement alone must not block publication.
5. Confirm no operational records or relationship edges were created.

## 5. Review and publish

1. Select **Review & Publish**, then **Review changes**.
2. Confirm the review names every create, update, close, and reopen
   change. It must not expose internal IDs as the primary label.
3. Enter the current administrator password and publish once.
4. Confirm the header reports **Published**, History contains an immutable
   published version, and the operational department/module/field/relationship
   tables contain the matching structure.
5. Run the publication concurrency check in the technical appendix. It proves
   that repeating the same idempotency key returns the same publication instead
   of creating a duplicate.

## 6. Expected failures and data guarantees

| Condition | Expected response | Data guarantee |
| --- | --- | --- |
| Blank name, invalid select options, invalid field settings, duplicate ID, or missing reference. | The relevant form or review identifies what must be fixed. | No partial live write. |
| Relationship points to the same module, has a missing endpoint, or conflicts with unmanaged live fields. | Review blocks publishing and names the affected item. Cross-department relationships with valid endpoints are supported. | Existing live structure remains unchanged on rejection. |
| Another user saves first. | A conflict prompt offers reload or reapply. | The newer revision is never overwritten silently. |
| Preview expires, live structure changes, or the same token/key is reused differently. | Publish returns the documented conflict and asks for a fresh review. | No duplicate or stale publication. |
| Password is missing or wrong, or the user is not an eligible administrator. | Publish is rejected without revealing credential details. | No publication or live mutation. |
| A field/module/department with live dependencies is closed. | Review blocks the close and explains that dependencies must be handled first. | Records and links are preserved. |
| Malformed/future-schema/over-5-MiB JSON is imported. | Import is rejected before replacement. | Current draft and history remain unchanged. |
| An automation retries after an execution failure. | It uses a lease and backoff, then ends after five attempts. | One event/rule pair produces at most one run; depth and root action budget remain bounded. |

## Automated evidence

The [document schema](../backend/app/systems/sandbox/designs/schemas.py) owns version 5. Cross-department publication is covered in [`test_publication_cross_department_integration.py`](../backend/tests/sandbox_publications/test_publication_cross_department_integration.py), including `test_new_cross_department_relationship_publishes_a_field_between_departments` and moving a connected module without losing its relationship.

- Frontend isolated Sandbox tests cover document parsing, templates, API
  contracts, conflict-safe sessions, Build controls, and History.
- Backend Sandbox suites cover durable design/version persistence, safe
  publication, concurrency/idempotency, and automation execution.
- PostgreSQL guarantees must use the guarded full-stack runner; mocked HTTP
  tests do not prove commits, rollbacks, runtime-role grants, or process-restart
  persistence.
- Final browser acceptance must exercise the real FastAPI routes against the
  disposable PostgreSQL database, not intercepted sample responses.

## Technical appendix: guarded PostgreSQL checks

Run these from `backend/`. Each command creates and destroys its own guarded,
disposable PostgreSQL database; it does not need live credentials or a manually
copied cookie.

```sh
# Publication idempotency, stale previews, and concurrent publish races.
uv run python -m tests.fullstack_runner --backend-batch --layer integration \
  tests/sandbox_publications/test_publication_integration.py \
  tests/sandbox_publications/test_concurrency_integration.py

# Timezone schedules, bounded execution, retries, workspace execution,
# audit redaction, and recent-run persistence.
uv run python -m tests.fullstack_runner --backend-batch --layer integration \
  tests/sandbox_record_events

# Complete real-browser Publish, History, and all-template journey.
uv run python -m tests.fullstack_runner --acceptance-only
```

A command is successful only when the runner reports `PASS` with zero skipped
tests. Treat a skip, timeout, or missing PostgreSQL guard as unverified.
