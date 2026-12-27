"""List every object of one private Storage bucket, folder by folder and page by page."""

import json
from collections.abc import Callable
from typing import Any

import httpx

PAGE_SIZE = 100
MAX_RESPONSE_BYTES = 2 * 1024 * 1024
_MAX_FOLDERS = 10_000

# Sends one list request (path, JSON body) and returns the status and the bounded reply.
SendList = Callable[[str, dict[str, Any]], tuple[int, bytes]]


class StorageListingError(RuntimeError):
    """The bucket inventory is unavailable or ambiguous; the message holds no provider detail."""


def _entries(send: SendList, bucket: str, folder: str, offset: int) -> list[Any]:
    status, body = send(
        f"object/list/{bucket}",
        {
            "prefix": folder,
            "limit": PAGE_SIZE,
            "offset": offset,
            "sortBy": {"column": "name", "order": "asc"},
        },
    )
    if status != 200:
        raise StorageListingError("The private Storage inventory is unavailable")
    try:
        entries = json.loads(body)
    except ValueError:
        raise StorageListingError("Storage returned an invalid response") from None
    if not isinstance(entries, list) or len(entries) > PAGE_SIZE:
        raise StorageListingError("The private Storage inventory is invalid")
    return entries


def _size(entry: dict[str, Any]) -> int | None:
    metadata = entry.get("metadata")
    size = metadata.get("size") if isinstance(metadata, dict) else None
    return size if isinstance(size, int) and not isinstance(size, bool) else None


def list_folder(send: SendList, bucket: str, folder: str = "") -> dict[str, int | None]:
    """Every object key below ``folder`` with its stored size (None when Storage gives none).

    A folder is an entry without an ``id``; it is listed in its turn. Any doubt stops the
    listing, because its callers compare or delete what it returns: it never returns a part.
    """
    folders, seen, objects = [folder], set[str](), dict[str, int | None]()
    while folders:
        current = folders.pop()
        if current in seen or len(seen) >= _MAX_FOLDERS:
            raise StorageListingError("The private Storage inventory is ambiguous")
        seen.add(current)
        offset, names = 0, set[str]()
        while True:
            entries = _entries(send, bucket, current, offset)
            for entry in entries:
                name = entry.get("name") if isinstance(entry, dict) else None
                if not isinstance(name, str) or not name or "/" in name or name in {".", ".."}:
                    raise StorageListingError("The private Storage inventory is invalid")
                if name in names:
                    raise StorageListingError("The private Storage inventory is ambiguous")
                names.add(name)
                key, identity = f"{current}/{name}" if current else name, entry.get("id")
                if identity is None:
                    folders.append(key)
                elif isinstance(identity, str) and identity:
                    objects[key] = _size(entry)
                else:
                    raise StorageListingError("The private Storage inventory is invalid")
            if len(entries) < PAGE_SIZE:
                break
            offset += len(entries)
    return objects


def list_bucket(client: httpx.Client, bucket: str) -> dict[str, int | None]:
    """Every object of ``bucket``. ``client`` has the Storage API base URL
    (``…/storage/v1/``) and the secret key."""

    def send(path: str, body: dict[str, Any]) -> tuple[int, bytes]:
        with client.stream("POST", path, json=body) as response:
            content = bytearray()
            for chunk in response.iter_bytes():
                content.extend(chunk)
                if len(content) > MAX_RESPONSE_BYTES:
                    raise StorageListingError("The Storage response is too large")
            return response.status_code, bytes(content)

    return list_folder(send, bucket)
