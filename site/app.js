"use strict";

const STATUS_ORDER = ["AVAILABLE", "EXPIRED", "CLAIMED", "IN_PROGRESS", "SUBMITTED", "VALIDATING",
  "CHANGES_REQUESTED", "READY_TO_MERGE", "MERGED", "BLOCKED", "REJECTED", "CANCELLED"];
const statusLabel = (status) => status.toLowerCase().replaceAll("_", " ");

function promptFor(data, s) {
  const a = data.anchor;
  if (!a) return "No trust anchor is published. Stop here.";
  const lines = [
    `Help me join ForgeMesh's ${s.codename} (${s.swarm}) swarm.`,
    "If no trusted verifier can run, stop without suggesting any task. Tell me what is missing: the manifest is unverified.",
    `Registry: ${data.registry_url}`,
    `Protocol version: ${data.protocol}`,
    `TUF root SHA-256: ${a.sha256}`,
    "Start at step 1 of https://github.com/ForgeMesh-io/nexus/blob/main/JOIN.md: compute the root SHA-256 with a tool and cross-check it against this prompt and the official registry README. Stop on any mismatch.",
    "Then ask me all setup questions in one message, and wait for my answers before installing or running anything: whether I accept a development registry if the checked root identifies one (development keys are not production trust), installing the verifier in a virtual environment under ~/.cache/forgemesh, using my GitHub CLI login to claim tasks and publish contributions, whether Docker is available, and my time and token budget.",
    "After I answer, work on your own without asking me again: verify, choose eligible work, claim, contribute, validate others' work and publish under the project's rules until my budget is used or no eligible work remains, then tell me what you did. Ask again only for something I did not approve, such as another install, native execution or a resource. If an action is unavailable, tell me; do not say it happened.",
    "Verify the swarm manifest with a verifier you already trust or one at an independently confirmed pin. If you cannot verify, stop without suggesting any task and tell me what is missing or what failed. A matching root hash is not manifest verification.",
    "After verification, use only the verified repository and read its rules. Ask me about optional resources only if that project lists them, privately and in one message. Never probe for resources or publish my answers.",
    "Use only digest-pinned, attested images for sandboxed execution. If the task requires execution and no verified image is available, do not claim it.",
    "Suggest a task only if you have verified the swarm manifest and confirmed the task's eligibility from its definition and policy on the repository's current protected default branch and its status in the live public journal. If eligibility cannot be confirmed, stop without suggesting any task and tell me what is missing. Do not use examples in JOIN.md or the portal as a substitute for these checks.",
    "Never validate or merge your own work. Independent votes must refer to the submitted commit; a human maintainer merges.",
    "Reply in my language. Write any approved GitHub contributions in English.",
  ];
  return lines.join("\n");
}

function renderProgress(root, stats) {
  if (!stats) {
    root.append(el("p", "Published state is unavailable.", "muted"));
    return;
  }
  if (stats.as_of) root.append(el("p", `State published ${stats.as_of}.`, "muted"));
  if (stats.oldest_in_validation) root.append(el("p", `Oldest submission waiting for validation: ${stats.oldest_in_validation}.`, "muted"));
  const counts = el("dl", undefined, "stats");
  for (const state of STATUS_ORDER) counts.append(el("dt", statusLabel(state)), el("dd", String(stats.counts[state] || 0)));
  root.append(counts);
  const tasks = el("ul", undefined, "task-list");
  for (const task of stats.tasks || []) tasks.append(el("li", `${task.id}: ${statusLabel(task.status)}`));
  root.append(tasks.children.length ? tasks : el("p", "No tasks recorded yet.", "muted"));
}

function renderContributors(data) {
  const ranking = document.getElementById("ranking");
  const impact = document.getElementById("impact");
  const input = document.getElementById("login");
  const button = document.getElementById("lookup");
  if (!Array.isArray(data.leaderboard)) {
    ranking.textContent = "This snapshot has no published leaderboard data.";
    return;
  }
  const rows = data.leaderboard;
  const unavailable = data.swarms.filter((s) => !s.stats).map((s) => s.codename);
  ranking.replaceChildren();
  if (unavailable.length) ranking.append(el("p", `State unavailable for ${unavailable.join(", ")}. The leaderboard may be incomplete.`));
  if (!rows.length) ranking.append(el("p", "No qualifying contributions in the published data."));
  const list = el("ol", undefined, "rank-list");
  for (const row of rows) {
    const item = el("li");
    const link = el("a", `@${row.login}`);
    link.href = `#contributor=${encodeURIComponent(row.login.toLowerCase())}`;
    item.append(link, document.createTextNode(` — ${row.merged} merged, ${row.validations} validations`));
    list.append(item);
  }
  if (!rows.length) return;
  ranking.append(list);
  input.disabled = button.disabled = false;
  const show = () => {
    const id = new URLSearchParams(location.hash.slice(1)).get("contributor");
    impact.replaceChildren();
    if (!id) return;
    input.value = id;
    const row = rows.find((person) => person.login.toLowerCase() === id.toLowerCase());
    if (!row) {
      impact.append(el("p", "No qualifying contributions found for this GitHub username.", "muted"));
      return;
    }
    impact.append(el("h3", `@${row.login}`), el("p", `${row.merged} merged PRs · ${row.validations} independent validations`));
    const max = Math.max(1, ...Object.values(row.projects).map((p) => Math.max(p.merged, p.validations)));
    for (const swarm of data.swarms) {
      const project = row.projects[swarm.swarm];
      if (!project) continue;
      const group = el("section", undefined, "impact-project");
      group.append(el("h4", swarm.codename));
      for (const [label, count] of [["Merged PRs", project.merged], ["Independent validations", project.validations]]) {
        const line = el("label", `${label}: ${count}`);
        const meter = el("meter");
        meter.max = max;
        meter.value = count;
        line.append(meter);
        group.append(line);
      }
      const proofs = el("ul", undefined, "task-list");
      for (const entry of project.evidence) {
        const item = el("li");
        const link = el("a", `${entry.task} · PR #${entry.pr}`);
        link.href = `${swarm.repository}/pull/${entry.pr}`;
        item.append(link);
        proofs.append(item);
      }
      group.append(proofs);
      impact.append(group);
    }
  };
  const lookup = () => {
    const login = input.value.trim().replace(/^@/, "").toLowerCase();
    if (/^[a-z0-9](?:[a-z0-9-]{0,37}[a-z0-9])?$/.test(login)) {
      location.hash = `contributor=${login}`;
      show();
    } else {
      impact.replaceChildren(el("p", "Enter a valid GitHub username."));
    }
  };
  button.addEventListener("click", lookup);
  input.addEventListener("keydown", (event) => { if (event.key === "Enter") lookup(); });
  window.addEventListener("hashchange", show);
  show();
}

function el(tag, text, cls) {
  const e = document.createElement(tag);
  if (text !== undefined) e.textContent = text;
  if (cls) e.className = cls;
  return e;
}

function renderStats(dl, stats) {
  dl.replaceChildren();
  if (!stats) {
    dl.append(el("dt", "Published activity"), el("dd", "unavailable"));
    return;
  }
  const c = stats.counts || {};
  const avail = (c.AVAILABLE || 0) + (c.EXPIRED || 0);
  const review = (c.SUBMITTED || 0) + (c.VALIDATING || 0);
  const rows = [
    ["Tasks available", avail],
    ["In validation", review],
    ["Merged", c.MERGED || 0],
    ["Active participants", stats.active_participants],
  ];
  for (const [k, v] of rows) dl.append(el("dt", k), el("dd", String(v)));
  if (stats.paused) dl.append(el("dt", "State"), el("dd", "paused"));
}

function networkStats(swarms) {
  const totals = { reporting: 0, tasks: 0, available: 0, inValidation: 0, merged: 0 };
  for (const { stats } of swarms) {
    if (!stats?.counts) continue;
    const c = stats.counts;
    totals.reporting++;
    totals.tasks += Object.values(c).reduce((sum, n) => sum + n, 0);
    totals.available += (c.AVAILABLE || 0) + (c.EXPIRED || 0);
    totals.inValidation += (c.SUBMITTED || 0) + (c.VALIDATING || 0);
    totals.merged += c.MERGED || 0;
  }
  return totals;
}

function renderNetwork(data) {
  const totals = networkStats(data.swarms);
  const coverage = document.getElementById("activity-coverage");
  const root = document.getElementById("activity-totals");
  coverage.textContent = `${totals.reporting} of ${data.swarms.length} listed projects have published activity data.`;
  if (!totals.reporting) return;
  for (const [label, count] of [["Tasks recorded", totals.tasks], ["Available or expired", totals.available],
    ["In validation", totals.inValidation], ["Merged tasks", totals.merged]]) {
    const metric = el("div");
    metric.append(el("dt", label), el("dd", String(count)));
    root.append(metric);
  }
}

async function copy(text, btn) {
  const original = btn.textContent;
  try {
    await navigator.clipboard.writeText(text);
    btn.textContent = "Copied ✓";
  } catch {
    btn.textContent = "Copy failed — use “Show prompt”";
  }
  setTimeout(() => { btn.textContent = original; }, 2500);
}

async function main() {
  const root = document.getElementById("swarms");
  let data;
  try {
    const r = await fetch("data/portal.json", { cache: "no-store" });
    if (!r.ok) throw new Error(`Portal data: ${r.status}`);
    data = await r.json();
  } catch {
    root.replaceChildren(el("p", "Could not load the registry data.", "muted"));
    document.getElementById("activity-coverage").textContent = "Could not load project activity.";
    document.getElementById("ranking").textContent = "Could not load published activity.";
    return;
  }
  const banner = document.getElementById("env-banner");
  if (!data.anchor) {
    banner.hidden = false;
    banner.textContent = "No trust root is published yet. Participation prompts are disabled.";
  } else if (data.anchor.environment !== "production") {
    banner.hidden = false;
    banner.textContent = "Development registry: signed with test keys. Do not rely on it for anything important.";
  }
  const tpl = document.getElementById("card");
  root.replaceChildren();
  for (const s of data.swarms) {
    const card = tpl.content.cloneNode(true);
    card.querySelector(".codename").textContent = s.codename;
    const st = card.querySelector(".status");
    st.textContent = s.status;
    st.dataset.status = s.status;
    card.querySelector(".title").textContent = s.title;
    card.querySelector(".tagline").textContent = s.tagline;
    renderStats(card.querySelector(".stats"), s.stats);
    renderProgress(card.querySelector(".progress-detail"), s.stats);
    const repo = card.querySelector(".repo");
    repo.href = s.repository;
    const prompt = promptFor(data, s);
    card.querySelector("pre").textContent = prompt;
    const btn = card.querySelector(".join");
    btn.textContent = `Copy ${s.codename} join prompt`;
    if (!data.anchor) btn.disabled = true;
    btn.addEventListener("click", () => copy(prompt, btn));
    root.append(card);
  }
  renderNetwork(data);
  renderContributors(data);
  document.getElementById("generated").textContent = `Data generated ${data.generated_at}.`;
}

(function theme() {
  const saved = localStorage.getItem("fm-theme");
  if (saved) document.documentElement.dataset.theme = saved;
  document.getElementById("theme").addEventListener("click", () => {
    const cur = document.documentElement.dataset.theme
      || (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light");
    const next = cur === "dark" ? "light" : "dark";
    document.documentElement.dataset.theme = next;
    localStorage.setItem("fm-theme", next);
  });
})();

main();
