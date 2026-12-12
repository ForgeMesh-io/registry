const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { test } = require("node:test");
const { runInNewContext } = require("node:vm");

const app = readFileSync(`${__dirname}/site/app.js`, "utf8");
const data = { registry_url: "https://example.test", protocol: 1, anchor: { sha256: "a".repeat(64) } };
const fresh = { as_of: new Date().toISOString() };
const verified = { caller_verified: true, metadata_expires: new Date(Date.now() + 86400000).toISOString() };

function evaluate(expression, fixtures) {
  return runInNewContext(`${app}\n${expression};`, {
    document: { getElementById: () => ({ addEventListener() {} }) },
    localStorage: { getItem: () => null },
    fetch: () => new Promise(() => {}),
    ...fixtures,
  });
}

function prompt(data, swarm) {
  return evaluate("promptFor(data, swarm)", { data, swarm: { ...verified, ...swarm } });
}

test("public prompts require verification, setup once, one task, and current eligibility", () => {
  for (const [slug, codename] of [["nexus", "NEXUS"], ["orbis", "ORBIS"], ["vie", "VIE"]]) {
    const swarm = { swarm: slug, codename, stats: fresh, repository: "https://github.com/unverified/project" };
    const text = prompt(data, swarm);
    const lines = text.split("\n");
    assert.match(lines[0], new RegExp(`${codename} \\(${slug}\\)`));
    assert.match(lines[1], /if no trusted verifier can run, stop without suggesting any task/i);
    assert.ok(text.includes(data.anchor.sha256));
    assert.ok(!text.includes(swarm.repository));
    assert.match(text, /nexus#development-verifier-pin/);
    const root = lines.findIndex((line) => /start at step 1.*cross-check.*registry README/i.test(line));
    const consent = lines.findIndex((line) => /all setup questions in one message.*before installing or running.*development registry/i.test(line));
    const autonomy = lines.findIndex((line) => /work on your own without asking me again/i.test(line));
    const manifest = lines.findIndex((line) => /verify the swarm manifest with a verifier/i.test(line));
    assert.ok(root >= 0 && root < consent && consent < autonomy && autonomy < manifest);
    assert.equal(lines.filter((line) => /\bask me\b/i.test(line)).length, 1);
    assert.match(lines[consent], /fork.*pull request/i);
    assert.doesNotMatch(text, /ask again|ask me about optional resources/i);
    assert.match(text, /unconfirmed resources as unavailable/i);
    assert.match(text, /never start a second mission/i);
    assert.match(text, /one eligible task/i);
    assert.match(text, /Rust.*no Python required/i);
    assert.match(text, /wait.*journal.*without.*reminder/i);
    assert.match(text, /stop after the coordinator accepts the submission/i);
    assert.match(text, /suggest a task only if[^\n]+verified the swarm manifest[^\n]+protected default branch[^\n]+live public journal/i);
    assert.match(text, /do not use examples in JOIN\.md or the portal as a substitute/i);
    assert.doesNotMatch(text, /NX-0006/);
    assert.equal(prompt({ ...data, anchor: null }, swarm), "No trust anchor is published. Stop here.");
  }
});

test("a swarm hash resolves to exactly that invitation", () => {
  const swarms = [{ swarm: "nexus", codename: "NEXUS", stats: fresh, ...verified }, { swarm: "vie", codename: "VIE", stats: fresh, ...verified }];
  const portal = { ...data, swarms };
  const invitation = (id) => evaluate("invitationFor(data, id)", { data: portal, id });
  assert.equal(invitation("vie").link, "https://example.test/#swarm=vie");
  assert.match(invitation("vie").prompt, /^Help me join ForgeMesh's VIE/);
  assert.equal(invitation("unknown"), null);
  const badge = evaluate("invitationFor(data, 'vie').badge", {
    data: { ...portal, registry_url: "https://example.test/registry/" },
  });
  assert.equal(badge, "[![Nexus · Join this swarm](https://example.test/registry/badges/nexus.svg)](https://example.test/registry/#swarm=vie)");
  assert.match(evaluate("invitationFor(data, 'nexus').prompt", { data: { ...portal, anchor: null } }),
    /No trust anchor/);
});

test("a paused, revoked or unverified project has no actionable invitation", () => {
  const project = { swarm: "vie", codename: "VIE", status: "alpha", stats: fresh };
  for (const change of [{ status: "paused" }, { status: "revoked" }, { stats: { paused: true } },
                        { caller_verified: false }, { caller_verified: undefined }]) {
    assert.equal(prompt(data, { ...project, ...change }), "Participation is closed for this project.");
  }
});

test("fresh state cannot extend expired or missing signed metadata", () => {
  for (const metadata_expires of [undefined, null, "invalid", new Date().toISOString()]) {
    assert.doesNotMatch(prompt(data, { swarm: "vie", stats: fresh, metadata_expires }), /Help me join/);
  }
});

test("missing, invalid, future or expired coordinator clocks cannot invite a participant", () => {
  const day = 86400000;
  const at = (days) => ({ as_of: new Date(Date.now() + days * day).toISOString() });
  for (const stats of [null, {}, { as_of: "invalid" }, at(1), at(-2), at(-7)]) {
    assert.doesNotMatch(prompt(data, { swarm: "orbis", stats }), /Help me join/);
  }
  assert.match(prompt(data, { swarm: "vie", stats: at(-1.5) }), /Help me join/);
});

test("the static README badge and its snippet are accessible and point to NEXUS", () => {
  const svg = readFileSync(`${__dirname}/site/badges/nexus.svg`, "utf8");
  assert.match(svg, /role="img"/);
  assert.match(svg, /<title[^>]*>Nexus · Join this swarm<\/title>/);
  assert.match(svg, /<desc[^>]*>/);
  const snippet = "[![Nexus · Join this swarm](https://forgemesh-io.github.io/registry/badges/nexus.svg)]"
    + "(https://forgemesh-io.github.io/registry/#swarm=nexus)";
  assert.ok(readFileSync(`${__dirname}/README.md`, "utf8").includes(snippet));
});
test("global totals use published counts and report incomplete coverage", () => {
  const swarms = [
    { stats: { counts: { AVAILABLE: 2, EXPIRED: 1, BLOCKED: 2, MERGED: 1 } } },
    { stats: { counts: { AVAILABLE: 4, SUBMITTED: 1, VALIDATING: 2, MERGED: 3 } } },
    { stats: null },
  ];
  const summary = (swarms) => JSON.parse(evaluate("JSON.stringify(networkStats(swarms))", { swarms }));
  assert.deepEqual(summary(swarms), { reporting: 2, tasks: 16, available: 7, inValidation: 3, merged: 4 });
  assert.equal(summary(swarms.slice(-1)).reporting, 0);
  assert.deepEqual(summary([{ stats: { counts: {} } }]), {
    reporting: 1, tasks: 0, available: 0, inValidation: 0, merged: 0,
  });
});

test("portal HTML preserves strict CSP, reviewed cases, manual route, and no-JS fallback", () => {
  const html = readFileSync(`${__dirname}/site/index.html`, "utf8");
  const sec = readFileSync(`${__dirname}/site/security.html`, "utf8");
  assert.doesNotMatch(html, /AI can't build a good website/);
  assert.match(html, /Content-Security-Policy" content="default-src 'self'; script-src 'self'; style-src 'self'/);
  assert.match(html, /8cfc7e61/);
  assert.match(html, /Declined on meaning/);
  assert.match(html, /<noscript>/);
  assert.match(html, /JOIN\.md/);
  assert.match(html, /id="role-filter"/);
  assert.match(html, /id="snapshot-file"/);
  assert.match(html, /<noscript>.*data\/portal\.json/);
  assert.match(sec, /metadata\/1\.root\.json/);
  assert.match(sec, /forgemesh verify/);
});

test("trustBoundaryFor separates permissions across contributor, reviewer, maintainer, and publisher", () => {
  const reviewer = evaluate("trustBoundaryFor('reviewer')", {});
  assert.match(reviewer.denied, /own contribution/);
  const maintainer = evaluate("trustBoundaryFor('maintainer')", {});
  assert.match(maintainer.allowed, /archive privately/);
  const unknown = evaluate("trustBoundaryFor('guest')", {});
  assert.match(unknown.title, /All roles/);
});

test("inspectLocalSnapshot summarizes cases, dashboard, and pilot queue snapshots locally", () => {
  const cases = evaluate("inspectLocalSnapshot(payload)", {
    payload: {
      version: 1,
      cases: [{ id: "NX-0001", status: "READY_TO_MERGE", pr: 7, votes: [{}], evidence: [{}] }],
    },
  });
  assert.equal(cases.kind, "cases");
  assert.match(cases.lines[0], /NX-0001 \(READY_TO_MERGE\).*1 vote\(s\).*1 public evidence/);

  const dash = evaluate("inspectLocalSnapshot(payload)", {
    payload: {
      version: 1,
      paused: false,
      total_tasks: 2,
      active_participants: 1,
      validation_queue: 1,
      counts: { SUBMITTED: 1, AVAILABLE: 1 },
      needs_human_decision: [{ task_id: "NX-0002", reason: "protected paths" }],
    },
  });
  assert.equal(dash.kind, "dashboard");
  assert.ok(dash.lines.some((l) => l.includes("Needs human decision: NX-0002")));

  const pilot = evaluate("inspectLocalSnapshot(payload)", {
    payload: { queue: [{ id: "q-1", status: "pending_authorization", project_id: "demo" }] },
  });
  assert.equal(pilot.kind, "pilot");
  assert.match(pilot.lines[0], /q-1 — pending_authorization \(demo\)/);

  const pilotAuditArray = evaluate("inspectLocalSnapshot(payload)", {
    payload: [{ kind: "claimed", task: "issue-1" }, { kind: "reviewed", task: "issue-2", verdict: "pass" }],
  });
  assert.equal(pilotAuditArray.kind, "pilot");
  assert.match(pilotAuditArray.lines[1], /issue-2 — pass/);

  const pilotQueueShape = evaluate("inspectLocalSnapshot(payload)", {
    payload: { repository: "o/r", stopped: false, tasks: [{ id: "issue-1", issue: 7, digest: "abcd" }] },
  });
  assert.equal(pilotQueueShape.kind, "pilot");
  assert.match(pilotQueueShape.lines[0], /issue-1 — submitted \(#7\)/);
});

test("renderContributors handles missing leaderboard and unavailable swarm snapshots", () => {
  const elements = new Map();
  const makeNode = (tag) => ({
    tag,
    textContent: "",
    children: [],
    disabled: false,
    append(...nodes) { this.children.push(...nodes); },
    replaceChildren(...nodes) { this.children = [...nodes]; },
    addEventListener() {},
  });
  for (const id of ["ranking", "impact", "login", "lookup"]) elements.set(id, makeNode(id));
  evaluate("renderContributors(data)", {
    data: { swarms: [{ swarm: "nexus", codename: "NEXUS", stats: null }] },
    document: {
      getElementById: (id) => elements.get(id) || makeNode(id),
      createElement: makeNode,
      createTextNode: (t) => t,
    },
  });
  assert.equal(elements.get("ranking").textContent, "This snapshot has no published leaderboard data.");
  assert.equal(elements.get("login").disabled, false);

  elements.get("login").disabled = true;
  evaluate("renderContributors(data)", {
    data: { swarms: [{ swarm: "nexus", codename: "NEXUS", stats: null }], leaderboard: [] },
    document: {
      getElementById: (id) => elements.get(id) || makeNode(id),
      createElement: makeNode,
      createTextNode: (t) => t,
    },
  });
  assert.equal(elements.get("login").disabled, true);
  assert.ok(elements.get("ranking").children.some((c) => String(c.textContent).includes("State unavailable for NEXUS")));
});
