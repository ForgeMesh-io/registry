import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import check_callers
import build_site
from build_site import check_manifest, fetch_dashboard, fetch_state, leaderboard, summarise


class PortalTests(unittest.TestCase):
    def test_offline_review_requires_latest_numbered_role_even_with_valid_signatures(self):
        import shutil
        import check_deployment

        pin = build_site.anchor()['sha256']
        with tempfile.TemporaryDirectory() as tmp:
            site = shutil.copytree(build_site.SITE, Path(tmp) / 'site')
            meta = site / 'metadata'
            with patch.object(build_site, 'SITE', site), patch.object(check_deployment, 'SITE', site):
                for role in ('root', 'targets', 'nexus'):
                    with self.subTest(role=role):
                        newer = meta / f'1000.{role}.json'
                        newer.write_bytes((meta / f'{role}.json').read_bytes())
                        try:
                            with self.assertRaisesRegex(ValueError, 'latest'):
                                check_deployment.verify_offline(pin)
                        finally:
                            newer.unlink()

    def test_offline_review_rejects_an_invalid_signature_or_versioned_copy(self):
        import shutil
        import check_deployment
        from tuf.api.exceptions import UnsignedMetadataError

        pin = build_site.anchor()['sha256']
        with tempfile.TemporaryDirectory() as tmp:
            site = shutil.copytree(build_site.SITE, Path(tmp) / 'site')
            meta = site / 'metadata'
            for name in ('snapshot', 'timestamp'):
                (meta / f'{name}.json').unlink()
            with patch.object(build_site, 'SITE', site), patch.object(check_deployment, 'SITE', site):
                check_deployment.verify_offline(pin)
                with self.assertRaisesRegex(ValueError, 'anchor'):
                    check_deployment.verify_offline('0' * 64)
                path = meta / 'nexus.json'
                data = json.loads(path.read_bytes())
                data['signatures'][0]['sig'] = '00' * 64
                path.write_text(json.dumps(data))
                with self.assertRaisesRegex(ValueError, 'versioned'):
                    check_deployment.verify_offline(pin)
                (meta / f"{data['signed']['version']}.nexus.json").write_bytes(path.read_bytes())
                with self.assertRaises(UnsignedMetadataError):
                    check_deployment.verify_offline(pin)

    def test_delegations_are_exclusive_to_their_own_swarm(self):
        meta = build_site.SITE / 'metadata'
        root = json.loads((meta / 'root.json').read_bytes())['signed']
        targets = json.loads((meta / 'targets.json').read_bytes())['signed']
        swarms = {'nexus', 'vie', 'orbis'}
        for change in ('broad', 'shared', 'online', 'extra', 'shadow', 'missing'):
            data = json.loads(json.dumps(targets))
            delegations = data['delegations']
            first, second, _ = delegations['roles']
            if change == 'broad':
                first['paths'] = ['swarms/*']
            elif change == 'shared':
                delegations['keys'][first['keyids'][0]] = delegations['keys'][second['keyids'][0]]
            elif change == 'online':
                delegations['keys'][first['keyids'][0]] = root['keys'][root['roles']['snapshot']['keyids'][0]]
            elif change == 'extra':
                delegations['roles'].append({**first, 'name': 'other'})
            elif change == 'shadow':
                data['targets']['swarms/nexus/manifest.json'] = {}
            else:
                delegations['roles'].pop()
            with self.subTest(change=change), self.assertRaises(ValueError):
                build_site.root_environment(root, data, swarms)

    def test_root_policy_rejects_weakened_threshold_or_shared_key_material(self):
        signed = json.loads((build_site.SITE / 'metadata/1.root.json').read_bytes())['signed']
        with tempfile.TemporaryDirectory() as tmp, patch.object(build_site, 'SITE', Path(tmp)):
            path = Path(tmp) / 'metadata/1.root.json'
            path.parent.mkdir()
            for change in ('threshold', 'duplicate', 'online', 'snapshot', 'unknown'):
                root = json.loads(json.dumps(signed))
                roles = root['roles']
                first, second, _ = roles['root']['keyids']
                if change == 'threshold':
                    roles['root']['threshold'] = 1
                elif change == 'duplicate':
                    root['keys'][second] = root['keys'][first]
                elif change == 'online':
                    roles['timestamp']['keyids'] = roles['targets']['keyids']
                elif change == 'snapshot':
                    root['consistent_snapshot'] = False
                else:
                    root['x-forgemesh'] = {'environment': 'staging'}
                path.write_text(json.dumps({'signed': root}))
                with self.subTest(change=change), self.assertRaises(ValueError):
                    build_site.anchor()

    def test_invitations_expire_with_the_first_required_role_per_swarm(self):
        with tempfile.TemporaryDirectory() as tmp, patch.object(build_site, 'SITE', Path(tmp)):
            meta = Path(tmp) / 'metadata'
            meta.mkdir()
            roles = {'1.root': 1, 'root': 8, 'targets': 7, 'snapshot': 6, 'timestamp': 5, 'nexus': 3, 'vie': 9}
            for role, day in roles.items():
                (meta / f'{role}.json').write_text(json.dumps({'signed': {'expires': f'2030-01-0{day}T00:00:00Z'}}))
            self.assertEqual(build_site.metadata_expiry('nexus'), '2030-01-03T00:00:00Z')
            self.assertEqual(build_site.metadata_expiry('vie'), '2030-01-05T00:00:00Z')
            (meta / 'root.json').write_text('{"signed":{"expires":"2030-01-02T00:00:00Z"}}')
            self.assertEqual(build_site.metadata_expiry('vie'), '2030-01-02T00:00:00Z')

    def test_publication_requires_exact_signed_content_even_for_revocations(self):
        import check_deployment

        card = json.loads((build_site.HERE / "swarms.json").read_bytes())["swarms"][0]
        revoked = {**check_manifest(card, 1), "status": "revoked"}
        check_deployment.compare_target(revoked, json.dumps(revoked).encode())
        for change in ({"status": "alpha"}, {"nexus_ref": "0" * 40}, {"swarm": "other"}):
            with self.assertRaisesRegex(ValueError, "signed target"):
                check_deployment.compare_target(revoked, json.dumps({**revoked, **change}).encode())

    def test_deployment_check_rejects_stale_pages_or_missing_delegated_target(self):
        import check_deployment

        with tempfile.TemporaryDirectory() as tmp:
            site = Path(tmp)
            for path in ("metadata/timestamp.json", "targets/swarms/test/current.manifest.json", "data/portal.json", "app.js", "index.html"):
                (site / path).parent.mkdir(parents=True, exist_ok=True)
                (site / path).write_text("current")
            expected = check_deployment.inventory(site)
            check_deployment.verify(site.as_uri(), expected)
            for path in ("data/portal.json", "metadata/timestamp.json", "app.js", "index.html"):
                (site / path).write_text("stale")
                with self.assertRaisesRegex(ValueError, path):
                    check_deployment.verify(site.as_uri(), expected)
                (site / path).write_text("current")
            (site / "targets/swarms/test/current.manifest.json").unlink()
            with self.assertRaises(OSError):
                check_deployment.verify(site.as_uri(), expected)

    def test_only_projects_with_confirmed_callers_offer_invitations(self):
        state = {"clock": "2026-12-12T02:00:00Z", "paused": False, "tasks": {}}
        template = "uses: workflow@__NEXUS_SHA__\nnexus-ref: __NEXUS_SHA__"
        def public(path):
            if "/templates/" in path:
                return template
            if "/anyps5/" in path:
                raise TimeoutError()
            if "/vie/" in path:
                return "unrelated workflow"
            pin = json.loads((build_site.HERE / 'manifests/nexus.json').read_bytes())["nexus_ref"]
            return template.replace("__NEXUS_SHA__", pin)

        with patch("check_callers.read_public", side_effect=public), patch("build_site.fetch_state", return_value=state), \
                patch("build_site.fetch_dashboard", return_value=None), patch("sys.argv", ["build_site.py"]), \
                patch.object(Path, "write_text") as write:
            build_site.main()
        cards = json.loads(write.call_args.args[0])["swarms"]
        self.assertTrue(all(s.get('metadata_expires') for s in cards))
        self.assertEqual({s["swarm"]: s.get("caller_verified") for s in cards},
                         {"nexus": True, "orbis": False, "vie": False})
        self.assertTrue(all(s["stats"]["as_of"] == state["clock"] for s in cards))

    def test_invalid_project_data_cannot_stop_renewal_or_open_an_invitation(self):
        state = {"version": 1, "clock": "2026-12-12T02:00:00Z", "paused": False, "tasks": {}}
        task = {"status": "AVAILABLE", "display_status": "AVAILABLE"}
        with patch("build_site._fetch_state_json") as fetch:
            for change in [{"version": 2}, {"paused": None}, {"clock": "2026-02-31T02:00:00Z"},
                           {"tasks": {"T": None}}, {"tasks": {"T": {**task, "votes": {"a": None}}}},
                           {"tasks": {"T": {**task, "submission": []}}}]:
                fetch.return_value = {**state, **change}
                self.assertIsNone(fetch_state("project"), change)
            fetch.return_value = {**state, "tasks": {"T": task}}
            self.assertEqual(fetch_state("project"), fetch.return_value)
            fetch.return_value = {**state, "counts": {"AVAILABLE": -1}}
            self.assertIsNone(fetch_dashboard("project"))

    def test_alignment_rejects_a_different_pages_toolchain(self):
        card = json.loads((Path(__file__).parent / 'swarms.json').read_text())["swarms"][0]
        with self.assertRaisesRegex(ValueError, "NEXUS_REF"):
            check_callers.check(check_manifest(card, 1), "0" * 40)

    def test_caller_must_match_both_pins_and_the_runtime(self):
        template = "jobs:\n  coordinate:\n    uses: workflow@__NEXUS_SHA__\n    with:\n      nexus-ref: __NEXUS_SHA__\n      rust-coordinator: true\n"
        pin = "b" * 40
        caller = template.replace("__NEXUS_SHA__", pin)
        self.assertTrue(check_callers.matches(template, "# caller\n" + caller, pin))
        legacy = "on:\n  pull_request_target:\n    types: [closed, synchronize]\n  schedule:\n" + template
        self.assertTrue(check_callers.matches(legacy, "on:\n  schedule:\n" + caller, pin))
        self.assertFalse(check_callers.matches(legacy, "on:\n  pull_request:\n  schedule:\n" + caller, pin))
        for changed in [caller.replace("@" + pin, "@main"), caller.replace(": " + pin, ": main"),
                        caller.replace("true", "false"), caller + "    secrets: inherit\n"]:
            self.assertFalse(check_callers.matches(template, changed, pin))

    def test_portal_cards_match_the_current_delegated_targets(self):
        config = json.loads((Path(__file__).parent / "swarms.json").read_text())
        for card in config["swarms"]:
            with self.subTest(swarm=card["swarm"]):
                manifest = check_manifest(card, config["protocol"])
                for field, value in [("repository", "https://github.com/wrong/repo"), ("status", "revoked")]:
                    with self.assertRaises(ValueError):
                        check_manifest({**card, field: value}, config["protocol"])
                with self.assertRaises(ValueError):
                    check_manifest(card, config["protocol"] + 1)
                self.assertEqual(manifest["swarm"], card["swarm"])

    def test_dashboard_cannot_reopen_a_paused_project_or_mix_revisions(self):
        state = {"clock": "2026-12-12T02:00:00Z", "paused": True, "tasks": {}}
        dash = {"clock": "2026-12-12T01:00:00Z", "paused": False, "counts": {"AVAILABLE": 5}}
        stats = summarise(state, dash)
        self.assertTrue(stats["paused"])
        self.assertEqual(stats["counts"], {})
        self.assertEqual(stats["as_of"], state["clock"])
        state["paused"], dash["paused"] = False, True
        self.assertTrue(summarise(state, dash)["paused"])

    def test_counts_and_credit_use_published_state_not_claim_volume(self):
        state = {"clock": "2026-01-01T00:00:00Z", "tasks": {
            "NX-0001": {"status": "MERGED", "display_status": "MERGED", "claimant": "AlIce",
                "submission": {"pr": 8, "author": "AlIce", "head_sha": "a", "audit": []},
                "votes": {"Bob": {"sha": "a", "verdict": "pass"}, "Eve": {"sha": "b", "verdict": "pass"}}},
            "NX-0002": {"status": "CLAIMED", "display_status": "CLAIMED", "claimant": "Bob"},
            "NX-0003": {"status": "MERGED", "display_status": "MERGED", "claimant": "Eve",
                "submission": {"pr": 9, "author": "Eve", "head_sha": "z", "audit": ["merged while SUBMITTED"]}},
            "NX-0004": {"status": "MERGED", "display_status": "MERGED",
                "submission": {"pr": 8, "author": "alice", "head_sha": "a", "audit": []}},
        }}
        stats = summarise(state)
        self.assertEqual(stats["active_participants"], 1)
        self.assertEqual(stats["counts"], {"MERGED": 3, "CLAIMED": 1})
        rows = leaderboard([("nexus", state), ("vie", None)])
        by_login = {r["login"].lower(): r for r in rows}
        self.assertEqual([(r["login"], r["merged"], r["validations"]) for r in rows], [("AlIce", 1, 0), ("Bob", 0, 1)])
        self.assertEqual(by_login["alice"]["projects"]["nexus"]["merged"], 1)
        self.assertEqual(by_login["bob"]["projects"]["nexus"]["validations"], 1)

    def test_unavailable_data_is_distinct_from_an_empty_swarm(self):
        self.assertIsNone(summarise(None))
        self.assertEqual(summarise({"tasks": {}})["tasks"], [])
        self.assertEqual(leaderboard([("nexus", None)]), [])

    def test_summarise_prefers_prebuilt_dashboard_projection_when_available(self):
        dash = {
            "version": 1,
            "clock": "2026-01-02T00:00:00Z",
            "paused": True,
            "counts": {"AVAILABLE": 4, "MERGED": 1},
            "active_participants": 2,
            "oldest_submission": None,
        }
        res = summarise(None, dash)
        self.assertEqual(res["counts"], {"AVAILABLE": 4, "MERGED": 1})
        self.assertTrue(res["paused"])
        self.assertEqual(res["active_participants"], 2)
        self.assertIsNone(summarise(None, {**dash, "paused": False})["as_of"])

if __name__ == "__main__":
    unittest.main()
