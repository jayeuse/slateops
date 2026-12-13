#!/usr/bin/env python3
"""Pack the repository into Repomix slices and overwrite one fixed Google Doc per slice.

The slices live in ``slices.json``. A Google Apps Script web app
(``apps_script_receiver.gs``) receives each slice and replaces the body of its Doc, so a
linked notebook always reads the latest state of the repository.

Modes:
  --dry-run                       Build ``.ai-context/<slice>.md`` and print sizes. No network.
  --slices all|<id>,<id>          Build and push the chosen slices.
  --changed-only --base-ref SHA   Build and push only slices whose ``watch_paths`` changed.

Secrets (``GDRIVE_SYNC_URL``, ``GDRIVE_SYNC_SECRET``, one Doc ID variable per slice) are read
from the environment and never printed.
"""

from __future__ import annotations

import argparse
import http.client
import json
import os
import random
import re
import subprocess
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from collections.abc import Iterable, Sequence
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path

REPOMIX_VERSION = "1.19.0"
MAX_CHARS = 900_000  # Hard fail. A Google Doc holds about 1.02M characters.
WARN_CHARS = 750_000  # Split a slice before it reaches this size.
REQUEST_TIMEOUT_SECONDS = 120
MAX_ATTEMPTS = 4
RETRY_BASE_DELAY_SECONDS = 2.0
MAX_RESPONSE_BYTES = 1_000_000
REPOMIX_TIMEOUT_SECONDS = 900
GIT_TIMEOUT_SECONDS = 60

URL_ENV = "GDRIVE_SYNC_URL"
SECRET_ENV = "GDRIVE_SYNC_SECRET"
OUTPUT_DIR = ".ai-context"

ROOT = Path(__file__).resolve().parents[2]
MANIFEST_PATH = Path(__file__).with_name("slices.json")

# A change to the sync tool itself re-syncs every slice.
FULL_SYNC_PATHS = ("scripts/notebook-sync/", ".github/workflows/sync-notebook.yml")

_ID_PATTERN = re.compile(r"^[0-9]{2}[a-z]?-[a-z0-9-]+$")
_ENV_PATTERN = re.compile(r"^[A-Z][A-Z0-9_]*$")
_SHA_PATTERN = re.compile(r"^[0-9a-f]{40,64}$")


class SyncError(Exception):
    """A failure whose message is safe to print: it never holds a secret."""


class TransientError(SyncError):
    """A failure that may succeed on the next attempt."""


class ManifestError(SyncError):
    """``slices.json`` is not valid."""


@dataclass(frozen=True)
class Slice:
    id: str
    title: str
    doc_id_env: str
    compress: bool
    include: tuple[str, ...]
    ignore: tuple[str, ...]
    watch_paths: tuple[str, ...]
    repo_tree: bool = False  # prepend the directory tree of the whole repository


@dataclass(frozen=True)
class Manifest:
    common_ignore: tuple[str, ...]
    slices: tuple[Slice, ...]


@dataclass(frozen=True)
class GitInfo:
    sha: str
    commit_time: str
    recent: tuple[str, ...]


@dataclass(frozen=True)
class Built:
    slice: Slice
    path: Path
    chars: int


@dataclass(frozen=True)
class SyncConfig:
    url: str
    secret: str
    doc_ids: dict[str, str]

    def secrets(self) -> list[str]:
        return [self.url, self.secret, *self.doc_ids.values()]


# --------------------------------------------------------------------------- manifest


def _field(raw: dict[str, object], key: str, where: str) -> object:
    if key not in raw:
        raise ManifestError(f"{where}: missing '{key}'")
    return raw[key]


def _text(raw: dict[str, object], key: str, where: str) -> str:
    value = _field(raw, key, where)
    if not isinstance(value, str) or not value:
        raise ManifestError(f"{where}: '{key}' must be a non-empty string")
    return value


def _texts(raw: dict[str, object], key: str, where: str, *, required: bool) -> tuple[str, ...]:
    value = _field(raw, key, where)
    if not isinstance(value, list) or not all(isinstance(item, str) and item for item in value):
        raise ManifestError(f"{where}: '{key}' must be a list of non-empty strings")
    if required and not value:
        raise ManifestError(f"{where}: '{key}' must not be empty")
    items = tuple(str(item) for item in value)
    if any("," in item for item in items):
        raise ManifestError(f"{where}: '{key}' entries must not contain a comma")
    return items


def _object(value: object, where: str) -> dict[str, object]:
    if not isinstance(value, dict):
        raise ManifestError(f"{where}: must be an object")
    return {str(key): item for key, item in value.items()}


def parse_manifest(data: object) -> Manifest:
    root = _object(data, "manifest")
    common_ignore = _texts(root, "common_ignore", "manifest", required=True)
    raw_slices = _field(root, "slices", "manifest")
    if not isinstance(raw_slices, list) or not raw_slices:
        raise ManifestError("manifest: 'slices' must be a non-empty list")
    slices: list[Slice] = []
    for index, raw_slice in enumerate(raw_slices):
        raw = _object(raw_slice, f"slices[{index}]")
        slice_id = _text(raw, "id", f"slices[{index}]")
        where = f"slice {slice_id}"
        compress = _field(raw, "compress", where)
        if not isinstance(compress, bool):
            raise ManifestError(f"{where}: 'compress' must be true or false")
        doc_id_env = _text(raw, "doc_id_env", where)
        if not _ID_PATTERN.match(slice_id):
            raise ManifestError(f"{where}: id must look like '04a-name'")
        if not _ENV_PATTERN.match(doc_id_env) or doc_id_env in (URL_ENV, SECRET_ENV):
            raise ManifestError(f"{where}: 'doc_id_env' must be its own upper-case variable")
        repo_tree = raw.get("repo_tree", False)
        if not isinstance(repo_tree, bool):
            raise ManifestError(f"{where}: 'repo_tree' must be true or false")
        slices.append(
            Slice(
                id=slice_id,
                title=_text(raw, "title", where),
                doc_id_env=doc_id_env,
                compress=compress,
                include=_texts(raw, "include", where, required=True),
                ignore=_texts(raw, "ignore", where, required=False),
                watch_paths=_texts(raw, "watch_paths", where, required=True),
                repo_tree=repo_tree,
            )
        )
    for label, values in (
        ("id", [item.id for item in slices]),
        ("doc_id_env", [item.doc_id_env for item in slices]),
    ):
        if len(set(values)) != len(values):
            raise ManifestError(f"manifest: duplicate slice {label}")
    return Manifest(common_ignore=common_ignore, slices=tuple(slices))


def load_manifest(path: Path = MANIFEST_PATH) -> Manifest:
    try:
        data: object = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as error:
        raise ManifestError(f"cannot read manifest: {type(error).__name__}") from None
    return parse_manifest(data)


# --------------------------------------------------------------------------- git


def git(root: Path, *arguments: str) -> str:
    try:
        result = subprocess.run(
            ["git", *arguments],
            cwd=root,
            check=True,
            capture_output=True,
            text=True,
            encoding="utf-8",
            timeout=GIT_TIMEOUT_SECONDS,
        )
    except (OSError, subprocess.SubprocessError) as error:
        raise SyncError(f"git {arguments[0]} failed: {type(error).__name__}") from None
    return result.stdout


def git_info(root: Path) -> GitInfo:
    return GitInfo(
        sha=git(root, "rev-parse", "HEAD").strip(),
        commit_time=git(root, "show", "-s", "--format=%cI", "HEAD").strip(),
        recent=tuple(git(root, "log", "-n", "10", "--oneline").splitlines()),
    )


def _watch_regex(pattern: str) -> re.Pattern[str]:
    """Translate a watch glob: ``*`` stays inside one folder, ``**`` crosses folders."""
    parts: list[str] = []
    index = 0
    while index < len(pattern):
        if pattern.startswith("**", index):
            parts.append(".*")
            index += 2
        elif pattern[index] == "*":
            parts.append("[^/]*")
            index += 1
        else:
            parts.append(re.escape(pattern[index]))
            index += 1
    return re.compile("".join(parts))


def _path_matches(path: str, watch: str) -> bool:
    """A watch entry is a folder prefix (``dir/``), an exact file, or a glob with ``*``."""
    if "*" in watch:
        return _watch_regex(watch).fullmatch(path) is not None
    if watch.endswith("/"):
        return path.startswith(watch)
    return path == watch or path.startswith(watch + "/")


def changed_paths(root: Path, base_ref: str) -> tuple[list[str] | None, str]:
    """Return the changed paths, or ``None`` and the reason to sync every slice."""
    if not base_ref or not _SHA_PATTERN.match(base_ref) or set(base_ref) == {"0"}:
        return None, "base ref is missing or all zeros"
    try:
        git(root, "cat-file", "-e", f"{base_ref}^{{commit}}")
        git(root, "merge-base", "--is-ancestor", base_ref, "HEAD")
        output = git(root, "diff", "--name-only", "--no-renames", "-z", base_ref, "HEAD")
    except SyncError:
        return None, "base ref is unknown or not an ancestor of HEAD"
    return [item for item in output.split("\0") if item], ""


def slices_for_paths(slices: Sequence[Slice], paths: Iterable[str]) -> list[Slice]:
    changed = list(paths)
    if any(_path_matches(path, watch) for path in changed for watch in FULL_SYNC_PATHS):
        return list(slices)
    return [
        item
        for item in slices
        if any(_path_matches(path, watch) for path in changed for watch in item.watch_paths)
    ]


def select_slices(
    manifest: Manifest, *, names: str, changed_only: bool, base_ref: str, root: Path
) -> list[Slice]:
    if changed_only:
        paths, reason = changed_paths(root, base_ref)
        if paths is None:
            print(f"Syncing every slice: {reason}.")
            return list(manifest.slices)
        return slices_for_paths(manifest.slices, paths)
    if names.strip() in ("", "all"):
        return list(manifest.slices)
    wanted = [item.strip() for item in names.split(",") if item.strip()]
    known = {item.id: item for item in manifest.slices}
    unknown = [item for item in wanted if item not in known]
    if unknown:
        raise SyncError(f"unknown slice id: {', '.join(unknown)}")
    return [known[item] for item in dict.fromkeys(wanted)]


# --------------------------------------------------------------------------- build


def repomix_command(item: Slice, manifest: Manifest, output: Path) -> list[str]:
    command = [
        "npx",
        "--yes",
        f"repomix@{REPOMIX_VERSION}",
        "--quiet",
        "--style",
        "markdown",
        "--no-git-sort-by-changes",
    ]
    if item.compress:
        command += ["--compress", "--remove-comments", "--remove-empty-lines"]
    command += ["--include", ",".join(item.include)]
    command += ["--ignore", ",".join((*manifest.common_ignore, *item.ignore))]
    command += ["--output", str(output)]
    return command


def tree_command(manifest: Manifest, output: Path) -> list[str]:
    """Repomix call that writes only the directory tree of the whole repository."""
    return [
        "npx",
        "--yes",
        f"repomix@{REPOMIX_VERSION}",
        "--quiet",
        "--style",
        "markdown",
        "--no-git-sort-by-changes",
        "--no-files",
        "--include",
        "**",
        "--ignore",
        ",".join(manifest.common_ignore),
        "--output",
        str(output),
    ]


def clean_environment(config_names: Iterable[str]) -> dict[str, str]:
    """The environment for Repomix: no sync secret and no Doc ID."""
    hidden = {URL_ENV, SECRET_ENV, *config_names}
    return {key: value for key, value in os.environ.items() if key not in hidden}


def pack_slice(item: Slice, manifest: Manifest, root: Path, output: Path) -> None:
    run_repomix(repomix_command(item, manifest, output), manifest, root)
    if item.repo_tree:
        tree = output.with_suffix(".tree.md")
        try:
            run_repomix(tree_command(manifest, tree), manifest, root)
            try:
                tree_text = tree.read_text(encoding="utf-8")
                body = output.read_text(encoding="utf-8")
            except OSError as error:
                raise SyncError(f"repomix wrote no output: {type(error).__name__}") from None
        finally:
            tree.unlink(missing_ok=True)
        output.write_text(
            f"# Repository tree (every file, one line each)\n\n{tree_text}\n\n---\n\n{body}",
            encoding="utf-8",
        )


def run_repomix(command: list[str], manifest: Manifest, root: Path) -> None:
    hidden = [entry.doc_id_env for entry in manifest.slices]
    try:
        subprocess.run(
            command,
            cwd=root,
            env=clean_environment(hidden),
            check=True,
            capture_output=True,
            text=True,
            encoding="utf-8",
            timeout=REPOMIX_TIMEOUT_SECONDS,
        )
    except subprocess.CalledProcessError as error:
        tail = (error.stderr or "").strip().splitlines()[-5:]
        raise SyncError(f"repomix failed (exit {error.returncode}): {' | '.join(tail)}") from None
    except (OSError, subprocess.SubprocessError) as error:
        raise SyncError(f"repomix did not run: {type(error).__name__}") from None


def scope_summary(item: Slice) -> str:
    mode = "compressed signatures, comments removed" if item.compress else "full source"
    tree = "; starts with the repository tree" if item.repo_tree else ""
    return f"{item.title} ({mode}{tree}). Includes: {', '.join(item.include)}"


def header_text(item: Slice, info: GitInfo, synced_at: datetime, chars: int) -> str:
    headroom = (MAX_CHARS - chars) / MAX_CHARS * 100
    recent = "\n".join(f"- {line}" for line in info.recent)
    return (
        f"# SlateOps context slice {item.id}\n\n"
        f"- Scope: {scope_summary(item)}\n"
        f"- Commit: {info.sha} (short {info.sha[:7]})\n"
        f"- Commit time: {info.commit_time}\n"
        f"- Synced (UTC): {synced_at.strftime('%Y-%m-%dT%H:%M:%SZ')}\n"
        f"- Characters: {chars:,} of {MAX_CHARS:,} (headroom {headroom:.1f}%)\n"
        f"- Last 10 commits:\n{recent}\n\n"
        "---\n\n"
    )


def render_slice(item: Slice, body: str, info: GitInfo, synced_at: datetime) -> str:
    """Prepend the header. Its character count includes the header itself."""
    chars = len(body)
    for _ in range(6):
        text = header_text(item, info, synced_at, chars) + body
        if len(text) == chars:
            return text
        chars = len(text)
    raise SyncError(f"{item.id}: header size did not settle")


def build_slice(
    item: Slice, manifest: Manifest, root: Path, info: GitInfo, synced_at: datetime
) -> Built:
    out_dir = root / OUTPUT_DIR
    out_dir.mkdir(exist_ok=True)
    raw = out_dir / f"{item.id}.raw.md"
    final = out_dir / f"{item.id}.md"
    try:
        pack_slice(item, manifest, root, raw)
        try:
            body = raw.read_text(encoding="utf-8")
        except OSError as error:
            raise SyncError(f"repomix wrote no output: {type(error).__name__}") from None
    finally:
        raw.unlink(missing_ok=True)
    text = render_slice(item, body, info, synced_at)
    final.write_text(text, encoding="utf-8")
    return Built(slice=item, path=final, chars=len(text))


# --------------------------------------------------------------------------- report


def status_for(chars: int) -> str:
    if chars > MAX_CHARS:
        return "FAIL over cap"
    if chars > WARN_CHARS:
        return "warn: split soon"
    return "ok"


def summary_table(built: Sequence[Built]) -> str:
    width = max([len("slice"), *(len(item.slice.id) for item in built)])
    lines = [f"{'slice':<{width}}  {'chars':>9}  {'headroom':>8}  status"]
    for item in built:
        headroom = (MAX_CHARS - item.chars) / MAX_CHARS * 100
        lines.append(
            f"{item.slice.id:<{width}}  {item.chars:>9,}  {headroom:>7.1f}%  "
            f"{status_for(item.chars)}"
        )
    total = sum(item.chars for item in built)
    lines.append(f"{'total':<{width}}  {total:>9,}  ({len(built)} slices, cap {MAX_CHARS:,} each)")
    return "\n".join(lines)


# --------------------------------------------------------------------------- network


def read_config(selected: Sequence[Slice], environ: dict[str, str]) -> SyncConfig:
    missing = [name for name in (URL_ENV, SECRET_ENV) if not environ.get(name)]
    missing += [item.doc_id_env for item in selected if not environ.get(item.doc_id_env)]
    if missing:
        raise SyncError(f"missing environment variables: {', '.join(missing)}")
    url = environ[URL_ENV].strip()
    parsed = urllib.parse.urlsplit(url)
    local = parsed.hostname in ("127.0.0.1", "localhost")
    if parsed.scheme != "https" and not (parsed.scheme == "http" and local):
        raise SyncError(f"{URL_ENV} must be an https URL")
    return SyncConfig(
        url=url,
        secret=environ[SECRET_ENV],
        doc_ids={item.id: environ[item.doc_id_env].strip() for item in selected},
    )


def scrub(text: str, secrets: Iterable[str]) -> str:
    for secret in secrets:
        if secret:
            text = text.replace(secret, "[redacted]")
    return text


def _post_once(url: str, payload: bytes) -> bytes:
    request = urllib.request.Request(
        url,
        data=payload,
        method="POST",
        headers={"Content-Type": "application/json; charset=utf-8"},
    )
    try:
        with urllib.request.urlopen(request, timeout=REQUEST_TIMEOUT_SECONDS) as response:
            body: bytes = response.read(MAX_RESPONSE_BYTES)
            return body
    except urllib.error.HTTPError as error:
        status = error.code
        error.close()
        message = f"HTTP {status}"
        if status >= 500 or status == 429:
            raise TransientError(message) from None
        raise SyncError(message) from None
    except (urllib.error.URLError, http.client.HTTPException, OSError) as error:
        raise TransientError(f"network error ({type(error).__name__})") from None


def validate_response(body: bytes, doc_id: str, secrets: Iterable[str]) -> None:
    """Accept only a JSON body with ``ok`` true. HTTP 200 alone proves nothing."""
    try:
        parsed: object = json.loads(body.decode("utf-8"))
    except ValueError:
        raise SyncError(
            "response was not JSON; check the Apps Script deployment access and receiver version"
        ) from None
    if not isinstance(parsed, dict):
        raise SyncError("response JSON was not an object")
    if parsed.get("ok") is not True:
        error = parsed.get("error")
        text = scrub(str(error), secrets)[:80] if isinstance(error, str) else "no error text"
        if error == "busy":
            raise TransientError("receiver busy")
        raise SyncError(f"receiver refused the update ({text})")
    if parsed.get("docId") != doc_id:
        raise SyncError("receiver confirmed a different document")


def push_slice(config: SyncConfig, built: Built) -> None:
    doc_id = config.doc_ids[built.slice.id]
    content = built.path.read_text(encoding="utf-8")
    payload = json.dumps(
        {"secret": config.secret, "docId": doc_id, "content": content}, ensure_ascii=False
    ).encode("utf-8")
    for attempt in range(1, MAX_ATTEMPTS + 1):
        try:
            validate_response(_post_once(config.url, payload), doc_id, config.secrets())
            return
        except TransientError as error:
            if attempt == MAX_ATTEMPTS:
                raise SyncError(f"gave up after {MAX_ATTEMPTS} attempts: {error}") from None
            time.sleep(RETRY_BASE_DELAY_SECONDS * 2 ** (attempt - 1) + random.uniform(0, 1))


# --------------------------------------------------------------------------- entry point


def parse_arguments(argv: Sequence[str] | None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0] if __doc__ else None)
    parser.add_argument("--dry-run", action="store_true", help="build and measure; no network")
    parser.add_argument("--slices", default="all", help="'all' or comma-separated slice ids")
    parser.add_argument(
        "--changed-only", action="store_true", help="only slices whose watch_paths changed"
    )
    parser.add_argument("--base-ref", default="", help="commit SHA to diff against HEAD")
    args = parser.parse_args(argv)
    if args.changed_only and args.slices != "all":
        parser.error("--changed-only and --slices cannot be combined")
    return args


def run(args: argparse.Namespace, root: Path = ROOT) -> int:
    manifest = load_manifest()
    selected = select_slices(
        manifest,
        names=args.slices,
        changed_only=args.changed_only,
        base_ref=args.base_ref,
        root=root,
    )
    if not selected:
        print("No slice is affected by this change. Nothing to sync.")
        return 0
    config = None if args.dry_run else read_config(selected, dict(os.environ))

    info = git_info(root)
    synced_at = datetime.now(UTC)
    built: list[Built] = []
    failures: list[str] = []
    for item in selected:
        try:
            built.append(build_slice(item, manifest, root, info, synced_at))
        except SyncError as error:
            failures.append(f"build {item.id}: {error}")
    if built:
        print(summary_table(built))
    failures += [
        f"{item.slice.id}: {item.chars:,} characters exceeds the {MAX_CHARS:,} cap; "
        "split the slice in slices.json"
        for item in built
        if item.chars > MAX_CHARS
    ]
    if failures:
        # Nothing is pushed when any selected slice fails to build or is too large.
        for failure in failures:
            print(f"FAILED {failure}", file=sys.stderr)
        return 1
    if config is None:
        print("Dry run: no network calls made.")
        return 0

    pushed = 0
    for entry in built:
        started = time.monotonic()
        try:
            push_slice(config, entry)
        except SyncError as error:
            failures.append(f"push {entry.slice.id}: {scrub(str(error), config.secrets())}")
            continue
        pushed += 1
        print(f"pushed {entry.slice.id} in {time.monotonic() - started:.1f}s")
    print(f"{pushed} of {len(built)} slices pushed.")
    for failure in failures:
        print(f"FAILED {failure}", file=sys.stderr)
    return 1 if failures else 0


def main(argv: Sequence[str] | None = None) -> int:
    args = parse_arguments(argv)
    try:
        return run(args)
    except SyncError as error:
        print(f"FAILED {error}", file=sys.stderr)
        return 1
    except Exception as error:  # last resort: never print a traceback
        print(f"FAILED unexpected {type(error).__name__}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
