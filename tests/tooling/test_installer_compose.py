"""The installer Compose overlay (TASK-0086 AC-O1; space-cut and W2 carries in TASK-0083).

The files are read as data, with Compose's merge tags kept as markers; the release job
``install-proof`` proves the merged file with Compose itself (``config --quiet``, health).
"""

from __future__ import annotations

import importlib
import re
import sys
import unittest
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import yaml

ROOT = Path(__file__).resolve().parents[2]
SUPABASE = ROOT / "infra" / "supabase"
sys.path.insert(0, str(ROOT / "packaging"))
compose = importlib.import_module("engine.compose")  # the engine package is under packaging/


@dataclass(frozen=True)
class Reset:
    """``!reset``: the attribute is removed from the merged file."""


@dataclass(frozen=True)
class Override:
    """``!override``: the value replaces the base value instead of merging with it."""

    value: Any


class ComposeLoader(yaml.SafeLoader):
    pass


ComposeLoader.add_constructor("!reset", lambda loader, node: Reset())
ComposeLoader.add_constructor(
    "!override",
    lambda loader, node: Override(
        loader.construct_sequence(node, deep=True)
        if isinstance(node, yaml.SequenceNode)
        else loader.construct_mapping(node, deep=True)
    ),
)


def load(name: str) -> dict[str, Any]:
    loader = ComposeLoader((SUPABASE / name).read_text())
    try:
        data = loader.get_single_data()
    finally:
        loader.dispose()
    assert isinstance(data, dict)
    return data


def merged() -> dict[str, dict[str, Any]]:
    """The service attributes this test needs, merged as Compose merges them."""
    services: dict[str, dict[str, Any]] = {}
    for name in compose.FILES:
        for service, attributes in (load(name).get("services") or {}).items():
            target = services.setdefault(service, {})
            for key, value in attributes.items():
                if isinstance(value, Reset):
                    target.pop(key, None)
                elif isinstance(value, Override):
                    target[key] = value.value
                elif isinstance(value, dict) and isinstance(target.get(key), dict):
                    target[key] = {
                        name: item
                        for name, item in {**target[key], **value}.items()
                        if not isinstance(item, Reset)
                    }
                elif isinstance(value, list) and isinstance(target.get(key), list):
                    target[key] = [*target[key], *value]  # Compose merges sequences
                else:
                    target[key] = value
    return services


class InstallerOverlayTests(unittest.TestCase):
    def setUp(self) -> None:
        self.services = merged()
        self.started = (*compose.PROVIDER_SERVICES, *compose.APP_SERVICES)

    def test_ac_o1_customer_installs_start_exactly_the_customer_services(self) -> None:
        self.assertEqual(
            set(self.started), {"db", "auth", "storage", "realtime", "api-gw", "api", "caddy"}
        )
        for name in ("studio", "meta", "imgproxy"):
            with self.subTest(service=name):
                self.assertEqual(self.services[name]["profiles"], ["operator-tools"])
        for name in self.started:
            with self.subTest(service=name):
                self.assertNotIn("profiles", self.services[name])

    def test_ac_o1_every_dependency_of_a_started_service_is_started_or_a_one_shot(self) -> None:
        allowed = {*self.started, "provider-volume-init"}
        for name in self.started:
            with self.subTest(service=name):
                dependencies = set(self.services[name].get("depends_on") or {})
                self.assertLessEqual(dependencies, allowed)
        self.assertEqual(
            self.services["storage"]["depends_on"]["provider-volume-init"],
            {"condition": "service_completed_successfully"},
        )

    def test_ac_o1_storage_runs_without_image_transformation(self) -> None:
        storage = self.services["storage"]

        self.assertEqual(storage["environment"]["ENABLE_IMAGE_TRANSFORMATION"], "false")
        self.assertNotIn("imgproxy", storage["depends_on"])
        # Architect 3: no setting names a service that customer installs never start.
        self.assertNotIn("IMGPROXY_URL", storage["environment"])

    def test_ac_o1_only_caddy_publishes_a_port(self) -> None:
        published = {name for name in self.started if self.services[name].get("ports")}

        self.assertEqual(published, {"caddy"})

    def test_s86_2_the_gateway_joins_only_the_networks_it_serves(self) -> None:
        # gateway-host exists only for the loopback publication that customer installs drop,
        # and studio-ingress only for Studio; Envoy needs no outbound network.
        self.assertEqual(self.services["api-gw"]["networks"], ["provider", "realtime-ingress"])

    def test_ac_o1_our_images_are_never_pulled_or_built(self) -> None:
        for name in compose.APP_SERVICES:
            with self.subTest(service=name):
                self.assertEqual(self.services[name]["pull_policy"], "never")
                self.assertNotIn("build", self.services[name])

    def test_ac_o1_the_development_files_are_unchanged_by_the_overlay(self) -> None:
        base = load("compose.yaml")["services"]

        self.assertIn("studio", base["api-gw"]["depends_on"])
        self.assertEqual(base["storage"]["environment"]["ENABLE_IMAGE_TRANSFORMATION"], "true")
        self.assertNotIn("compose.installer.yaml", (ROOT / "scripts" / "dev.py").read_text())


# The steady seconds between two probes; they set the idle cost.
STEADY_INTERVALS = {
    "db": 5, "auth": 5, "storage": 5, "realtime": 5, "api-gw": 10, "api": 30,
}
PROBE_FIELDS = ("interval", "timeout", "start_period", "start_interval")


def probe(service: str) -> dict[str, int]:
    """The health check of a customer service; the api has its own in the server image."""
    check = merged()[service].get("healthcheck")
    if check is None:
        text = (ROOT / "infra/docker/backend.Dockerfile").read_text()
        options = re.search(r"(?m)^HEALTHCHECK (.*?) CMD ", text)
        assert options is not None
        flags = (option.removeprefix("--").split("=") for option in options[1].split())
        check = {name.replace("-", "_"): value for name, value in flags}
    values = {name: int(str(check[name]).removesuffix("s")) for name in PROBE_FIELDS}
    return {**values, "retries": int(check["retries"])}


class StartProbeTests(unittest.TestCase):
    """docs/plans/installer-optimization.md, S4."""

    def test_a_starting_service_is_probed_often_and_a_broken_one_fails_in_time(self) -> None:
        for service in (*compose.PROVIDER_SERVICES, "api"):
            with self.subTest(service=service):
                check = probe(service)
                # Docker uses the start interval only inside the start period.
                self.assertLessEqual(check["start_interval"], 2)
                self.assertGreaterEqual(check["start_period"], 30)
                # The idle cost does not grow: after the start, the steady interval holds.
                self.assertGreaterEqual(check["interval"], 5)
                self.assertEqual(check["interval"], STEADY_INTERVALS[service])
                # A service that never answers is unhealthy before the engine stops waiting.
                steady = check["retries"] * (check["interval"] + check["timeout"])
                self.assertLess(check["start_period"] + steady, compose.HEALTH_SECONDS)

    def test_the_api_has_a_start_period_for_a_slow_pc(self) -> None:
        # After the start period, the next probe can be 30 s away.
        self.assertGreaterEqual(probe("api")["start_period"], 60)

    def test_the_engine_sees_a_healthy_service_within_a_second(self) -> None:
        self.assertLessEqual(compose.POLL_SECONDS, 1.0)


if __name__ == "__main__":
    unittest.main()
