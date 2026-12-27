"""Reads the Compose files of the installation."""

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
