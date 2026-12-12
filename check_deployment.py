"""Compare the public Pages response with the bytes checked before deployment."""

import hashlib
import json
import os
import time
from http.client import HTTPException
from urllib.request import urlopen

from build_site import HERE, SITE


def inventory(site):
    return {path.relative_to(site).as_posix(): [path.stat().st_size, hashlib.sha256(path.read_bytes()).hexdigest()]
            for path in sorted(site.rglob("*")) if path.is_file() and not path.name.startswith(".")}


def verify(base, expected):
    if not expected:
        raise ValueError("Missing deployment inventory")
    for path, (size, digest) in expected.items():
        with urlopen(f"{base}/{path}", timeout=15) as response:
            data = response.read(size + 1)
        if hashlib.sha256(data).hexdigest() != digest:
            raise ValueError(f"Deployed file differs from build: {path}")


if __name__ == "__main__":
    if "PAGES_INVENTORY" not in os.environ:
        print(json.dumps(inventory(SITE)))
    else:
        base = json.loads((HERE / "swarms.json").read_bytes())["registry_url"].rstrip("/")
        expected = json.loads(os.environ["PAGES_INVENTORY"])
        # Pages may serve the previous deployment for ten minutes.
        deadline = time.monotonic() + 660
        while True:
            try:
                verify(base, expected)
                print(f"Verified {len(expected)} deployed files at {base}")
                break
            except (OSError, HTTPException, ValueError) as error:
                if time.monotonic() >= deadline:
                    raise
                print(f"Waiting for Pages: {error}", flush=True)
                time.sleep(30)
