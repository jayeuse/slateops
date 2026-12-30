"""Remove sign-in accounts of an address that no finished local account uses (cloud only).

Only the account-email worker calls this, and only one process of the installation sends at a
time (``only_sender`` in ``worker.py``), so two parts never replace the account of one address
at the same time. The caller first ends or renews the registration of the address, so an older
link completes nothing. A completion locks the local account until it commits; this code unbinds
the account under the same lock before the sign-in service deletes it. So a completion either
finishes first and keeps its account, or finds nothing to complete.
"""

from collections.abc import Callable
from datetime import timedelta
from uuid import UUID

from sqlalchemy import select

from app.core.base_model import utc_now
from app.core.database.session import AuditSession
from app.core.integrations.supabase_admin_accounts import find_users_by_email
from app.core.integrations.supabase_auth import ProviderUserNotFound, SupabaseAuthClient
from app.systems.access.users.models import User, UserStatus

# A person who confirmed the address this recently can still be setting the password.
COMPLETION_TIME = timedelta(minutes=5)


class AddressInUse(Exception):
    """A finished local account uses the sign-in account of this address."""


class CompletionRunning(Exception):
    """The address was confirmed moments ago; try again later."""


def _unbind(db_factory: Callable[[], AuditSession], provider_id: UUID) -> None:
    with db_factory() as db:
        holder = db.scalar(
            select(User)
            .where(User.supabase_user_id == provider_id)
            .execution_options(populate_existing=True)
            .with_for_update(of=User)
        )
        if holder is None:
            db.rollback()
            return
        if holder.is_deleted or holder.status != UserStatus.PENDING.value:
            db.rollback()
            raise AddressInUse
        holder.supabase_user_id = None
        db.commit()


def clear_unfinished_accounts(
    db_factory: Callable[[], AuditSession],
    provider: SupabaseAuthClient,
    email: str,
    *,
    operation_id: UUID | None = None,
) -> None:
    """Delete the unfinished sign-in accounts of ``email``, or only those of one operation."""

    for account in find_users_by_email(provider, email):
        marker = account.app_metadata.get("slateops_invitation_operation_id")
        if operation_id is not None and marker != str(operation_id):
            continue
        confirmed_at = account.email_confirmed_at
        if confirmed_at is not None and confirmed_at > utc_now() - COMPLETION_TIME:
            raise CompletionRunning
        _unbind(db_factory, account.id)
        try:
            provider.admin_delete_user(account.id)
        except ProviderUserNotFound:
            continue
