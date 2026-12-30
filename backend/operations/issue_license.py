"""Write a signed license file for one customer (spec docs/specs/editions.md).

Run from `backend/`:

    uv run python -m operations.issue_license --customer "Acme Ltd" --edition office \
        --starts 2026-12-01 --ends 2026-12-31 --output acme-2026-12.slatelicense

The seats come from the edition: Office 25, Headquarters 100, Desk 2.

The private key is read from `--key-file` (default: the owner's production key in
`~/.config/slateops-license/`). The key is never printed. The output file must not exist.
"""

import argparse
import sys
from collections.abc import Sequence
from datetime import date
from pathlib import Path
from uuid import uuid4

from app.systems.manage.licensing.editions import Edition
from app.systems.manage.licensing.license_file import LicenseFile, LicenseInvalid
from operations.licenses.files import (
    DEFAULT_KEY_FILE,
    EDITION_SEATS,
    FILE_EDITIONS,
    KeyUnavailable,
    is_production,
    load_key,
    signed_text,
    write_new,
)


def _arguments(argv: Sequence[str] | None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--customer", required=True)
    parser.add_argument("--edition", required=True, choices=FILE_EDITIONS)
    parser.add_argument("--starts", required=True, type=date.fromisoformat)
    parser.add_argument("--ends", required=True, type=date.fromisoformat)
    parser.add_argument("--output", required=True, type=Path)
    parser.add_argument("--key-file", type=Path, default=DEFAULT_KEY_FILE)
    return parser.parse_args(argv)


def main(argv: Sequence[str] | None = None) -> int:
    args = _arguments(argv)
    try:
        key = load_key(args.key_file)
    except KeyUnavailable as error:
        print(error, file=sys.stderr)
        return 2
    found = LicenseFile(
        id=uuid4(), customer=args.customer.strip(), edition=Edition(args.edition),
        seats=EDITION_SEATS[Edition(args.edition)], starts=args.starts, ends=args.ends,
        issued=date.today(),
    )
    try:
        text = signed_text(found, key)
    except LicenseInvalid as error:
        print(f"Refused: {error}", file=sys.stderr)
        return 2
    try:
        write_new(args.output, text)
    except FileExistsError:
        print(f"Refused: {args.output} already exists.", file=sys.stderr)
        return 2
    kind = "production" if is_production(text) else "development (development and test only)"
    print(f"Wrote {args.output}: {found.edition.value}, {found.seats} seats, "
          f"{found.starts} to {found.ends}, {kind} key.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
