"""Open the local page that makes license files (spec docs/specs/cloud-accounts.md, P13).

Run from `backend/` on the owner's own computer, never on a server:

    uv run python -m operations.license_page

The page is only for this computer. The files go to `~/.config/slateops-license/files`.
The key is never printed and never leaves this command. Press Ctrl+C to stop.
"""

import argparse
import sys
import webbrowser
from collections.abc import Sequence
from pathlib import Path

from operations.licenses.files import DEFAULT_FOLDER, DEFAULT_KEY_FILE, KeyUnavailable, load_key
from operations.licenses.page import page_server


def _arguments(argv: Sequence[str] | None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--key-file", type=Path, default=DEFAULT_KEY_FILE)
    parser.add_argument("--folder", type=Path, default=DEFAULT_FOLDER)
    parser.add_argument("--port", type=int, default=0, help="default: a free port")
    parser.add_argument("--no-browser", action="store_true")
    return parser.parse_args(argv)


def main(argv: Sequence[str] | None = None) -> int:
    args = _arguments(argv)
    try:
        key = load_key(args.key_file)
    except KeyUnavailable as error:
        print(error, file=sys.stderr)
        return 2
    server = page_server(key, args.folder, args.port)
    print(f"The license page is open at {server.opening_address}")
    print("Press Ctrl+C to stop it.", flush=True)
    if not args.no_browser:
        webbrowser.open(server.opening_address)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
