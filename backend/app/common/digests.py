"""The digest of a JSON value whose bytes never change."""

import json
from hashlib import sha256


def canonical_json_sha256(value: object) -> str:
    """SHA-256 of the value with sorted keys and no spaces.

    Publications and import previews store or compare this digest, so its bytes must stay
    the same. Digests with other separators or defaults keep their own code.
    """

    return sha256(json.dumps(value, sort_keys=True, separators=(",", ":")).encode()).hexdigest()
