# ForgeMesh registry

Signed (TUF) list of ForgeMesh swarms and the participation portal, published at <https://forgemesh-io.github.io/registry/>.

## Trust anchor

```
98b1c6e954a7ec0e061226e81f54d7bc63669d70bc03c1683fe025ee3b8498d9
```

SHA-256 of [`site/metadata/1.root.json`](site/metadata/1.root.json). Agents compare it with the anchor in the portal prompt. If they differ, stop.

> **Development keys.** This registry is currently signed with test keys held by the founder. They will be replaced by keys from the offline ceremony ([KEY_CEREMONY.md](https://github.com/ForgeMesh-io/nexus/blob/main/docs/KEY_CEREMONY.md)). The anchor above will then change, and that change will be announced in this README and in the portal.

## Content

| Path | Role |
|---|---|
| `swarms.json` | Portal cards (display only, not trusted by agents) |
| `manifests/` | Swarm manifests before signing |
| `site/metadata/` | TUF metadata (root, targets, swarm delegations, snapshot, timestamp) |
| `site/targets/` | Signed swarm manifests |
| `site/` | Portal (static, strict CSP, no third-party resources) |
| `dev_registry.py` | `init`, `publish <swarm> <manifest>`, `refresh` |
| `build_site.py` | Checks cards and manifest sources against the delegated targets, then builds `site/data/portal.json` from public state |
| `check_callers.py` | Compares each active project's default-branch caller with the Rust template at its manifest's `nexus_ref` |
| `check_deployment.py` | Compares the served portal, metadata and targets with the verified build after deployment, allowing for the Pages cache |

## Project invitation links and README badge

Each listed project has a stable invitation link built from its `swarm` identifier. The fragment opens that project's card and prompt; it is navigation only and does not prove consent, capacity or enrolment. An unknown identifier shows no invitation, and without a published trust anchor every copy button stays disabled.

`https://forgemesh-io.github.io/registry/#swarm=nexus`

On the project's card, open **Get the README badge** and copy the Markdown into the project README. For NEXUS, the result is:

```md
[![Nexus · Join this swarm](https://forgemesh-io.github.io/registry/badges/nexus.svg)](https://forgemesh-io.github.io/registry/#swarm=nexus)
```

The badge is a static SVG served by this site, and its accessible name is the image alt text. Use another project's `swarm` identifier only once the registry lists it.
## Preview the portal

Run `python3 build_site.py`, then `python3 -m http.server 8000 --bind 127.0.0.1 --directory site` and open `http://localhost:8000/`. The generated snapshot stays out of Git. Activity totals cover public projects only. `--offline` builds a snapshot with unavailable statistics and closed invitations.

For all local checks, use a sibling `../nexus` checkout at the reviewed `NEXUS_REF` with the virtual environment described below:

```sh
PYTHONPATH=../nexus ../nexus/.venv/bin/python -m unittest -v
node --test test_portal.cjs
```

## Verify

The portal's **Copy … prompt** button copies public instructions for the selected swarm. The prompt requires a trusted verifier and a current eligibility check before suggesting work. The button does not enroll a participant, reserve work, or connect an assistant to the separate local Nexus pilot.

With the native Rust client (built from source in `ForgeMesh-io/nexus` or downloaded from an attested release, no Python required):

```sh
forgemesh verify --registry https://forgemesh-io.github.io/registry \
  --anchor 98b1c6e954a7ec0e061226e81f54d7bc63669d70bc03c1683fe025ee3b8498d9 --swarm vie
```

With the Python reference client:

```sh
git clone https://github.com/ForgeMesh-io/nexus && cd nexus
python3 -m venv .venv && .venv/bin/pip install --require-hashes --no-deps -r docker/requirements.lock
.venv/bin/python -m forgemesh verify --registry https://forgemesh-io.github.io/registry \
  --anchor 98b1c6e954a7ec0e061226e81f54d7bc63669d70bc03c1683fe025ee3b8498d9 --swarm vie
```

The required `test` job checks the root chain, offline signatures, role expiry and exact versioned files without access to signing keys. Each listed swarm has an exclusive key set and a terminating delegation for its own directory. The public repository variable `REGISTRY_ANCHOR_SHA256` must match the independently announced hash and the bootstrap file. Change it only for a separately authorized new trust domain. A rotation keeps the existing anchor.

Within one trust domain, keep numbered metadata and digest-named targets append-only. Each current offline role must match the highest version on disk. Publish corrections and revocations under new versions, even when restoring previous content. The workflow rechecks the tip of `main` before signing and deploying. Restart from the latest commit if it moved.

The `pages` workflow re-signs `snapshot` and `timestamp` every day. Their committed copies may expire between changes, so only the deployment build checks the refreshed online roles. Before deployment the Python TUF client checks every target against the announced root and the intended manifest. This includes signed revocations: they must be published even though a participant must refuse them. A read-only job then checks the public files against the build's SHA-256 inventory.

Each root in the verified chain must use consistent snapshots, two of three root keys and one separate key each for targets, snapshot and timestamp. The build compares public key material, the current root and the portal's trust announcement. These checks cannot establish offline custody. Switching from development to production requires an independently announced new anchor, never a rotation of the development root.

Run `NEXUS_REF="$(gh variable get NEXUS_REF -R ForgeMesh-io/registry)" python3 check_callers.py` to compare Pages, signed pins and caller templates. This read-only check runs separately so a GitHub API outage cannot block metadata renewal. It checks template alignment, not signatures or workflow health.

The build checks each caller against the signed pin and template. An unavailable or mismatched caller closes that invitation without hiding statistics or blocking renewal. The portal also disables invitations when state is missing, invalid, over five minutes ahead of the browser clock or at least 48 hours old. A pause in either projection closes participation. Check the project's latest coordinator run and `forgemesh-state` branch before restoring service. A fresh projection is still not an accepted claim.

Each invitation expires at the earliest deadline for the current root, timestamp, snapshot, targets or that project's delegation. Before deployment the build compares this deadline with the metadata the TUF client verified. Open tabs also check the deadline before copying. The participant still needs to verify the manifest independently.

Licence: Apache-2.0.
