"""Build the static portal data from the swarm list, the TUF metadata and the swarms' state branches.

Usage: python build_site.py [--offline]
Writes site/data/portal.json. Numbers come only from real state files; when a
swarm has no state yet, its counters are null and the portal shows "no data".
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import urllib.request
from datetime import datetime, timezone
from http.client import HTTPException
from pathlib import Path

import check_callers

HERE = Path(__file__).resolve().parent
SITE = HERE / "site"
LEASED_OR_REVIEW = {"CLAIMED", "IN_PROGRESS", "CHANGES_REQUESTED", "SUBMITTED", "VALIDATING", "READY_TO_MERGE"}
LOGIN = re.compile(r"[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?\Z")


def _fetch_state_json(repo_url: str, filename: str) -> dict | None:
    owner_repo = repo_url.removeprefix("https://github.com/")
    url = f"https://raw.githubusercontent.com/{owner_repo}/forgemesh-state/{filename}"
    try:
        with urllib.request.urlopen(url, timeout=30) as r:
            raw = r.read(8 * 1024 * 1024 + 1)
            if len(raw) > 8 * 1024 * 1024:
                return None
            data = json.loads(raw)
            return data if isinstance(data, dict) else None
    except (OSError, HTTPException, ValueError, RecursionError):
        return None


def valid_projection(data: dict | None) -> bool:
    if not data or type(data.get("version")) is not int or data["version"] != 1 or type(data.get("paused")) is not bool:
        return False
    try:
        datetime.strptime(data.get("clock"), "%Y-%m-%dT%H:%M:%SZ")
    except (TypeError, ValueError):
        return False
    return True


def fetch_state(repo_url: str) -> dict | None:
    state = _fetch_state_json(repo_url, "state.json")
    if not valid_projection(state) or not isinstance(state.get("tasks"), dict):
        return None
    for task in state["tasks"].values():
        if not isinstance(task, dict) or not all(isinstance(task.get(k), str) for k in ("status", "display_status")):
            return None
        if task.get("claimant") is not None and not isinstance(task["claimant"], str):
            return None
        sub = task.get("submission")
        if sub is not None and (not isinstance(sub, dict) or not isinstance(sub.get("at", ""), str)):
            return None
        votes = task.get("votes", {})
        if not isinstance(votes, dict) or not all(isinstance(v, dict) for v in votes.values()):
            return None
    return state


def fetch_dashboard(repo_url: str) -> dict | None:
    dash = _fetch_state_json(repo_url, "dashboard.json")
    if not valid_projection(dash) or not isinstance(dash.get("counts"), dict):
        return None
    if not all(type(n) is int and n >= 0 for n in [*dash["counts"].values(), dash.get("active_participants", 0)]):
        return None
    return dash


def summarise(state: dict | None, dashboard: dict | None = None) -> dict | None:
    if not state and not dashboard:
        return None
    if not state and dashboard:
        return {
            "as_of": None,  # Counts alone cannot confirm the current project policy.
            "paused": dashboard.get("paused", False),
            "counts": dashboard["counts"],
            "active_participants": dashboard.get("active_participants", 0),
            "oldest_in_validation": dashboard.get("oldest_submission"),
            "tasks": [],
        }
    counts: dict[str, int] = {}
    tasks = []
    oldest = None
    for tid, t in sorted(state["tasks"].items()):
        s = t["display_status"]
        tasks.append({"id": tid, "status": s})
        counts[s] = counts.get(s, 0) + 1
        if s in ("SUBMITTED", "VALIDATING") and t.get("submission"):
            at = t["submission"].get("at")
            if at:
                oldest = min(oldest or at, at)
    claimants = {t["claimant"].lower() for t in state["tasks"].values() if t["status"] in LEASED_OR_REVIEW and t.get("claimant")}
    # Raw GitHub may cache the two projections for different lengths of time.
    paused = state.get("paused", False) or (dashboard or {}).get("paused", False)
    if dashboard and dashboard.get("clock") == state.get("clock"):
        counts = dashboard["counts"]
        oldest = dashboard.get("oldest_submission", oldest)
        active = dashboard.get("active_participants", len(claimants))
    else:
        active = len(claimants)
    return {"as_of": state.get("clock"), "paused": bool(paused), "counts": counts,
            "active_participants": active, "oldest_in_validation": oldest, "tasks": tasks}


def leaderboard(swarms):
    people = {}

    def credit(login, project, task, pr, kind):
        if not isinstance(login, str) or not LOGIN.fullmatch(login):
            return
        row = people.setdefault(login.lower(), {"login": login, "merged": 0, "validations": 0, "projects": {}})
        counts = row["projects"].setdefault(project, {"merged": 0, "validations": 0, "evidence": []})
        row[kind] += 1
        counts[kind] += 1
        counts["evidence"].append({"task": task, "pr": pr, "kind": kind})

    for project, state in swarms:
        if state is None:
            continue
        seen = set()
        for tid, task in sorted(state["tasks"].items()):
            sub = task.get("submission") or {}
            pr, sha, author = sub.get("pr"), sub.get("head_sha"), sub.get("author")
            if (task["status"] != "MERGED" or sub.get("audit") != [] or type(pr) is not int or pr <= 0
                    or pr in seen or not sha or not isinstance(author, str) or not LOGIN.fullmatch(author)):
                continue
            seen.add(pr)
            credit(author, project, tid, pr, "merged")
            validators = {author.lower()}
            for voter, vote in sorted(task.get("votes", {}).items()):
                if voter.lower() not in validators and vote.get("verdict") == "pass" and vote.get("sha") == sha:
                    validators.add(voter.lower())
                    credit(voter, project, tid, pr, "validations")
    return sorted(people.values(), key=lambda row: (-row["merged"], -row["validations"], row["login"].lower()))


def root_environment(signed: dict, targets=None, swarms=None) -> str:
    env = signed.get('x-forgemesh', {}).get('environment', 'production')
    if env not in ('development', 'production') or signed['consistent_snapshot'] is not True:
        raise ValueError('Unknown trust environment or inconsistent snapshot policy')
    public = set()

    def check_keys(role, spec, keys):
        for keyid in spec['keyids']:
            key = keys[keyid]['keyval']['public'].strip()
            if re.fullmatch('[a-fA-F0-9]+', key):
                key = key.lower()
            if not key or key in public:
                raise ValueError(f'{role}: missing or reused public key')
            public.add(key)

    for role, count, threshold in [('root', 3, 2), ('targets', 1, 1), ('snapshot', 1, 1), ('timestamp', 1, 1)]:
        spec = signed['roles'][role]
        if len(spec['keyids']) != count or spec['threshold'] != threshold:
            raise ValueError(f'{role}: expected {threshold}-of-{count} signing policy')
        check_keys(role, spec, signed['keys'])
    if targets is not None:
        delegated = targets['delegations']
        roles = delegated['roles']
        if (targets['targets'] or not swarms or len(roles) != len(swarms)
                or {r['name'] for r in roles} != swarms or 'succinct_roles' in delegated):
            raise ValueError('Expected exactly one delegation per listed swarm and no direct targets')
        for spec in roles:
            name = spec['name']
            if (spec.get('paths') != [f'swarms/{name}/*'] or spec['terminating'] is not True
                    or not 1 <= spec['threshold'] <= len(spec['keyids'])):
                raise ValueError(f'{name}: invalid swarm delegation')
            check_keys(name, spec, delegated['keys'])
    return env


def anchor() -> dict | None:
    root = SITE / "metadata" / "1.root.json"
    if not root.exists():
        return None
    data = root.read_bytes()
    env = root_environment(json.loads(data)['signed'])
    return {"sha256": hashlib.sha256(data).hexdigest(), "environment": env}


def metadata_expiry(swarm: str, meta: Path | None = None) -> str:
    if meta is None:
        meta = SITE / 'metadata'
    roles = ('root', 'timestamp', 'snapshot', 'targets', swarm)
    dates = [json.loads((meta / f'{role}.json').read_bytes())['signed']['expires'] for role in roles]
    return min(dates, key=lambda date: datetime.strptime(date, '%Y-%m-%dT%H:%M:%SZ'))


def check_manifest(card: dict, protocol: int) -> dict:
    """Check build inputs for drift. The TUF client still verifies signatures and expiry."""
    swarm = card["swarm"]
    if not re.fullmatch(r"[a-z][a-z0-9-]{1,31}", swarm):
        raise ValueError("invalid swarm ID")
    role = json.loads((SITE / "metadata" / f"{swarm}.json").read_bytes())["signed"]
    target = role["targets"][f"swarms/{swarm}/manifest.json"]
    digest = target["hashes"]["sha256"]
    if not re.fullmatch(r"[0-9a-f]{64}", digest):
        raise ValueError(f"{swarm}: invalid manifest digest")
    raw = (SITE / "targets" / "swarms" / swarm / f"{digest}.manifest.json").read_bytes()
    if len(raw) != target["length"] or hashlib.sha256(raw).hexdigest() != digest:
        raise ValueError(f"{swarm}: delegated target does not match metadata")
    manifest = json.loads(raw)
    if manifest != json.loads((HERE / "manifests" / f"{swarm}.json").read_bytes()):
        raise ValueError(f"{swarm}: manifest edits have not been signed")
    for field in ("swarm", "codename", "repository", "status", "upstream"):
        if card.get(field) != manifest.get(field):
            raise ValueError(f"{swarm}: portal and manifest disagree on {field}")
    if protocol != manifest["protocol"]:
        raise ValueError(f"{swarm}: protocol mismatch")
    return manifest


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--offline", action="store_true", help="do not fetch state branches")
    args = ap.parse_args()
    cfg = json.loads((HERE / "swarms.json").read_text())
    out = {"generated_at": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"), "registry_url": cfg["registry_url"],
           "protocol": cfg["protocol"], "anchor": anchor(), "swarms": []}
    states = []
    for s in cfg["swarms"]:
        manifest = check_manifest(s, cfg["protocol"])
        state = None if args.offline else fetch_state(s["repository"])
        dashboard = None if args.offline else fetch_dashboard(s["repository"])
        verified = False
        if state and manifest["status"] not in {"paused", "revoked"}:
            try:
                check_callers.check(manifest, os.getenv("NEXUS_REF"))
                verified = True
            except (OSError, HTTPException, ValueError) as error:
                print(f"{s['swarm']}: invitation disabled: {error}")
        states.append((s["swarm"], state))
        out["swarms"].append({**s, "caller_verified": verified, "metadata_expires": metadata_expiry(s["swarm"]),
                              "stats": summarise(state, dashboard)})
    out["leaderboard"] = leaderboard(states)
    (SITE / "data").mkdir(parents=True, exist_ok=True)
    (SITE / "data" / "portal.json").write_text(json.dumps(out, indent=2) + "\n")
    print(f"wrote site/data/portal.json ({len(out['swarms'])} swarms, anchor={'yes' if out['anchor'] else 'none'})")


if __name__ == "__main__":
    main()
