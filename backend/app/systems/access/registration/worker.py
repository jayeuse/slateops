"""Cloud-only single worker that sends organization invitations and registrations."""

import threading
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from datetime import datetime, timedelta
from uuid import UUID

from sqlalchemy import ColumnElement, func, select
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import InstrumentedAttribute

from app.core.base_model import utc_now
from app.core.config import Settings
from app.core.config.environment import environment_inputs
from app.core.config.instance import assert_instance_target, instance_target_for_process
from app.core.config.provider_instance import assert_provider_instance
from app.core.config.settings import DOTENV_PATH
from app.core.database.session import AuditSession, get_engine
from app.core.integrations.supabase_admin_accounts import (
    create_registration_user,
)
from app.core.integrations.supabase_auth import (
    InvalidProviderCredentials,
    SupabaseAuthClient,
    SupabaseAuthUnavailable,
    get_supabase_auth_client,
)
from app.core.observability import log_event
from app.systems.access.registration.models import AccountRegistration
from app.systems.access.registration.unfinished_accounts import (
    AddressInUse,
    CompletionRunning,
    clear_unfinished_accounts,
)
from app.systems.access.users.invitation_provider import (
    INVITATION_LIFETIME,
    send_invitation_email,
)
from app.systems.access.users.models import User, UserStatus
from app.systems.manage.health import signals

_POLL_SECONDS = 15
_SHUTDOWN_SECONDS = 5.0
_BATCH_LIMIT = 50
LEASE_DURATION = timedelta(minutes=5)
MAX_REGISTRATION_ATTEMPTS = 8
_SENDER_LOCK = "slateops:account-emails"

_WAKE_LOCK = threading.Lock()
_WAKE_TARGETS: list[Callable[[], None]] = []

DbFactory = Callable[[], AuditSession]
Stopping = Callable[[], bool]


def wake_account_emails() -> None:
    """Ask the running cloud account-email worker to start another round now."""

    with _WAKE_LOCK:
        targets = list(_WAKE_TARGETS)
    for notify in targets:
        notify()


def _attention(reason: str) -> None:
    log_event("operational_attention", reason_code=reason, upstream="supabase-auth")


def _finish_sending(
    db_factory: DbFactory,
    reg_id: UUID,
    operation_id: UUID,
    lease_until: datetime,
    supabase_user_id: UUID | None,
) -> bool:
    """Mark the row as done only while this worker still holds its claim."""

    with db_factory() as db:
        row = db.scalar(
            select(AccountRegistration)
            .where(
                AccountRegistration.id == reg_id,
                AccountRegistration.provider_operation_id == operation_id,
                AccountRegistration.next_attempt_at == lease_until,
                AccountRegistration.sent_at.is_(None),
            )
            .execution_options(populate_existing=True)
            .with_for_update()
        )
        if row is None:
            db.rollback()
            return False
        row.supabase_user_id = supabase_user_id
        row.sent_at = utc_now()
        db.commit()
        return True


def _defer_registration(
    db_factory: DbFactory,
    reg_id: UUID,
    operation_id: UUID,
    lease_until: datetime,
    attempts: int,
) -> None:
    """Schedule the next try from now with the existing quadratic backoff."""

    with db_factory() as db:
        row = db.scalar(
            select(AccountRegistration)
            .where(
                AccountRegistration.id == reg_id,
                AccountRegistration.provider_operation_id == operation_id,
                AccountRegistration.next_attempt_at == lease_until,
                AccountRegistration.sent_at.is_(None),
            )
            .execution_options(populate_existing=True)
            .with_for_update()
        )
        if row is None:
            db.rollback()
            return
        row.next_attempt_at = utc_now() + timedelta(minutes=attempts * attempts)
        db.commit()


def _next_registration(
    db: AuditSession,
    seen: set[UUID],
    *conditions: ColumnElement[bool],
    order_by: tuple[InstrumentedAttribute[datetime], InstrumentedAttribute[UUID]] = (
        AccountRegistration.created_at,
        AccountRegistration.id,
    ),
) -> AccountRegistration | None:
    row = db.scalar(
        select(AccountRegistration)
        .where(AccountRegistration.id.not_in(seen), *conditions)
        .order_by(*order_by)
        .limit(1)
        .with_for_update(skip_locked=True)
    )
    if row is not None:
        seen.add(row.id)
    return row


def _due_for_sending(now: datetime) -> tuple[ColumnElement[bool], ...]:
    return (
        AccountRegistration.sent_at.is_(None),
        AccountRegistration.attempts < MAX_REGISTRATION_ATTEMPTS,
        AccountRegistration.next_attempt_at <= now,
        AccountRegistration.created_at > now - INVITATION_LIFETIME,
    )


def process_account_registrations(
    db_factory: DbFactory,
    provider: SupabaseAuthClient,
    stopping: Stopping,
) -> int:
    """Send the email of each waiting registration, without a lock during a provider call."""

    handled = 0
    seen: set[UUID] = set()
    for _ in range(_BATCH_LIMIT):
        if stopping():
            break
        with db_factory() as db:
            now = utc_now()
            row = _next_registration(
                db,
                seen,
                *_due_for_sending(now),
                order_by=(AccountRegistration.next_attempt_at, AccountRegistration.id),
            )
            if row is None:
                db.rollback()
                break
            existing = db.scalar(select(User).where(User.email == row.email))
            if existing is not None and (
                existing.is_deleted or existing.status != UserStatus.PENDING.value
            ):
                row.sent_at = utc_now()
                db.commit()
                handled += 1
                continue
            target_user_id = existing.id if existing is not None else row.id
            lease_until = now + LEASE_DURATION
            row.attempts += 1
            row.next_attempt_at = lease_until
            attempts = row.attempts
            reg_id, email, operation_id = row.id, row.email, row.provider_operation_id
            db.commit()

        try:
            clear_unfinished_accounts(db_factory, provider, email)
            created = create_registration_user(provider, email, target_user_id, operation_id)
            send_invitation_email(provider, email)
        except AddressInUse:
            _finish_sending(db_factory, reg_id, operation_id, lease_until, None)
            handled += 1
            continue
        except CompletionRunning:
            _defer_registration(db_factory, reg_id, operation_id, lease_until, attempts)
            continue
        except (SupabaseAuthUnavailable, InvalidProviderCredentials):
            _attention("registration_send_failed")
            _defer_registration(db_factory, reg_id, operation_id, lease_until, attempts)
            continue

        if _finish_sending(db_factory, reg_id, operation_id, lease_until, created.id):
            handled += 1
            continue
        try:  # a newer request replaced this one during the call
            provider.admin_delete_user(created.id)
        except (SupabaseAuthUnavailable, InvalidProviderCredentials):
            _attention("registration_orphan_cleanup_failed")
    return handled


def cleanup_expired_registrations(
    db_factory: DbFactory,
    provider: SupabaseAuthClient,
    stopping: Stopping,
) -> int:
    """Remove each registration whose link ended, with its sign-in account.

    A completion checks the same 24 hours under the lock of the row, so no completion can
    still finish after a row is found here.
    """

    removed = 0
    seen: set[UUID] = set()
    started = func.coalesce(AccountRegistration.sent_at, AccountRegistration.created_at)
    for _ in range(_BATCH_LIMIT):
        if stopping():
            break
        with db_factory() as db:
            row = _next_registration(db, seen, started <= utc_now() - INVITATION_LIFETIME)
            if row is None:
                db.rollback()
                break
            reg_id, email, operation_id = row.id, row.email, row.provider_operation_id
            db.rollback()

        try:
            clear_unfinished_accounts(db_factory, provider, email, operation_id=operation_id)
        except AddressInUse:
            pass
        except CompletionRunning:
            continue
        except (SupabaseAuthUnavailable, InvalidProviderCredentials):
            _attention("registration_cleanup_failed")
            continue

        with db_factory() as db:
            current = db.scalar(
                select(AccountRegistration)
                .where(
                    AccountRegistration.id == reg_id,
                    AccountRegistration.provider_operation_id == operation_id,
                )
                .execution_options(populate_existing=True)
                .with_for_update()
            )
            if current is None:
                db.rollback()
                continue
            db.delete(current)
            db.commit()
            removed += 1
    return removed


def run_round(
    db_factory: DbFactory,
    provider: SupabaseAuthClient,
    stopping: Stopping,
) -> int:
    """One round: due organization invitations first, then registrations and cleanup."""

    from app.systems.access.users.invitation_delivery import send_due_invitation_emails

    handled = 0
    for part, reason in (
        (send_due_invitation_emails, "invitation_delivery_poll_failed"),
        (process_account_registrations, "registration_delivery_poll_failed"),
        (cleanup_expired_registrations, "registration_cleanup_failed"),
    ):
        if stopping():
            break
        try:
            handled += part(db_factory, provider, stopping)
        except Exception:
            _attention(reason)
    return handled


@contextmanager
def only_sender(stop: threading.Event) -> Iterator[Callable[[], bool]]:
    """Let one API process at a time send the emails of the installation.

    Two rounds at once could replace the sign-in account that the other round just made. The
    lock belongs to the connection, not to a transaction: no transaction stays open during a
    provider call, and the lock ends when the process ends. A second process waits for the
    current round, so an email that it was woken for still leaves in time. Yields a check that
    is true while this process holds the lock; a round asks it before each email.
    """

    key = func.hashtextextended(_SENDER_LOCK, 0)
    with get_engine().connect() as connection:
        holder: int | None = None

        def still_held() -> bool:
            if holder is None:
                return False
            try:
                current = connection.scalar(select(func.pg_backend_pid()))
                connection.commit()
            except SQLAlchemyError:
                return False
            return current == holder

        try:
            for _ in range(_POLL_SECONDS):
                if connection.scalar(select(func.pg_try_advisory_lock(key))):
                    holder = connection.scalar(select(func.pg_backend_pid()))
                connection.commit()
                if holder is not None or stop.wait(1):
                    break
            yield still_held
            if still_held():
                connection.execute(select(func.pg_advisory_unlock(key)))
                connection.commit()
            elif holder is not None:
                connection.invalidate()
        except BaseException:
            connection.invalidate()  # ends the database session, and the lock with it
            raise


class AccountEmailsWorker:
    def __init__(self, settings: Settings) -> None:
        self._settings = settings
        self._stop = threading.Event()
        self._wake = threading.Event()
        self._thread: threading.Thread | None = None

    @property
    def running(self) -> bool:
        return self._thread is not None and self._thread.is_alive()

    def wake(self) -> None:
        self._wake.set()

    def _open_session(self) -> AuditSession:
        return AuditSession(bind=get_engine())

    def run_once(self) -> int:
        if self._settings.deployment_mode != "cloud":
            return 0
        values = environment_inputs(DOTENV_PATH)
        url = self._settings.database_url
        assert_provider_instance(values, database_url=url, expected_user="slateops_runtime")
        target = instance_target_for_process(url, "slateops_runtime", process=values)
        if target is not None:
            with self._open_session() as db:
                assert_instance_target(db.connection(), target, expected_user="slateops_runtime")
                db.rollback()
        with only_sender(self._stop) as held:
            if not held():
                return 0
            return run_round(
                self._open_session,
                get_supabase_auth_client(),
                lambda: self._stop.is_set() or not held(),
            )

    def start(self) -> None:
        if self._settings.deployment_mode != "cloud" or self._thread is not None:
            return
        self._stop.clear()
        self._wake.clear()
        thread = threading.Thread(target=self._run, name="slateops-account-emails", daemon=True)
        thread.start()
        self._thread = thread

    def stop(self) -> bool:
        self._stop.set()
        self._wake.set()
        if self._thread is not None:
            self._thread.join(timeout=_SHUTDOWN_SECONDS)
            if self._thread.is_alive():
                return False
        self._thread = None
        return True

    def _run(self) -> None:
        with _WAKE_LOCK:
            _WAKE_TARGETS.append(self.wake)
        try:
            while not self._stop.is_set():
                self._wake.clear()
                try:
                    self.run_once()
                except Exception:
                    log_event(
                        "operational_attention",
                        reason_code="account_emails_poll_failed",
                        upstream="supabase-auth",
                    )
                signals.beat("account_emails")
                if self._stop.is_set():
                    break
                self._wake.wait(_POLL_SECONDS)
        finally:
            with _WAKE_LOCK:
                if self.wake in _WAKE_TARGETS:
                    _WAKE_TARGETS.remove(self.wake)
