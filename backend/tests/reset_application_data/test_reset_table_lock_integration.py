"""The reset waits for short table maintenance, and refuses a table that stays in use."""

from threading import Timer

import pytest
from psycopg import connect
from psycopg.errors import LockNotAvailable

from operations.reset import models as reset_models
from tests.reset_application_data.reset_integration_support import guarded_reset_database

pytestmark = pytest.mark.integration

# The lock that autovacuum holds on a table while it works.
MAINTENANCE_LOCK = "LOCK TABLE public.users IN SHARE UPDATE EXCLUSIVE MODE"


def test_the_reset_waits_for_a_table_that_autovacuum_leaves(monkeypatch) -> None:
    # The provider accounts are already deleted here, so a refusal leaves half a reset.
    database = guarded_reset_database(monkeypatch)
    with connect(database.url) as maintenance, connect(database.url) as reset:
        maintenance.execute(MAINTENANCE_LOCK)
        release = Timer(0.5, maintenance.rollback)
        release.start()
        try:
            reset.execute("SET LOCAL lock_timeout = '5s'")
            reset.execute(reset_models._LOCK_APPLICATION_STATEMENT)
            held = reset.execute(
                "SELECT count(*) FROM pg_locks WHERE pid = pg_backend_pid() "
                "AND relation = 'public.users'::regclass AND mode = 'AccessExclusiveLock'"
            ).fetchone()
        finally:
            release.join()
            reset.rollback()

    assert held == (1,)


def test_the_reset_refuses_a_table_that_stays_in_use(monkeypatch) -> None:
    database = guarded_reset_database(monkeypatch)
    with connect(database.url) as writer, connect(database.url) as reset:
        writer.execute(MAINTENANCE_LOCK)
        reset.execute("SET LOCAL lock_timeout = '200ms'")
        with pytest.raises(LockNotAvailable):
            reset.execute(reset_models._LOCK_APPLICATION_STATEMENT)
        reset.rollback()
        writer.rollback()
