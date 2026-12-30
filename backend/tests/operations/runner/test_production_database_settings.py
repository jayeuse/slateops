"""Production PostgreSQL settings live in the production overlay only (plan step 4.1, K81 to K83).

Compose replaces a `command` list in an overlay; it does not append. So the overlay repeats the
base command and adds the six settings, and development keeps PostgreSQL's defaults. The four
memory settings are Compose variables, so a small server can lower them (cloud-one-server S1).
"""

from collections.abc import Mapping
from typing import Any

from tests.compose_support import filled_command, load_compose
from tests.repository import REPOSITORY_ROOT

SUPABASE = REPOSITORY_ROOT / "infra/supabase"
PRODUCTION_SETTINGS = [
    "-c", "shared_buffers=2GB",
    "-c", "effective_cache_size=8GB",
    "-c", "work_mem=16MB",
    "-c", "maintenance_work_mem=512MB",
    "-c", "random_page_cost=1.1",
    "-c", "effective_io_concurrency=200",
]


def _db(name: str, environment: Mapping[str, str] | None = None) -> dict[str, Any]:
    document = load_compose(SUPABASE / name)
    service: dict[str, Any] = document["services"]["db"]
    if "command" in service:
        service["command"] = filled_command(service["command"], environment)
    return service


def test_the_production_db_command_is_the_base_command_plus_six_settings_a41a() -> None:
    base = _db("compose.yaml")["command"]

    assert _db("compose.production.yaml").get("command") == base + PRODUCTION_SETTINGS
    assert "command" not in _db("compose.dev.yaml")


def test_a_small_server_can_lower_the_four_memory_settings() -> None:
    small = {
        "POSTGRES_SHARED_BUFFERS": "256MB",
        "POSTGRES_EFFECTIVE_CACHE_SIZE": "768MB",
        "POSTGRES_WORK_MEM": "4MB",
        "POSTGRES_MAINTENANCE_WORK_MEM": "64MB",
    }

    settings = _db("compose.production.yaml", small)["command"][-12:]

    assert settings == [
        "-c", "shared_buffers=256MB",
        "-c", "effective_cache_size=768MB",
        "-c", "work_mem=4MB",
        "-c", "maintenance_work_mem=64MB",
        "-c", "random_page_cost=1.1",
        "-c", "effective_io_concurrency=200",
    ]  # fmt: skip
