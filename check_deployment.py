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


def verify_offline(expected_anchor):
    """Check committed signing inputs without relying on the daily online renewal."""
    from forgemesh import config
    from tuf.api.metadata import Metadata

    trust = anchor()
    if (not trust or trust['sha256'] != expected_anchor
            or f'\n{expected_anchor}\n' not in (HERE / 'README.md').read_text()):
        raise ValueError('Unexpected registry trust anchor')
    meta = SITE / 'metadata'

    def load(role):
        raw = (meta / f'{role}.json').read_bytes()
        md = Metadata.from_bytes(raw)
        if raw != (meta / f'{md.signed.version}.{role}.json').read_bytes():
            raise ValueError(f'{role}: versioned metadata differs')
        if any(int(path.name.split('.')[0]) > md.signed.version for path in meta.glob(f'*.{role}.json')):
            raise ValueError(f'{role}: current metadata must be the latest version')
        if md.signed.is_expired() or md.signed.type != ('root' if role == 'root' else 'targets'):
            raise ValueError(f'{role}: expired or wrong metadata type')
        return md

    current = load('root')
    previous = None
    for version in range(1, current.signed.version + 1):
        root = Metadata.from_file(str(meta / f'{version}.root.json'))
        if (root.signed.version != version or root.signed.type != 'root'
                or root_environment(root.signed.to_dict()) != trust['environment']):
            raise ValueError('Invalid root rotation or change of trust environment')
        if previous:
            previous.verify_delegate('root', root.signed_bytes, root.signatures)
        root.signed.verify_delegate('root', root.signed_bytes, root.signatures)
        previous = root.signed

    cfg = json.loads((HERE / 'swarms.json').read_bytes())
    swarms = {card['swarm'] for card in cfg['swarms']}
    if len(swarms) != len(cfg['swarms']):
        raise ValueError('Duplicate swarm')
    targets = load('targets')
    current.signed.verify_delegate('targets', targets.signed_bytes, targets.signatures)
    root_environment(current.signed.to_dict(), targets.signed.to_dict(), swarms)
    for card in cfg['swarms']:
        name = card['swarm']
        config.validate(check_manifest(card, cfg['protocol']), 'manifest')
        delegated = load(name)
        targets.signed.verify_delegate(name, delegated.signed_bytes, delegated.signatures)
        if delegated.signed.delegations or set(delegated.signed.targets) != {f'swarms/{name}/manifest.json'}:
            raise ValueError(f'{name}: expected only its own manifest')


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
            root_environment(current, json.loads((metadata / 'targets.json').read_bytes())['signed'], set(deadlines))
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
