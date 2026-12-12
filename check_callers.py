"""Detect drift from the pinned Rust caller template without running swarm code."""

import json
import os
import re
from functools import cache
from urllib.request import urlopen


def matches(template: str, caller: str, pin: str) -> bool:
    def lines(text):
        return [line for line in text.splitlines() if not line.lstrip().startswith("#")]

    if template.count("__NEXUS_SHA__") != 2:
        return False
    expected = template.replace("__NEXUS_SHA__", pin)
    # Older pinned templates include a PR trigger now restricted on public repositories.
    scheduled = re.sub(r"^  pull_request_target: *(?:#[^\n]*)?\n    types: \[closed, synchronize\]\n", "", expected, flags=re.M)
    return lines(caller) in (lines(expected), lines(scheduled))


@cache
def read_public(path: str) -> str:
    with urlopen(f"https://raw.githubusercontent.com/{path}", timeout=20) as response:
        raw = response.read(1024 * 1024 + 1)
        if len(raw) > 1024 * 1024:
            raise ValueError("Workflow exceeds 1 MiB")
        return raw.decode()


def check(manifest: dict, pages_ref: str | None) -> None:
    pin = manifest["nexus_ref"]
    repo = manifest["repository"].removeprefix("https://github.com/")
    if not re.fullmatch(r"[0-9a-f]{40}", pin) or not re.fullmatch(r"[\w-]+/[\w.-]+", repo):
        raise ValueError("Invalid repository or coordinator commit")
    if pages_ref is not None and pages_ref != pin:
        raise ValueError(f"{repo}: Pages NEXUS_REF differs from {pin}")
    path = ".github/workflows/forgemesh.yml"
    template = read_public(f"ForgeMesh-io/nexus/{pin}/templates/swarm/{path}")
    caller = read_public(f"{repo}/HEAD/{path}")
    if not matches(template, caller, pin):
        raise ValueError(f"{repo}: caller differs from the template at {pin}")
    print(f"{repo}: caller matches {pin}")


if __name__ == "__main__":
    from build_site import HERE, check_manifest

    config = json.loads((HERE / "swarms.json").read_bytes())
    for card in config["swarms"]:
        manifest = check_manifest(card, config["protocol"])
        if manifest["status"] not in {"paused", "revoked"}:
            check(manifest, os.getenv("NEXUS_REF"))
