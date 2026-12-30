"""Unit tests for the cloud start guard (docs/specs/cloud-permissions.md PC-13)."""

import asyncio
from types import SimpleNamespace
from unittest.mock import MagicMock

import pytest
from fastapi import FastAPI
from uuid6 import uuid7

import app.main as main
from app.systems.server import startup


def test_on_premise_skips_database_query(monkeypatch: pytest.MonkeyPatch) -> None:
    # Catches blocking or querying on-premise startup where shared ownership is expected.
    monkeypatch.setattr(
        startup, "get_settings", lambda: SimpleNamespace(deployment_mode="on_premise")
    )
    engine = MagicMock()

    startup.require_separated_server_admin(engine)

    engine.connect.assert_not_called()


def test_cloud_allows_start_when_operator_owns_no_organization(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Catches refusing a separated cloud server from starting.
    monkeypatch.setattr(startup, "get_settings", lambda: SimpleNamespace(deployment_mode="cloud"))
    connection = MagicMock()
    connection.__enter__.return_value = connection
    connection.scalar.return_value = None
    engine = MagicMock()
    engine.connect.return_value = connection

    startup.require_separated_server_admin(engine)

    connection.scalar.assert_called_once()


def test_cloud_stops_start_and_names_separate_command_when_operator_owns_org(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Catches starting cloud mode while the server admin still owns an organization (S-4).
    monkeypatch.setattr(startup, "get_settings", lambda: SimpleNamespace(deployment_mode="cloud"))
    connection = MagicMock()
    connection.__enter__.return_value = connection
    connection.scalar.return_value = uuid7()
    engine = MagicMock()
    engine.connect.return_value = connection

    with pytest.raises(startup.ServerAdminNotSeparatedError, match="sudo slateops-cloud separate"):
        startup.require_separated_server_admin(engine)

    connection.scalar.assert_called_once()


def test_the_app_starts_no_worker_when_the_guard_refuses(monkeypatch: pytest.MonkeyPatch) -> None:
    def refuse(_engine: object) -> None:
        raise startup.ServerAdminNotSeparatedError("not separated")

    monkeypatch.setattr(main, "configure_observability_logging", lambda: None)
    monkeypatch.setattr(main, "instance_target_for_process", lambda *_args: None)
    monkeypatch.setattr(main, "require_separated_server_admin", refuse)
    application = FastAPI()
    application.state.events_listener = MagicMock()

    async def start() -> None:
        async with main.application_lifespan(application):
            pass

    with pytest.raises(startup.ServerAdminNotSeparatedError):
        asyncio.run(start())
    application.state.events_listener.start.assert_not_called()
