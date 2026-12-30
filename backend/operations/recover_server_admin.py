"""Recover the cloud server admin account from an elevated local console."""

import argparse
import sys
from pathlib import Path

if __package__ in {None, ""}:
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.core.config import get_settings
from app.core.config.environment import environment_inputs
from app.core.config.instance import (
    assert_database_url,
    assert_instance_target,
    instance_target_for_process,
)
from app.core.config.provider_instance import assert_provider_instance
from app.core.config.settings import DOTENV_PATH
from app.core.database import model_registry  # noqa: F401
from app.core.database.session import AuditSession, get_engine
from app.systems.access.identity.server_admin_recovery import (
    ServerAdminRecoveryError,
    recover_server_admin,
)
from operations.recover_local_admin import is_elevated


def main(argv: list[str] | None = None) -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.parse_args(argv)
    try:
        if not is_elevated():
            raise ServerAdminRecoveryError("An elevated local console is required")
        settings = get_settings()
        target = instance_target_for_process(settings.database_url, "slateops_runtime")
        if target is None:
            raise ServerAdminRecoveryError("Instance attestation is required")
        assert_database_url(settings.database_url, target, expected_user="slateops_runtime")
        with get_engine().connect() as connection:
            assert_instance_target(connection, target, expected_user="slateops_runtime")
        assert_provider_instance(
            environment_inputs(DOTENV_PATH),
            database_url=settings.database_url,
            expected_user="slateops_runtime",
        )
        with AuditSession(get_engine()) as db:
            result = recover_server_admin(db, local_invocation=True, elevated=True)
    except ServerAdminRecoveryError as error:
        if error.sessions_revoked is False:
            raise SystemExit("Server admin recovery was refused") from None
        states = {True: "true", False: "false", None: "unknown"}
        raise SystemExit(
            "Server admin recovery incomplete; "
            f"sessions_revoked={states[error.sessions_revoked]} "
            f"provider_factors_cleared={states[error.provider_factors_cleared]} "
            f"recovery_email_requested={states[error.recovery_email_requested]}. "
            "Rerun this command after resolving the failure."
        ) from None
    except Exception:
        raise SystemExit("Server admin recovery failed") from None
    print(
        f"user_id={result.user_id} sessions_revoked=true "
        "provider_factors_cleared=true recovery_email_requested=true"
    )
    print(
        "Complete the emailed recovery link to choose a new password, "
        "then enroll a two-step device."
    )


if __name__ == "__main__":
    main()
