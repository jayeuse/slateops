"""Separate the single server admin account from all organizations."""

import json
import os
import sys
from collections.abc import Sequence
from pathlib import Path

if __package__ in {None, ""}:
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.common.normalization import normalize_email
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
from app.systems.server.separation import SeparationError, SeparationResult, separate_server_admin
from operations.install.joblog import RefusalParser, escape_controls, log_line


def _parser() -> RefusalParser:
    parser = RefusalParser(description=__doc__)
    parser.add_argument("--new-owner-email")
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--check", action="store_true", help="show what will happen; change nothing")
    mode.add_argument("--confirm", action="store_true", help="apply the separation")
    parser.add_argument(
        "--json",
        action="store_true",
        help="print one line of safe JSON for the cloud command",
    )
    return parser


def _json_output(level: str, payload: dict[str, object], log_code: str) -> None:
    log_line("separate_server_admin", level, log_code)
    print(json.dumps(payload, separators=(",", ":")))


def _print_result(result: SeparationResult, *, as_json: bool) -> None:
    admin_name = escape_controls(result.server_admin_username)
    owner_name = (
        escape_controls(result.new_owner_username)
        if result.new_owner_username is not None
        else None
    )
    safe_orgs = [escape_controls(name) for name in result.organizations]
    if as_json:
        if result.status == "already_separated":
            _json_output("info", {"result": "already_separated"}, "already_separated")
            return
        count_key = "active_sessions" if result.status == "ready" else "revoked_sessions"
        payload: dict[str, object] = {
            "result": result.status,
            "server_admin_username": admin_name,
            "new_owner_username": owner_name,
            "organizations": safe_orgs,
            "transferred_organizations": result.transferred_organizations,
            "removed_memberships": result.removed_memberships,
            count_key: result.revoked_sessions,
        }
        _json_output("info", payload, result.status)
        return
    if result.status == "already_separated":
        print(f"Already separated. Server admin: {admin_name}.")
        return
    orgs = ", ".join(safe_orgs) if safe_orgs else "none"
    if result.status == "ready":
        print(f"Server admin: {admin_name}")
        print(f"New owner: {owner_name}")
        print(f"Organizations: {orgs}")
        print(
            f"Transfers: {result.transferred_organizations}, "
            f"memberships removed: {result.removed_memberships}, "
            f"active sessions ended: {result.revoked_sessions}"
        )
        print("Check only: no changes were made.")
        return
    print("Separated server admin.")
    print(f"Server admin: {admin_name}")
    print(f"New owner: {owner_name}")
    print(f"Organizations: {orgs}")
    print(
        f"Transfers: {result.transferred_organizations}, "
        f"memberships removed: {result.removed_memberships}, "
        f"sessions ended: {result.revoked_sessions}"
    )


def main(argv: Sequence[str] | None = None) -> None:
    parser = _parser()
    arguments = sys.argv[1:] if argv is None else list(argv)
    parser.refuse = "--json" in arguments
    try:
        args = parser.parse_args(arguments)
        raw_email = (
            args.new_owner_email
            if args.new_owner_email is not None
            else os.environ.get("NEW_OWNER_EMAIL")
        )
        if raw_email is None:
            raise ValueError("missing new owner email")
        new_owner_email = normalize_email(raw_email)
    except ValueError:
        if "--json" in arguments:
            _json_output("error", {"code": "invalid_input"}, "invalid_input")
            raise SystemExit(2) from None
        raise SystemExit("The new owner email is invalid (invalid_input)") from None

    try:
        settings = get_settings()
        target = instance_target_for_process(settings.database_url, "slateops_runtime")
        if target is not None:
            assert_database_url(settings.database_url, target, expected_user="slateops_runtime")
            with get_engine().connect() as connection:
                assert_instance_target(connection, target, expected_user="slateops_runtime")
        assert_provider_instance(
            environment_inputs(DOTENV_PATH),
            database_url=settings.database_url,
            expected_user="slateops_runtime",
        )
        with AuditSession(get_engine()) as db:
            try:
                result = separate_server_admin(
                    db, new_owner_email=new_owner_email, check=bool(args.check)
                )
            except Exception:
                db.rollback()
                raise
    except SeparationError as error:
        if args.json:
            _json_output("error", {"code": error.code}, error.code)
            raise SystemExit(2) from None
        raise SystemExit(f"{error.message} ({error.code})") from None
    except Exception:
        if args.json:
            _json_output("error", {"code": "separation_failed"}, "separation_failed")
            raise SystemExit(3) from None
        raise SystemExit("Server admin separation failed") from None

    _print_result(result, as_json=bool(args.json))


if __name__ == "__main__":
    main()
