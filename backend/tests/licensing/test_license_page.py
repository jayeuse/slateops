"""operations/license_page.py: license files made on the owner's own computer (P13)."""

import json
import stat
from collections.abc import Iterator
from dataclasses import dataclass
from http.client import HTTPConnection
from pathlib import Path
from threading import Thread
from typing import Any

import pytest
from cryptography.hazmat.primitives.serialization import Encoding, NoEncryption, PrivateFormat

from app.systems.manage.licensing.editions import Edition
from app.systems.manage.licensing.license_file import accepted_keys, verify
from operations import license_page
from operations.licenses.page import LicensePageServer, page_server
from tests.licensing.support import development_key

GOOD = {
    "customer": "Harbor & Sons",
    "edition": "office",
    "people": 40,
    "starts": "2026-12-01",
    "ends": "2027-11-30",
}


@dataclass
class Page:
    server: LicensePageServer
    folder: Path

    def ask(
        self, method: str, path: str, body: object = None, **headers: str
    ) -> tuple[int, dict[str, str], str]:
        sent = {"X-License-Page": self.server.token, **headers}
        content = None if body is None else json.dumps(body)
        connection = HTTPConnection("127.0.0.1", self.server.server_port, timeout=5)
        try:
            connection.request(method, path, content, {k: v for k, v in sent.items() if v})
            answer = connection.getresponse()
            return answer.status, dict(answer.getheaders()), answer.read().decode()
        finally:
            connection.close()

    def data(self, method: str, path: str, body: object = None, **headers: str) -> Any:
        status, _, text = self.ask(method, path, body, **headers)
        return status, json.loads(text)


@pytest.fixture
def page(tmp_path: Path) -> Iterator[Page]:
    folder = tmp_path / "files"
    server = page_server(development_key(), folder)
    thread = Thread(target=server.serve_forever, kwargs={"poll_interval": 0.01})
    thread.start()
    try:
        yield Page(server, folder)
    finally:
        server.shutdown()
        thread.join()
        server.server_close()


def test_a_file_from_the_page_is_a_file_that_an_installation_accepts(page: Page) -> None:
    status, made = page.data("POST", "/api/files", GOOD)
    assert status == 201
    status, headers, text = page.ask("GET", f"/api/files/{made['id']}")
    found = verify(text, accepted_keys("test"))
    assert (status, found.customer, found.edition, found.seats) == (
        200, "Harbor & Sons", Edition.OFFICE, 40,
    )
    assert (str(found.id), found.starts.isoformat(), found.ends.isoformat()) == (
        made["id"], "2026-12-01", "2027-11-30",
    )
    assert headers["Content-Disposition"] == (
        f'attachment; filename="{made["file"]}"'
    )
    assert made["file"] == f"harbor-sons-office-2026-12-01-{made['id'][:8]}.slatelicense"


def test_the_list_shows_each_file_of_the_folder_newest_first(page: Page) -> None:
    _, first = page.data("POST", "/api/files", GOOD)
    _, second = page.data(
        "POST", "/api/files", {**GOOD, "customer": "Ålesund", "edition": "desk", "people": 2}
    )
    (page.folder / "notes.slatelicense").write_text("not a license")
    status, answer = page.data("GET", "/api/files")
    assert status == 200
    assert [item["id"] for item in answer["items"]] == [second["id"], first["id"]]
    assert answer["items"][1] == {
        "id": first["id"],
        "file": first["file"],
        "customer": "Harbor & Sons",
        "edition": "office",
        "people": 40,
        "starts": "2026-12-01",
        "ends": "2027-11-30",
        "issued": first["issued"],
        "test_only": True,
    }
    assert answer["unreadable"] == ["notes.slatelicense"]


def test_the_folder_and_its_files_belong_to_the_owner_only(page: Page) -> None:
    _, made = page.data("POST", "/api/files", GOOD)
    assert stat.S_IMODE(page.folder.stat().st_mode) == 0o700
    assert stat.S_IMODE((page.folder / made["file"]).stat().st_mode) == 0o600


@pytest.mark.parametrize(
    ("change", "message"),
    [
        ({"customer": "  "}, "Enter the name of the customer, with at most 200 characters."),
        ({"customer": "x" * 201}, "Enter the name of the customer, with at most 200 characters."),
        ({"customer": "a\nb"}, "Enter the name of the customer, with at most 200 characters."),
        ({"edition": "development"}, "Choose an edition."),
        ({"people": 0}, "Enter a number of people from 1 to 10,000."),
        ({"people": 10_001}, "Enter a number of people from 1 to 10,000."),
        ({"people": True}, "Enter a number of people from 1 to 10,000."),
        ({"edition": "desk"}, "Desk always has 2 people."),
        ({"starts": "tomorrow"}, "Enter the first day and the last day."),
        ({"ends": "2026-11-30"}, "The last day must not be before the first day."),
        ({"ends": "2036-12-02"}, "A license file runs for 10 years at most."),
    ],
)
def test_a_wrong_value_makes_no_file(
    page: Page, change: dict[str, object], message: str
) -> None:
    status, answer = page.data("POST", "/api/files", {**GOOD, **change})
    assert (status, answer) == (422, {"message": message})
    assert list(page.folder.iterdir()) == []


@pytest.mark.parametrize(
    "headers",
    [
        {"X-License-Page": ""},
        {"X-License-Page": "another"},
        {"Host": "example.test"},
        {"Origin": "https://example.test"},
    ],
)
def test_only_the_opened_page_can_list_and_make_files(
    page: Page, headers: dict[str, str]
) -> None:
    for method, path, body in (
        ("GET", "/api/files", None),
        ("POST", "/api/files", GOOD),
    ):
        status, answer = page.data(method, path, body, **headers)
        assert (status, answer) == (
            403, {"message": "Open the page with the address in the terminal."},
        )
    assert list(page.folder.iterdir()) == []


def test_the_page_listens_on_this_computer_and_loads_nothing_from_outside(page: Page) -> None:
    assert page.server.server_address[0] == "127.0.0.1"
    status, headers, text = page.ask("GET", "/", **{"X-License-Page": ""})
    assert status == 200
    assert page.server.token not in text
    assert headers["Cache-Control"] == "no-store"
    assert headers["Referrer-Policy"] == "no-referrer"
    assert headers["X-Content-Type-Options"] == "nosniff"
    policy = headers["Content-Security-Policy"]
    assert policy.startswith("default-src 'none'; connect-src 'self'; ")
    assert "frame-ancestors 'none'" in policy
    assert "http://" not in text
    assert "https://" not in text


@pytest.mark.parametrize(
    "path", ["/api/files/../key.pem", "/api/files/unknown", "/key.pem", "/api"]
)
def test_an_unknown_address_gives_nothing(page: Page, path: str) -> None:
    status, answer = page.data("GET", path)
    assert (status, answer) == (404, {"message": "Not found."})


def test_a_body_that_is_too_large_or_not_json_is_refused(page: Page) -> None:
    status, answer = page.data("POST", "/api/files", {**GOOD, "customer": "x" * 20_000})
    assert (status, answer) == (413, {"message": "The request is too large."})
    status, answer = page.data("POST", "/api/files", ["office"])
    assert (status, answer) == (422, {"message": "Fill in the form."})


def test_the_command_starts_the_page_and_never_prints_the_key(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    pem = development_key().private_bytes(Encoding.PEM, PrivateFormat.PKCS8, NoEncryption())
    key_file = tmp_path / "key.pem"
    key_file.write_bytes(pem)
    opened: list[str] = []
    monkeypatch.setattr(license_page.webbrowser, "open", opened.append)

    def stop(self: LicensePageServer) -> None:
        raise KeyboardInterrupt

    monkeypatch.setattr(LicensePageServer, "serve_forever", stop)
    status = license_page.main(
        ["--key-file", str(key_file), "--folder", str(tmp_path / "files")]
    )
    printed = capsys.readouterr()
    assert status == 0
    assert len(opened) == 1
    assert opened[0].startswith("http://127.0.0.1:")
    assert opened[0] in printed.out
    for line in pem.decode().splitlines()[1:-1]:
        assert line not in printed.out + printed.err


def test_the_command_says_when_the_key_is_not_on_this_computer(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    status = license_page.main(["--key-file", str(tmp_path / "missing.pem"), "--no-browser"])
    assert status == 2
    assert capsys.readouterr().err == "The key file is not on this computer.\n"
