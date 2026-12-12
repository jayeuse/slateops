"""The record event queue carries no trigger names in the application schema.

The automation rules engine (``automations``, ``automation_runs``, ``automation_posts``,
``automation_approvals``) owns the ``automation`` word; only its own objects may carry
it. Drained ``schedule`` rows keep their kind, and SQL database triggers are not product
triggers.

The API contract is fixed by the committed contracts/openapi.json, which has no
automation name; tests/contracts/test_openapi_snapshot.py owns it.
"""

import re

import pytest
from sqlalchemy import text
from sqlalchemy.orm import Session

OLD_NAME = "%automation%"
# The rules engine's own tables and the objects that name them (spec automations-engine 2).
RULES_ENGINE = re.compile(
    r"^((uq|ix|ck|fk)_)?automation(s|_runs|_posts|_date_marks|_approvals)(_|$)"
    r"|^(automation_runs|automation_date_marks|automation_approvals|record_events)"
    r"\.automation_id$"
    r"|^(uq|ck)_in_app_notifications_(automation_recipient|reference)$"
    # Time events name the rule they belong to.
    r"|^ck_record_events_subject$"
    # The installation health signal for the automation worker (D-T8).
    r"|^ck_system_health_signals_key$"
)


@pytest.mark.integration
def test_application_schema_has_no_automation_names(integration_owner_db: Session) -> None:
    connection = integration_owner_db.connection()
    leftovers = connection.execute(
        text(
            """
            SELECT 'relation', c.relname
              FROM pg_class AS c JOIN pg_namespace AS n ON n.oid = c.relnamespace
             WHERE n.nspname = 'public' AND c.relname ILIKE :old
            UNION ALL
            SELECT 'column', c.relname || '.' || a.attname
              FROM pg_attribute AS a
              JOIN pg_class AS c ON c.oid = a.attrelid
              JOIN pg_namespace AS n ON n.oid = c.relnamespace
             WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p', 'v', 'm')
               AND NOT a.attisdropped AND a.attname ILIKE :old
            UNION ALL
            SELECT 'constraint', con.conname
              FROM pg_constraint AS con JOIN pg_namespace AS n ON n.oid = con.connamespace
             WHERE n.nspname = 'public'
               AND (con.conname ILIKE :old OR pg_get_constraintdef(con.oid) ILIKE :old)
            UNION ALL
            SELECT 'index', indexname
              FROM pg_indexes
             WHERE schemaname = 'public' AND (indexname ILIKE :old OR indexdef ILIKE :old)
            UNION ALL
            SELECT 'function', p.proname
              FROM pg_proc AS p JOIN pg_namespace AS n ON n.oid = p.pronamespace
             WHERE n.nspname = 'public' AND (p.proname ILIKE :old OR p.prosrc ILIKE :old)
            UNION ALL
            SELECT 'trigger', t.tgname
              FROM pg_trigger AS t
              JOIN pg_class AS c ON c.oid = t.tgrelid
              JOIN pg_namespace AS n ON n.oid = c.relnamespace
             WHERE n.nspname = 'public' AND t.tgname ILIKE :old
            """
        ),
        {"old": OLD_NAME},
    ).all()

    assert [row for row in leftovers if not RULES_ENGINE.search(row[1])] == []
