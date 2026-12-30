"""Reads the Compose files of the installation."""

import re
from collections.abc import Mapping
from pathlib import Path
from typing import Any

import yaml


class _ComposeLoader(yaml.SafeLoader):
    pass


# Compose's own tag: the list replaces the base file's list.
_ComposeLoader.add_constructor("!reset", lambda loader, node: loader.construct_sequence(node))


def load_compose(path: Path) -> dict[str, Any]:
    document: dict[str, Any] = yaml.load(path.read_text(encoding="utf-8"), Loader=_ComposeLoader)
    return document


def filled_command(command: list[str], environment: Mapping[str, str] | None = None) -> list[str]:
    """``command`` with Compose's ``${NAME:-default}`` filled in from ``environment``;
    ``${NAME:?message}`` stays as written."""
    return [
        re.sub(
            r"\$\{([A-Z_]+):-([^}]*)\}",
            lambda found: (environment or {}).get(found[1]) or found[2],
            argument,
        )
        for argument in command
    ]
