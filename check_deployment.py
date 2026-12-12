"""Compare the public Pages response with the bytes checked before deployment."""

import hashlib
import json
import os
import tempfile
import threading
import time
from functools import partial
from http.client import HTTPException
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.request import urlopen

from build_site import HERE, SITE, anchor, check_manifest, metadata_expiry, root_environment


def compare_target(manifest, verified):
    if json.loads(verified) != manifest:
        raise ValueError(f"{manifest['swarm']}: signed target differs from the intended manifest")


def verify_build():
    from forgemesh import config, registry

    cfg = json.loads((HERE / "swarms.json").read_bytes())
    portal = json.loads((SITE / "data/portal.json").read_bytes())
    deadlines = {s["swarm"]: s["metadata_expires"] for s in portal["swarms"]}
    trust = anchor()
    if not trust or portal['anchor'] != trust or f"\n{trust['sha256']}\n" not in (HERE / "README.md").read_text():
        raise ValueError("Build root differs from the announced trust anchor")
    handler = partial(SimpleHTTPRequestHandler, directory=SITE)
    with ThreadingHTTPServer(("127.0.0.1", 0), handler) as server, tempfile.TemporaryDirectory() as cache:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        base = f"http://127.0.0.1:{server.server_port}"
        try:
            for card in cfg["swarms"]:
                manifest = check_manifest(card, cfg["protocol"])
                config.validate(manifest, "manifest")
                # Publication must authenticate signed revocations that a join command correctly rejects.
                verified = registry.fetch_verified(f"{base}/metadata/", f"{base}/targets/", trust['sha256'],
                                                   card["swarm"], "manifest.json", Path(cache))
                compare_target(manifest, verified)
                swarm = card["swarm"]
                if deadlines[swarm] != metadata_expiry(swarm, Path(cache) / "metadata"):
                    raise ValueError(f"{swarm}: invitation expiry differs from verified metadata")
            metadata = Path(cache) / 'metadata'
            current = json.loads((metadata / 'root.json').read_bytes())['signed']
            if current != json.loads((SITE / 'metadata/root.json').read_bytes())['signed']:
                raise ValueError('Published root differs from verified root')
            for version in range(1, current['version'] + 1):
                root = json.loads((metadata / 'root_history' / f'{version}.root.json').read_bytes())
                if root_environment(root['signed']) != trust['environment']:
                    raise ValueError('Root rotation cannot switch trust environments')
        finally:
            server.shutdown()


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
        verify_build()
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
