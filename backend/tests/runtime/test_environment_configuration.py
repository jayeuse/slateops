import json
from pathlib import Path
from unittest.mock import Mock

import pytest
from pydantic import ValidationError

import app.core.config.settings as settings_module
from app.core.config import (
    ConfigurationError,
    Settings,
    get_admin_settings,
    get_migration_settings,
    get_provision_settings,
    read_environment,
)
from app.core.config.environment import (
    environment_inputs,
    realtime_publisher_port,
    with_realtime_publisher,
)
from tests.config_support import settings_environment, settings_values


def test_dotenv_reader_uses_one_file_for_expansion(tmp_path: Path) -> None:
    environment = tmp_path / ".env"
    environment.write_text("ROOT=/srv/slateops\nLOG_DIR=${ROOT}/logs\n", encoding="utf-8")

    assert read_environment(environment) == {
        "ROOT": "/srv/slateops",
        "LOG_DIR": "/srv/slateops/logs",
    }
    values = environment_inputs(environment, process={"LOG_DIR": "/mounted/logs"})
    assert values["LOG_DIR"] == "/srv/slateops/logs"
    assert environment_inputs(
        tmp_path / "not-read.env",
        process={"SLATEOPS_ENV_SOURCE": "process", "LOG_DIR": "/injected/logs"},
    ) == {"SLATEOPS_ENV_SOURCE": "process", "LOG_DIR": "/injected/logs"}


@pytest.mark.parametrize(
    "contents",
    [
        "DATABASE_URL=first\nDATABASE_URL=second\n",
        "DATABASE_URL=${MISSING_URL}\n",
        "DATABASE_URL=${MIGRATION_DATABASE_URL}\nMIGRATION_DATABASE_URL=${DATABASE_URL}\n",
        "DATABASE_URL\n",
        "DATABASE_URL=${MISSING_URL:-fallback}\n",
        'DATABASE_URL="unterminated-private-value\n',
    ],
)
def test_dotenv_reader_rejects_ambiguous_or_external_resolution(
    tmp_path: Path, contents: str
) -> None:
    environment = tmp_path / ".env"
    environment.write_text(contents, encoding="utf-8")

    with pytest.raises(ConfigurationError) as error:
        read_environment(environment)

    assert "first" not in str(error.value)
    assert "second" not in str(error.value)
    assert "fallback" not in str(error.value)
    assert "unterminated-private-value" not in str(error.value)


def test_dotenv_reader_rejects_unreadable_and_unsupported_source_selector(tmp_path: Path) -> None:
    with pytest.raises(ConfigurationError, match="unavailable"):
        read_environment(tmp_path / "missing.env")
    with pytest.raises(ConfigurationError, match="SLATEOPS_ENV_SOURCE"):
        environment_inputs(tmp_path / "missing.env", process={"SLATEOPS_ENV_SOURCE": "shell"})


def test_operation_loaders_read_canonical_values_and_report_missing_names(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    environment = tmp_path / ".env"
    environment.write_text(
        "ADMIN_EMAIL=admin@example.test\nADMIN_USERNAME=admin\n"
        "ENVIRONMENT=test\nDATABASE_URL=postgresql+psycopg://slateops_runtime:pass@127.0.0.1/db\n"
        "MIGRATION_DATABASE_URL=postgresql+psycopg://slateops_owner:pass@127.0.0.1/db\n"
        "DATABASE_BOOTSTRAP_URL=postgresql+psycopg://postgres:pass@127.0.0.1/db\n",
        encoding="utf-8",
    )
    monkeypatch.setattr(settings_module, "DOTENV_PATH", environment)
    monkeypatch.delenv("SLATEOPS_ENV_SOURCE", raising=False)

    assert get_admin_settings().admin_username == "admin"
    assert get_provision_settings().environment == "test"

    environment.write_text("ADMIN_EMAIL=admin@example.test\n", encoding="utf-8")
    with pytest.raises(ConfigurationError) as error:
        get_admin_settings()
    assert str(error.value) == "Invalid configuration: ADMIN_USERNAME"


def test_settings_rejects_blank_and_malformed_canonical_values() -> None:
    values = settings_values(
        publication_signing_key=" ",
        backend_port="not-a-port",
        log_dir="relative-logs",
        public_origin="not-a-url",
        database_url="postgresql://test:test-password@127.0.0.1/test",
        lifecycle_purge_enabled="yes",
    )

    with pytest.raises(ValidationError) as error:
        Settings(**values, _env_file=None)

    rendered = str(error.value)
    assert "publication_signing_key" in rendered
    assert "backend_port" in rendered
    assert "log_dir" in rendered
    assert "public_origin" in rendered
    assert "database_url" in rendered
    assert "lifecycle_purge_enabled" in rendered
    assert "not-a-port" not in rendered
    assert "invalid-origin-list" not in rendered


def test_settings_rejects_the_removed_cors_origins_runtime_setting() -> None:
    with pytest.raises(ValidationError, match="CORS_ORIGINS is no longer supported"):
        Settings(**settings_values(CORS_ORIGINS='["https://legacy.example.test"]'), _env_file=None)


def test_settings_rejects_an_undersized_publication_signing_key() -> None:
    with pytest.raises(ValidationError) as error:
        Settings(**settings_values(publication_signing_key="too-short"), _env_file=None)

    assert "publication_signing_key" in str(error.value)


@pytest.mark.parametrize(
    "mutation",
    [
        pytest.param(
            lambda jwk: {key: value for key, value in jwk.items() if key != "d"}, id="public-only"
        ),
        pytest.param(
            lambda jwk: {key: value for key, value in jwk.items() if key != "kid"}, id="no-key-id"
        ),
        pytest.param(lambda jwk: {**jwk, "crv": "P-384"}, id="wrong-curve"),
        pytest.param(lambda jwk: {"kty": "oct", "k": "c2VjcmV0", "kid": "x"}, id="symmetric"),
    ],
)
def test_settings_require_a_private_es256_realtime_key(mutation) -> None:
    jwk = json.loads(settings_values()["realtime_token_signing_key"])
    rejected = json.dumps(mutation(jwk))

    with pytest.raises(ValidationError) as error:
        Settings(**settings_values(realtime_token_signing_key=rejected), _env_file=None)

    assert "realtime_token_signing_key" in str(error.value)
    assert rejected not in str(error.value)


@pytest.mark.parametrize("concurrency", [1, 2])
def test_settings_reserve_capacity_for_connection_admission_sse_and_http(
    concurrency: int,
) -> None:
    with pytest.raises(ValidationError) as error:
        Settings(**settings_values(server_max_concurrency=concurrency), _env_file=None)

    assert "server_max_concurrency" in str(error.value)


@pytest.mark.parametrize("lanes", [0, 17])
def test_settings_bound_the_automation_worker_threads(lanes: int) -> None:
    # Zero threads would never run an automation; many would drain the API pool.
    with pytest.raises(ValidationError) as error:
        Settings(**settings_values(automation_workers=lanes), _env_file=None)

    assert "automation_workers" in str(error.value)


@pytest.mark.parametrize("workers", [0, 9])
def test_settings_bound_the_api_worker_processes(workers: int) -> None:
    # Zero would serve nothing; each process adds a full database pool and its threads.
    with pytest.raises(ValidationError) as error:
        Settings(**settings_values(api_workers=workers), _env_file=None)

    assert "api_workers" in str(error.value)


def test_settings_accepts_the_minimum_sse_safe_concurrency() -> None:
    settings = Settings(**settings_values(server_max_concurrency=3), _env_file=None)

    assert settings.server_max_concurrency == 3


def test_missing_local_admin_values_cannot_be_filled_from_the_shell(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    environment = tmp_path / ".env"
    environment.write_text("ADMIN_EMAIL=local@example.test\n", encoding="utf-8")
    monkeypatch.setattr(settings_module, "DOTENV_PATH", environment)
    monkeypatch.delenv("SLATEOPS_ENV_SOURCE", raising=False)
    monkeypatch.setenv("ADMIN_USERNAME", "stale-user")
    monkeypatch.setenv("ADMIN_PASSWORD", "stale-private-password")

    with pytest.raises(ConfigurationError) as error:
        get_admin_settings()

    assert str(error.value) == "Invalid configuration: ADMIN_USERNAME"


def test_migration_requires_its_owner_url_without_runtime_fallback(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    environment = tmp_path / ".env"
    environment.write_text(
        "DATABASE_URL=postgresql://runtime:private@127.0.0.1/db\n", encoding="utf-8"
    )
    monkeypatch.setattr(settings_module, "DOTENV_PATH", environment)
    monkeypatch.delenv("MIGRATION_DATABASE_URL", raising=False)
    monkeypatch.delenv("SLATEOPS_ENV_SOURCE", raising=False)

    with pytest.raises(ConfigurationError) as error:
        get_migration_settings()

    assert str(error.value) == "Invalid configuration: MIGRATION_DATABASE_URL"
    assert "private" not in str(error.value)


def test_module_entrypoint_passes_each_server_option_explicitly(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from app import __main__ as entrypoint

    settings = Settings(**settings_values(api_workers=3), _env_file=None)
    run = Mock()
    monkeypatch.setattr(entrypoint, "get_settings", lambda: settings)
    monkeypatch.setattr(entrypoint.uvicorn, "run", run)

    entrypoint.main([])

    run.assert_called_once_with(
        "app.main:app",
        host="127.0.0.1",
        port=8000,
        workers=3,
        limit_concurrency=32,
        timeout_keep_alive=5,
        reload=False,
        access_log=False,
        forwarded_allow_ips=[],
    )


@pytest.mark.parametrize(
    ("configured", "expected"),
    [
        pytest.param("1.2.3", "1.2.3", id="release-build-argument"),
        pytest.param(None, "0.0.0+dev", id="local-run-default"),
    ],
)
def test_application_version_comes_from_slateops_version(
    monkeypatch: pytest.MonkeyPatch, configured: str | None, expected: str
) -> None:
    # W1-1, W1-2: GET /api/version reports the app version that create_app() sets.
    from app.core.config import get_settings
    from app.main import create_app

    if configured is None:
        monkeypatch.delenv("SLATEOPS_VERSION", raising=False)
    else:
        monkeypatch.setenv("SLATEOPS_VERSION", configured)
    get_settings.cache_clear()
    try:
        assert create_app().version == expected
    finally:
        get_settings.cache_clear()


def test_load_projects_the_development_realtime_publisher(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # A development load derives the loopback publisher URL when the file omits it.
    values = settings_environment()
    values.pop("REALTIME_PUBLISH_URL")
    values.update(
        ENVIRONMENT="development",
        PUBLIC_ORIGIN="http://127.0.0.1:3000",
        SUPABASE_API_PORT="58000",
        SUPABASE_DB_PORT="54322",
        SUPABASE_MAIL_PORT="54324",
        GATEWAY_PORT="8000",
        FRONTEND_DEV_PORT="3000",
        BACKEND_PORT="8001",
    )
    monkeypatch.setattr(settings_module, "environment_inputs", lambda path: dict(values))

    loaded = settings_module._load(Settings)

    assert loaded.realtime_publish_url == ("http://127.0.0.1:58100/realtime/v1/api/broadcast")


def test_load_does_not_project_the_publisher_for_operation_settings(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Only Settings gets the publisher projection; a migration load never needs it.
    values = {
        "ENVIRONMENT": "development",
        "MIGRATION_DATABASE_URL": "postgresql+psycopg://owner:pass@127.0.0.1/db",
    }
    monkeypatch.setattr(settings_module, "environment_inputs", lambda path: dict(values))

    loaded = settings_module._load(settings_module.MigrationSettings)

    assert loaded.migration_database_url == "postgresql+psycopg://owner:pass@127.0.0.1/db"


def test_load_reports_environment_when_no_field_is_named(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(
        settings_module,
        "environment_inputs",
        lambda path: {"CORS_ORIGINS": "https://example.test"},
    )

    with pytest.raises(ConfigurationError) as error:
        settings_module._load(Settings)

    assert str(error.value) == "Invalid configuration: environment"


def test_load_joins_every_invalid_name(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(settings_module, "environment_inputs", lambda path: {})

    with pytest.raises(ConfigurationError) as error:
        settings_module._load(settings_module.AdminSettings)

    assert str(error.value) == "Invalid configuration: ADMIN_EMAIL, ADMIN_USERNAME"


def _development_inputs(**overrides: str) -> dict[str, str]:
    values = {
        "ENVIRONMENT": "development",
        "SUPABASE_URL": "http://127.0.0.1:58000",
        "SUPABASE_API_PORT": "58000",
        "SUPABASE_DB_PORT": "54322",
        "SUPABASE_MAIL_PORT": "54324",
        "GATEWAY_PORT": "8000",
        "FRONTEND_DEV_PORT": "3000",
        "BACKEND_PORT": "8001",
        "SMTP_PORT": "1025",
    }
    values.update(overrides)
    return values


def test_development_publisher_projects_the_owned_loopback_port() -> None:
    values = _development_inputs()

    projected = with_realtime_publisher(values)

    assert projected["REALTIME_PUBLISH_URL"] == ("http://127.0.0.1:58100/realtime/v1/api/broadcast")
    assert "REALTIME_PUBLISH_URL" not in values


def test_development_publisher_accepts_each_owned_loopback_name() -> None:
    for host in ("127.0.0.1", "localhost"):
        values = _development_inputs(
            REALTIME_PUBLISH_URL=f"http://{host}:58100/realtime/v1/api/broadcast"
        )
        assert (
            with_realtime_publisher(values)["REALTIME_PUBLISH_URL"]
            == (values["REALTIME_PUBLISH_URL"])
        )


@pytest.mark.parametrize(
    "url",
    [
        "http://10.0.0.5:58100/realtime/v1/api/broadcast",
        "http://127.0.0.1:9999/realtime/v1/api/broadcast",
        "http://127.0.0.1:99999/realtime/v1/api/broadcast",
    ],
    ids=["foreign-host", "wrong-port", "invalid-port"],
)
def test_development_publisher_rejects_a_foreign_binding(url: str) -> None:
    values = _development_inputs(REALTIME_PUBLISH_URL=url)

    with pytest.raises(ConfigurationError) as error:
        with_realtime_publisher(values)

    assert str(error.value) == (
        "Development REALTIME_PUBLISH_URL must target the owned loopback publisher"
    )


def test_production_publisher_defaults_to_the_gateway() -> None:
    assert with_realtime_publisher({"ENVIRONMENT": "production"}) == {
        "ENVIRONMENT": "production",
        "REALTIME_PUBLISH_URL": "http://api-gw:8001/realtime/v1/api/broadcast",
    }


def test_other_environments_are_returned_unchanged() -> None:
    assert with_realtime_publisher({"ENVIRONMENT": "test"}) == {"ENVIRONMENT": "test"}


@pytest.mark.parametrize(
    ("values", "expected"),
    [
        pytest.param({"SUPABASE_API_PORT": "58000"}, 58100, id="api-port"),
        pytest.param({"SUPABASE_URL": "http://127.0.0.1:58000"}, 58100, id="url-port"),
        pytest.param(
            {"SUPABASE_API_PORT": "58000", "SUPABASE_REALTIME_PUBLISH_PORT": "59000"},
            59000,
            id="explicit-publisher",
        ),
        pytest.param(
            {
                "SUPABASE_URL": "http://127.0.0.1:58000",
                "SUPABASE_REALTIME_PUBLISH_PORT": "58200",
            },
            58200,
            id="explicit-from-url",
        ),
        pytest.param(
            {
                "SUPABASE_API_PORT": "58000",
                "SUPABASE_DB_PORT": "54322",
                "POSTGRES_PORT": "5432",
                "SUPABASE_MAIL_PORT": "54324",
                "SMTP_PORT": "1025",
                "GATEWAY_PORT": "8000",
                "FRONTEND_DEV_PORT": "3000",
                "BACKEND_PORT": "8001",
            },
            58100,
            id="occupied-and-distinct",
        ),
        pytest.param({"SUPABASE_API_PORT": "1"}, 101, id="lowest-api-port"),
        pytest.param(
            {"SUPABASE_API_PORT": "65535", "SUPABASE_REALTIME_PUBLISH_PORT": "58000"},
            58000,
            id="highest-api-port",
        ),
        pytest.param(
            {"SUPABASE_API_PORT": "58000", "SUPABASE_REALTIME_PUBLISH_PORT": "1"},
            1,
            id="lowest-publisher-port",
        ),
        pytest.param(
            {"SUPABASE_API_PORT": "58000", "SUPABASE_REALTIME_PUBLISH_PORT": "65535"},
            65535,
            id="highest-publisher-port",
        ),
    ],
)
def test_realtime_publisher_port_selects_a_distinct_port(
    values: dict[str, str], expected: int
) -> None:
    assert realtime_publisher_port(values) == expected


@pytest.mark.parametrize(
    "values",
    [
        pytest.param({"SUPABASE_API_PORT": "58a00"}, id="api-port-not-numeric"),
        pytest.param(
            {
                "SUPABASE_URL": "http://127.0.0.1:58000",
                "SUPABASE_REALTIME_PUBLISH_PORT": "59a00",
            },
            id="publisher-not-numeric",
        ),
        pytest.param({"SUPABASE_API_PORT": "0"}, id="api-port-zero"),
        pytest.param({"SUPABASE_API_PORT": "65536"}, id="api-port-too-large"),
        pytest.param({"SUPABASE_URL": "http://127.0.0.1"}, id="url-without-port"),
        pytest.param(
            {"SUPABASE_API_PORT": "58000", "SUPABASE_REALTIME_PUBLISH_PORT": "70000"},
            id="publisher-too-large",
        ),
        pytest.param(
            {"SUPABASE_API_PORT": "65536", "SUPABASE_REALTIME_PUBLISH_PORT": "58000"},
            id="api-port-above-the-range",
        ),
        pytest.param(
            {"SUPABASE_API_PORT": "58000", "SUPABASE_REALTIME_PUBLISH_PORT": "65536"},
            id="publisher-port-above-the-range",
        ),
        pytest.param(
            {"SUPABASE_API_PORT": "58000", "SUPABASE_REALTIME_PUBLISH_PORT": "58000"},
            id="publisher-is-api",
        ),
        pytest.param(
            {
                "SUPABASE_API_PORT": "58000",
                "SUPABASE_REALTIME_PUBLISH_PORT": "58100",
                "SUPABASE_DB_PORT": "58100",
            },
            id="publisher-is-db",
        ),
        pytest.param(
            {
                "SUPABASE_API_PORT": "58000",
                "SUPABASE_REALTIME_PUBLISH_PORT": "58100",
                "POSTGRES_PORT": "58100",
            },
            id="publisher-is-postgres",
        ),
        pytest.param(
            {
                "SUPABASE_API_PORT": "58000",
                "SUPABASE_REALTIME_PUBLISH_PORT": "58100",
                "SUPABASE_MAIL_PORT": "58100",
            },
            id="publisher-is-mail",
        ),
        pytest.param(
            {
                "SUPABASE_API_PORT": "58000",
                "SUPABASE_REALTIME_PUBLISH_PORT": "58100",
                "SMTP_PORT": "58100",
            },
            id="publisher-is-smtp",
        ),
        pytest.param(
            {
                "SUPABASE_API_PORT": "58000",
                "SUPABASE_REALTIME_PUBLISH_PORT": "58100",
                "GATEWAY_PORT": "58100",
            },
            id="publisher-is-gateway",
        ),
        pytest.param(
            {
                "SUPABASE_API_PORT": "58000",
                "SUPABASE_REALTIME_PUBLISH_PORT": "58100",
                "FRONTEND_DEV_PORT": "58100",
            },
            id="publisher-is-frontend",
        ),
        pytest.param(
            {
                "SUPABASE_API_PORT": "58000",
                "SUPABASE_REALTIME_PUBLISH_PORT": "58100",
                "BACKEND_PORT": "58100",
            },
            id="publisher-is-backend",
        ),
    ],
)
def test_realtime_publisher_port_rejects_an_invalid_or_shared_port(
    values: dict[str, str],
) -> None:
    with pytest.raises(ConfigurationError) as error:
        realtime_publisher_port(values)

    assert str(error.value) == "SUPABASE_REALTIME_PUBLISH_PORT must be a valid distinct port"


def test_dotenv_reader_skips_comments_and_blank_lines(tmp_path: Path) -> None:
    environment = tmp_path / ".env"
    environment.write_text("# a comment\nROOT=/srv\n\nLOG_DIR=${ROOT}/logs\n", encoding="utf-8")

    assert read_environment(environment) == {"ROOT": "/srv", "LOG_DIR": "/srv/logs"}


def test_dotenv_errors_name_the_exact_problem(tmp_path: Path) -> None:
    cases = (
        ("missing.env", None, "Environment file is unavailable"),
        (
            "malformed.env",
            'DATABASE_URL="unterminated\n',
            ("Environment file contains a malformed binding"),
        ),
        ("empty.env", "DATABASE_URL\n", "DATABASE_URL requires an explicit value"),
        (
            "duplicate.env",
            "DATABASE_URL=first\nDATABASE_URL=second\n",
            "Environment file defines DATABASE_URL more than once",
        ),
        (
            "unsupported.env",
            "DATABASE_URL=${MISSING_URL:-fallback}\n",
            "DATABASE_URL contains an unsupported environment reference",
        ),
        (
            "absent.env",
            "DATABASE_URL=${MISSING_URL}\n",
            "DATABASE_URL references missing MISSING_URL",
        ),
        (
            "cycle.env",
            "DATABASE_URL=${MIGRATION_DATABASE_URL}\nMIGRATION_DATABASE_URL=${DATABASE_URL}\n",
            "Environment reference cycle includes DATABASE_URL",
        ),
    )
    for name, contents, message in cases:
        path = tmp_path / name
        if contents is not None:
            path.write_text(contents, encoding="utf-8")
        with pytest.raises(ConfigurationError) as error:
            read_environment(path)
        assert str(error.value) == message

    with pytest.raises(ConfigurationError) as error:
        environment_inputs(tmp_path / "not-read.env", process={"SLATEOPS_ENV_SOURCE": "shell"})
    assert str(error.value) == "SLATEOPS_ENV_SOURCE must be process when set"
