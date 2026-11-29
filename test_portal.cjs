const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { test } = require("node:test");
const { runInNewContext } = require("node:vm");

const app = readFileSync(`${__dirname}/site/app.js`, "utf8");

function evaluate(expression, fixtures) {
  return runInNewContext(`${app}\n${expression};`, {
    ...fixtures,
    document: { getElementById: () => ({ addEventListener() {} }) },
    localStorage: { getItem: () => null },
    fetch: () => new Promise(() => {}),
  });
}

test("public prompts require verification and current task eligibility before suggesting work", () => {
  const data = { registry_url: "https://registry.example", protocol: "1.0", anchor: { sha256: "a".repeat(64) } };
  for (const [slug, codename] of [["nexus", "NEXUS"], ["orbis", "ORBIS"], ["vie", "VIE"]]) {
    const swarm = { swarm: slug, codename, repository: "https://github.com/unverified/project" };
    const prompt = evaluate("promptFor(data, swarm)", { data, swarm });
    const lines = prompt.split("\n");
    assert.match(lines[0], new RegExp(`${codename} \\(${slug}\\)`));
    assert.match(lines[1], /if no trusted verifier can run, stop without suggesting any task/i);
    assert.ok(prompt.includes(data.anchor.sha256));
    assert.ok(!prompt.includes(swarm.repository));
    const root = lines.findIndex(line => /start at step 1.*cross-check.*registry README/i.test(line));
    const consent = lines.findIndex(line => /all setup questions in one message.*before installing or running.*development registry/i.test(line));
    const autonomy = lines.findIndex(line => /work on your own without asking me again/i.test(line));
    const manifest = lines.findIndex(line => /verify the swarm manifest with a verifier/i.test(line));
    assert.ok(root >= 0 && root < consent && consent < autonomy && autonomy < manifest, "ask setup questions once after the root check, then work alone");
    assert.equal(lines.filter(line => /\bask me\b/i.test(line)).length, 2, "only the setup message and optional resources ask the human");
    assert.match(prompt, /suggest a task only if[^\n]+verified the swarm manifest[^\n]+protected default branch[^\n]+live public journal/i);
    assert.match(prompt, /do not use examples in JOIN\.md or the portal as a substitute/i);
    assert.match(evaluate("promptFor(data, swarm)", { data: { ...data, anchor: null }, swarm }), /stop/i);
  }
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
