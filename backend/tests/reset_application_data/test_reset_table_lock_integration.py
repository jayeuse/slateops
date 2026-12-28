"""The reset waits for short table maintenance, and refuses a table that stays in use."""

from concurrent.futures import ThreadPoolExecutor

import pytest
from psycopg import connect
from psycopg.errors import LockNotAvailable
from sqlalchemy.pool import NullPool

from operations.reset import models as reset_models
from tests.conftest import guarded_create_engine
from tests.race_support import wait_until_blocked_by
from tests.reset_application_data.reset_integration_support import guarded_reset_database

pytestmark = pytest.mark.integration

# The lock that autovacuum holds on a table while it works.
MAINTENANCE_LOCK = "LOCK TABLE public.users IN SHARE UPDATE EXCLUSIVE MODE"


def test_the_reset_waits_for_a_table_that_autovacuum_leaves(monkeypatch) -> None:
    # The provider accounts are already deleted here, so a refusal leaves half a reset.
    database = guarded_reset_database(monkeypatch)
    observer = guarded_create_engine(database.owner_url, poolclass=NullPool)
    with connect(database.url) as maintenance, connect(database.url) as reset:
        maintenance.execute(MAINTENANCE_LOCK)
        reset_pid = reset.info.backend_pid
        reset.execute("SET LOCAL lock_timeout = '10s'")
        with ThreadPoolExecutor(max_workers=1) as pool:
            locking = pool.submit(reset.execute, reset_models._LOCK_APPLICATION_STATEMENT)
            try:
                waiting = wait_until_blocked_by(observer, maintenance.info.backend_pid)
            finally:
                maintenance.rollback()
            locking.result()
        held = reset.execute(
            "SELECT count(*) FROM pg_locks WHERE pid = pg_backend_pid() "
            "AND relation = 'public.users'::regclass AND mode = 'AccessExclusiveLock'"
        ).fetchone()
        reset.rollback()

    assert waiting == reset_pid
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
