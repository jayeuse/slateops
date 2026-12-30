"""The local license page: a small server for one person on their own computer.

It listens only on 127.0.0.1. Each request for data needs the token from the address that the
command opens, and the address of this server as Host and Origin.
"""

import json
import secrets
from hmac import compare_digest
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any
from uuid import UUID

from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey

from operations.licenses.files import LicenseFolder, StoredFile, ValueRefused, checked

_PAGE = Path(__file__).with_name("page.html")
_LARGEST_BODY = 10_000


class LicensePageServer(ThreadingHTTPServer):
    daemon_threads = True

    def __init__(self, key: Ed25519PrivateKey, folder: LicenseFolder, port: int) -> None:
        super().__init__(("127.0.0.1", port), _Handler)
        self.key = key
        self.folder = folder
        self.token = secrets.token_urlsafe(32)

    @property
    def origin(self) -> str:
        return f"http://127.0.0.1:{self.server_port}"

    @property
    def opening_address(self) -> str:
        # A browser never sends the part after "#" to a server.
        return f"{self.origin}/#{self.token}"


def page_server(key: Ed25519PrivateKey, folder: Path, port: int = 0) -> LicensePageServer:
    files = LicenseFolder(folder)
    files.prepare()
    return LicensePageServer(key, files, port)


def _item(stored: StoredFile) -> dict[str, object]:
    found = stored.found
    return {
        "id": str(found.id),
        "file": stored.name,
        "customer": found.customer,
        "edition": found.edition.value,
        "people": found.seats,
        "starts": found.starts.isoformat(),
        "ends": found.ends.isoformat(),
        "issued": found.issued.isoformat(),
        "test_only": stored.test_only,
    }


class _Handler(BaseHTTPRequestHandler):
    server: LicensePageServer
    server_version = "SlateLicenses"
    sys_version = ""

    def do_GET(self) -> None:
        if not self._is_this_server():
            return self._refuse()
        if self.path == "/":
            return self._page()
        if self.path == "/api/files" or self.path.startswith("/api/files/"):
            if not self._has_token():
                return self._refuse()
            return self._files() if self.path == "/api/files" else self._download()
        return self._json(HTTPStatus.NOT_FOUND, {"message": "Not found."})

    def do_POST(self) -> None:
        if not self._is_this_server() or not self._has_token():
            return self._refuse()
        if self.path != "/api/files":
            return self._json(HTTPStatus.NOT_FOUND, {"message": "Not found."})
        length = self.headers.get("Content-Length", "")
        if not length.isdecimal() or int(length) > _LARGEST_BODY:
            self.close_connection = True
            return self._json(
                HTTPStatus.REQUEST_ENTITY_TOO_LARGE, {"message": "The request is too large."}
            )
        try:
            values = json.loads(self.rfile.read(int(length)))
            made = self.server.folder.make(checked(values), self.server.key)
        except ValueRefused as error:
            return self._json(HTTPStatus.UNPROCESSABLE_ENTITY, {"message": str(error)})
        except ValueError:
            return self._json(HTTPStatus.UNPROCESSABLE_ENTITY, {"message": "Fill in the form."})
        except OSError:
            return self._json(
                HTTPStatus.INTERNAL_SERVER_ERROR, {"message": "The file could not be written."}
            )
        return self._json(HTTPStatus.CREATED, _item(made))

    def log_message(self, format: str, *args: Any) -> None:
        """The terminal shows only the address and the way to stop."""

    def _is_this_server(self) -> bool:
        origin = self.headers.get("Origin")
        return f"http://{self.headers.get('Host')}" == self.server.origin and (
            origin is None or origin == self.server.origin
        )

    def _has_token(self) -> bool:
        given = self.headers.get("X-License-Page", "")
        return compare_digest(given.encode(), self.server.token.encode())

    def _files(self) -> None:
        stored, unreadable = self.server.folder.read()
        self._json(
            HTTPStatus.OK, {"items": [_item(item) for item in stored], "unreadable": unreadable}
        )

    def _download(self) -> None:
        try:
            stored = self.server.folder.find(UUID(self.path.removeprefix("/api/files/")))
        except ValueError:
            stored = None
        if stored is None:
            return self._json(HTTPStatus.NOT_FOUND, {"message": "Not found."})
        return self._send(
            HTTPStatus.OK, (stored.text + "\n").encode(), "text/plain; charset=utf-8",
            {"Content-Disposition": f'attachment; filename="{stored.name}"'},
        )

    def _page(self) -> None:
        nonce = secrets.token_urlsafe(16)
        html = _PAGE.read_text(encoding="utf-8").replace("{{nonce}}", nonce)
        policy = (
            f"default-src 'none'; connect-src 'self'; script-src 'nonce-{nonce}'; "
            f"style-src 'nonce-{nonce}'; img-src data:; base-uri 'none'; form-action 'none'; "
            "frame-ancestors 'none'"
        )
        self._send(
            HTTPStatus.OK, html.encode(), "text/html; charset=utf-8",
            {"Content-Security-Policy": policy},
        )

    def _refuse(self) -> None:
        self.close_connection = True
        self._json(
            HTTPStatus.FORBIDDEN, {"message": "Open the page with the address in the terminal."}
        )

    def _json(self, status: HTTPStatus, content: dict[str, object]) -> None:
        self._send(status, json.dumps(content).encode(), "application/json", {})

    def _send(
        self, status: HTTPStatus, content: bytes, kind: str, headers: dict[str, str]
    ) -> None:
        self.send_response(status)
        for name, value in {
            "Content-Type": kind,
            "Content-Length": str(len(content)),
            "Cache-Control": "no-store",
            "Referrer-Policy": "no-referrer",
            "X-Content-Type-Options": "nosniff",
            **headers,
        }.items():
            self.send_header(name, value)
        self.end_headers()
        self.wfile.write(content)
