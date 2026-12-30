"""One folder of license files: check the values, sign, write, list and read."""

import os
import re
import unicodedata
from dataclasses import dataclass
from datetime import date
from pathlib import Path
from uuid import UUID, uuid4

from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
from cryptography.hazmat.primitives.serialization import load_pem_private_key

from app.systems.manage.licensing import license_file
from app.systems.manage.licensing.editions import DESK, PAID_SEATS, Edition, Limit
from app.systems.manage.licensing.license_file import LicenseFile, LicenseInvalid, sign, verify

DEFAULT_KEY_FILE = Path.home() / ".config" / "slateops-license" / "production-signing-key.pem"
DEFAULT_FOLDER = Path.home() / ".config" / "slateops-license" / "files"
FILE_EDITIONS = (Edition.DESK.value, Edition.OFFICE.value, Edition.HEADQUARTERS.value)
# The edition sets the seats (DEC-0029); guests are twice the seats.
EDITION_SEATS = {**PAID_SEATS, Edition.DESK: DESK.limits[Limit.SEATS] or 2}
SUFFIX = ".slatelicense"
_HIGHEST_PEOPLE = 10_000
_LONGEST_YEARS = 10


class KeyUnavailable(RuntimeError):
    """The signing key is not there, or it is not an Ed25519 private key."""


class ValueRefused(ValueError):
    """A value of the form is wrong. The text tells the person what to enter."""


@dataclass(frozen=True)
class StoredFile:
    name: str
    text: str
    found: LicenseFile
    test_only: bool


def load_key(path: Path) -> Ed25519PrivateKey:
    try:
        key = load_pem_private_key(path.read_bytes(), password=None)
    except FileNotFoundError as error:
        raise KeyUnavailable("The key file is not on this computer.") from error
    if not isinstance(key, Ed25519PrivateKey):
        raise KeyUnavailable("The key file is not an Ed25519 private key.")
    return key


def signed_text(found: LicenseFile, key: Ed25519PrivateKey) -> str:
    """The text of the file, after the same check as the application's import."""

    text = sign(found, key)
    verify(text, license_file.accepted_keys("development"))
    return text


def write_new(path: Path, text: str) -> None:
    """Write a new file for its owner only; an existing file is never replaced."""

    descriptor = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(descriptor, "w") as output:
        output.write(text + "\n")


def is_production(text: str) -> bool:
    try:
        verify(text, license_file.accepted_keys("production"))
    except LicenseInvalid:
        return False
    return True


def checked(values: object) -> LicenseFile:
    """The values of the form as a new license, or ValueRefused."""

    if not isinstance(values, dict):
        raise ValueRefused("Fill in the form.")
    customer = values.get("customer")
    if (
        not isinstance(customer, str)
        or not 1 <= len(customer.strip()) <= 200
        or any(unicodedata.category(character).startswith("C") for character in customer)
    ):
        raise ValueRefused("Enter the name of the customer, with at most 200 characters.")
    if values.get("edition") not in FILE_EDITIONS:
        raise ValueRefused("Choose an edition.")
    edition = Edition(values["edition"])
    people = values.get("people")
    if type(people) is not int or not 1 <= people <= _HIGHEST_PEOPLE:
        raise ValueRefused("Enter a number of people from 1 to 10,000.")
    if edition is Edition.DESK and people != EDITION_SEATS[Edition.DESK]:
        raise ValueRefused(f"Desk always has {EDITION_SEATS[Edition.DESK]} people.")
    try:
        starts, ends = (date.fromisoformat(str(values.get(name))) for name in ("starts", "ends"))
    except ValueError as error:
        raise ValueRefused("Enter the first day and the last day.") from error
    if ends < starts:
        raise ValueRefused("The last day must not be before the first day.")
    if (ends.year, ends.month, ends.day) > (starts.year + _LONGEST_YEARS, starts.month, starts.day):
        raise ValueRefused(f"A license file runs for {_LONGEST_YEARS} years at most.")
    return LicenseFile(
        id=uuid4(), customer=customer.strip(), edition=edition, seats=people,
        starts=starts, ends=ends, issued=date.today(),
    )


class LicenseFolder:
    def __init__(self, path: Path) -> None:
        self.path = path

    def prepare(self) -> None:
        self.path.mkdir(mode=0o700, parents=True, exist_ok=True)

    def make(self, found: LicenseFile, key: Ed25519PrivateKey) -> StoredFile:
        text = signed_text(found, key)
        name = f"{_slug(found.customer)}-{found.edition.value}-{found.starts}-{found.id.hex[:8]}"
        write_new(self.path / (name + SUFFIX), text)
        return StoredFile(name + SUFFIX, text, found, not is_production(text))

    def read(self) -> tuple[list[StoredFile], list[str]]:
        """Each license file, the newest first, and the names that are not license files."""

        stored: list[tuple[int, StoredFile]] = []
        unreadable: list[str] = []
        for path in sorted(self.path.glob("*" + SUFFIX)):
            try:
                text = path.read_text().strip()
                found = verify(text, license_file.accepted_keys("development"))
            except (LicenseInvalid, OSError, UnicodeDecodeError):
                unreadable.append(path.name)
                continue
            item = StoredFile(path.name, text, found, not is_production(text))
            stored.append((path.stat().st_mtime_ns, item))
        stored.sort(key=lambda entry: entry[0], reverse=True)
        return [item for _, item in stored], unreadable

    def find(self, file_id: UUID) -> StoredFile | None:
        return next((item for item in self.read()[0] if item.found.id == file_id), None)


def _slug(customer: str) -> str:
    plain = unicodedata.normalize("NFKD", customer).encode("ascii", "ignore").decode().lower()
    return re.sub(r"[^a-z0-9]+", "-", plain).strip("-")[:40].strip("-") or "customer"
