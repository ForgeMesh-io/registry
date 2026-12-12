"""Detect drift from the pinned Rust caller template without running swarm code."""

import json
import os
import re
from urllib.request import Request, urlopen

from build_site import HERE, check_manifest


def matches(template: str, caller: str, pin: str) -> bool:
    def lines(text):
        return [line for line in text.splitlines() if not line.lstrip().startswith("#")]

    if template.count("__NEXUS_SHA__") != 2:
        return False
    expected = template.replace("__NEXUS_SHA__", pin)
    # Older pinned templates include a PR trigger now restricted on public repositories.
    scheduled = re.sub(r"^  pull_request_target: *(?:#[^\n]*)?\n    types: \[closed, synchronize\]\n", "", expected, flags=re.M)
    return lines(caller) in (lines(expected), lines(scheduled))


def read_public(path: str) -> str:
    request = Request(f"https://api.github.com/repos/{path}", headers={"Accept": "application/vnd.github.raw+json"})
    with urlopen(request, timeout=20) as response:
        return response.read().decode()


def check(card: dict, protocol: int, pages_ref: str | None) -> None:
    manifest = check_manifest(card, protocol)
    if manifest["status"] in {"paused", "revoked"}:
        return
    pin = manifest["nexus_ref"]
    repo = manifest["repository"].removeprefix("https://github.com/")
    if not re.fullmatch(r"[0-9a-f]{40}", pin) or not re.fullmatch(r"[\w-]+/[\w.-]+", repo):
        raise ValueError("Invalid repository or coordinator commit")
    if pages_ref is not None and pages_ref != pin:
        raise ValueError(f"{repo}: Pages NEXUS_REF differs from {pin}")
    path = ".github/workflows/forgemesh.yml"
    template = read_public(f"ForgeMesh-io/nexus/contents/templates/swarm/{path}?ref={pin}")
    caller = read_public(f"{repo}/contents/{path}")
    if not matches(template, caller, pin):
        raise ValueError(f"{repo}: caller differs from the template at {pin}")
    print(f"{repo}: caller matches {pin}")


if __name__ == "__main__":
    config = json.loads((HERE / "swarms.json").read_bytes())
    for card in config["swarms"]:
        check(card, config["protocol"], os.getenv("NEXUS_REF"))
