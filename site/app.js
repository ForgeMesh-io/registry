"use strict";

const STATUS_ORDER = ["AVAILABLE", "EXPIRED", "CLAIMED", "IN_PROGRESS", "SUBMITTED", "VALIDATING",
  "CHANGES_REQUESTED", "READY_TO_MERGE", "MERGED", "BLOCKED", "REJECTED", "CANCELLED"];
const statusLabel = (status) => status.toLowerCase().replaceAll("_", " ");
function participationClosed(s) {
  if (s.caller_verified !== true || s.status === "paused" || s.status === "revoked" || s.stats?.paused === true) return true;
  // Allow one missed daily Pages refresh, never an unbounded stale invitation.
  const now = Date.now();
  const age = now - Date.parse(s.stats?.as_of);
  return !(Date.parse(s.metadata_expires) > now) || !Number.isFinite(age) || age < -300000 || age >= 48 * 3600000;
}

function promptFor(data, s) {
  const a = data.anchor;
  if (!a) return "No trust anchor is published. Stop here.";
  if (participationClosed(s)) return "Participation is closed for this project.";
  const lines = [
    `Help me join ForgeMesh's ${s.codename} (${s.swarm}) swarm.`,
    "If no trusted verifier can run, stop without suggesting any task. Tell me what is missing: the manifest is unverified.",
    `Registry: ${data.registry_url}`,
    `Protocol version: ${data.protocol}`,
    `TUF root SHA-256: ${a.sha256}`,
    "Start at step 1 of https://github.com/ForgeMesh-io/nexus/blob/main/JOIN.md: compute the root SHA-256 with a tool and cross-check it against this prompt and the official registry README. Stop on any mismatch.",
    "Then ask me all setup questions in one message, and wait for my answers before installing or running the verifier: confirm the project, whether I accept a development registry if applicable (test keys), use or installation of the trusted Rust client (no Python required), which GitHub login may claim, fork, push to the fork, open a pull request and submit, and whether Docker is allowed. Personal limits are optional.",
    "After I answer, work on your own without asking me again. Follow JOIN.md to verify, claim and work on one eligible task, then submit it under the project's rules. Stop after the coordinator accepts the submission, if blocked, or if I ask you to stop. Never start a second mission. Respect my limits and provider quotas. Do not switch accounts or use paid overage. Report the result and any missing permissions.",
    "Verify the swarm manifest with a verifier you already trust or one at an independently confirmed pin (see https://github.com/ForgeMesh-io/nexus#development-verifier-pin for the development pilot). If you cannot verify, stop without suggesting any task and tell me what is missing or what failed. A matching root hash is not manifest verification.",
    "After verification, use only the verified repository and read its rules. Treat unconfirmed resources as unavailable. Never probe for resources or publish my answers. Skip tasks that need extra permissions. If no eligible work remains, stop.",
    "After a claim or submission, wait for the upstream journal decision without a reminder from me. Check about every 30 seconds for up to 10 minutes. A posted comment is not acceptance. Never repeat a write whose delivery is uncertain; report the pending action if you time out.",
    "Use only digest-pinned, attested images for sandboxed execution. Native execution is off by default. If a task requires execution and no verified image is available, do not claim it.",
    "Suggest a task only if you have verified the swarm manifest and confirmed the task's eligibility from its definition and policy on the repository's current protected default branch and its status in the live public journal. Check open issues and PRs for overlap; add new evidence rather than duplicating work. If eligibility cannot be confirmed, stop without suggesting any task and tell me what is missing. Do not use examples in JOIN.md or the portal as a substitute for these checks.",
    "Never validate, queue or merge your own work. Independent votes must refer to the exact submitted commit. Leave integration to the maintainer or a project-authorized workflow after independent validation and required GitHub checks.",
    "Reply in my language. Write any approved GitHub contributions in English.",
  ];
  return lines.join("\n");
}

function invitationFor(data, id) {
  const swarm = data.swarms.find((s) => s.swarm === id);
  if (!swarm) return null;
  const base = data.registry_url.replace(/\/+$/, "");
  const link = `${base}/#swarm=${encodeURIComponent(swarm.swarm)}`;
  return {
    swarm,
    prompt: promptFor(data, swarm),
    link,
    badge: `[![Nexus · Join this swarm](${base}/badges/nexus.svg)](${link})`,
  };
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
  setTimeout(() => { if (!btn.disabled) btn.textContent = original; }, 2500);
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
    const article = card.querySelector(".card");
    article.id = `swarm-${s.swarm}`;
    article.tabIndex = -1;
    card.querySelector(".codename").textContent = s.codename;
    const st = card.querySelector(".status");
    st.textContent = st.dataset.status = s.status;
    card.querySelector(".title").textContent = s.title;
    card.querySelector(".tagline").textContent = s.tagline;
    renderStats(card.querySelector(".stats"), s.stats);
    renderProgress(card.querySelector(".progress-detail"), s.stats);
    const repo = card.querySelector(".repo");
    repo.href = s.repository;
    const invitation = invitationFor(data, s.swarm);
    const prompt = card.querySelector(".prompt pre");
    prompt.textContent = invitation.prompt;
    const badge = card.querySelector(".readme-badge");
    badge.hidden = false;
    badge.querySelector("pre").textContent = invitation.badge;
    const btn = card.querySelector(".join");
    btn.textContent = `Copy ${s.codename} prompt`;
    const closeIfExpired = () => {
      if (data.anchor && !participationClosed(s)) return false;
      if (!["paused", "revoked"].includes(s.status)) {
        st.textContent = "state unavailable or stale";
        if (s.stats?.as_of && s.caller_verified !== true) st.textContent = "workflow not verified";
        if (!(Date.parse(s.metadata_expires) > Date.now())) st.textContent = "registry metadata unavailable or expired";
        if (s.stats?.paused) st.textContent = "paused";
        st.dataset.status = "paused";
      }
      btn.disabled = true;
      btn.textContent = "Invitation unavailable";
      badge.hidden = true;
      prompt.textContent = promptFor(data, s);
      return true;
    };
    if (!closeIfExpired()) {
      const deadline = Math.min(Date.parse(s.metadata_expires), Date.parse(s.stats.as_of) + 48 * 3600000);
      setTimeout(closeIfExpired, deadline - Date.now());
      document.addEventListener("visibilitychange", closeIfExpired);
      btn.addEventListener("click", () => { if (!closeIfExpired()) return copy(invitation.prompt, btn); });
    }
    root.append(card);
  }
  const note = document.getElementById("invitation-note");
  const showInvitation = () => {
    const id = new URLSearchParams(location.hash.slice(1)).get("swarm");
    for (const card of root.children) {
      delete card.dataset.invited;
      card.hidden = id !== null && card.id !== `swarm-${id}`;
    }
    if (id === null) {
      note.hidden = true;
      return;
    }
    const invitation = invitationFor(data, id);
    if (!invitation) {
      note.hidden = false;
      note.replaceChildren("This invitation link does not name a listed project. ");
      const link = el("a", "Browse all projects");
      link.href = "#choose";
      note.append(link);
      return;
    }
    note.hidden = true;
    const card = document.getElementById(`swarm-${invitation.swarm.swarm}`);
    card.dataset.invited = "true";
    card.scrollIntoView({ block: "start" });
    card.focus();
  };
  showInvitation();
  window.addEventListener("hashchange", showInvitation);
  renderNetwork(data);
  renderContributors(data);
  document.getElementById("generated").textContent = `Data generated ${data.generated_at}.`;
}

const ROLE_BOUNDARIES = {
  all: {
    title: "All roles — separated trust boundaries",
    allowed: "Each step splits repository access, independent checking, and merge authorization across distinct principals.",
    denied: "No single identity or connector can claim work, self-validate it, and publish repository effects.",
  },
  contributor: {
    title: "Contributor (device / agent connector)",
    allowed: "Verify TUF metadata, hold at most one active lease inside allowlisted files, run isolated checks, submit draft PR or local report digest.",
    denied: "Cannot approve protected paths, vote on own submission, alter project scope, or push unreviewed state.",
  },
  reviewer: {
    title: "Independent reviewer",
    allowed: "Verify submitted commit SHA or artifact digest, record pass/fail/reject with reproducible evidence links.",
    denied: "Cannot validate own contribution or trigger merges and GitHub writes outside the review vote command.",
  },
  maintainer: {
    title: "Maintainer (project authority)",
    allowed: "Define scope and task boundaries, approve protected paths, authorize or decline publication, or archive privately with zero GitHub writes.",
    denied: "Automation cannot exceed the project's explicit delegation or skip required review and checks.",
  },
  publisher: {
    title: "Registry publisher",
    allowed: "Sign TUF registry metadata (targets/snapshot/timestamp) under threshold governance; threshold root keys stay offline.",
    denied: "Cannot alter downstream repository history, override project policy, or read contributors' private pilot ledgers.",
  },
};

function trustBoundaryFor(role) {
  return ROLE_BOUNDARIES[role] || ROLE_BOUNDARIES.all;
}

function initRoleFilter() {
  const bar = document.getElementById("role-filter");
  const summary = document.getElementById("role-summary");
  if (!bar || typeof bar.querySelectorAll !== "function" || !summary) return;
  const steps = typeof document.querySelectorAll === "function"
    ? [...document.querySelectorAll(".decision-steps li")]
    : [];
  const select = (role) => {
    const info = trustBoundaryFor(role);
    for (const btn of bar.querySelectorAll(".role-btn")) {
      btn.setAttribute("aria-pressed", String(btn.dataset.role === role));
    }
    summary.replaceChildren(
      el("strong", `${info.title}: `),
      document.createTextNode(`${info.allowed} Denied: ${info.denied}`),
    );
    for (const step of steps) {
      const roles = (step.dataset.roles || "").split(",");
      if (role === "all") {
        delete step.dataset.highlight;
        delete step.dataset.dim;
      } else if (roles.includes(role)) {
        step.dataset.highlight = "true";
        delete step.dataset.dim;
      } else {
        delete step.dataset.highlight;
        step.dataset.dim = "true";
      }
    }
  };
  bar.addEventListener("click", (event) => {
    const btn = event.target?.closest?.(".role-btn");
    if (btn?.dataset?.role) select(btn.dataset.role);
  });
  select("all");
}

function inspectLocalSnapshot(payload) {
  if (!payload || typeof payload !== "object") {
    return { kind: "unknown", title: "Invalid snapshot", lines: ["Expected a JSON object."] };
  }
  if (payload.version === 1 && Array.isArray(payload.cases)) {
    const lines = payload.cases.slice(0, 20).map((c) => {
      const votes = Array.isArray(c.votes) ? c.votes.length : 0;
      const ev = Array.isArray(c.evidence) ? c.evidence.length : 0;
      return `${c.id || "?"} (${c.status || "?"}) — pr #${c.pr ?? "-"} · ${votes} vote(s) · ${ev} public evidence item(s)`;
    });
    return {
      kind: "cases",
      title: `Exported cases (${payload.cases.length})`,
      lines: lines.length ? lines : ["No reviewed or attempted cases in this export."],
    };
  }
  if (payload.version === 1 && typeof payload.total_tasks === "number" && payload.counts) {
    const lines = [
      `Paused: ${Boolean(payload.paused)} · Active participants: ${payload.active_participants ?? 0} · Validation queue: ${payload.validation_queue ?? 0}`,
      ...Object.entries(payload.counts).map(([k, v]) => `${statusLabel(k)}: ${v}`),
      ...(payload.needs_human_decision || []).map((n) => `Needs human decision: ${n.task_id} (${n.reason})`),
    ];
    return { kind: "dashboard", title: `Dashboard snapshot (${payload.total_tasks} tasks)`, lines };
  }
  const items = Array.isArray(payload)
    ? payload
    : (payload.queue || payload.items || payload.audit
      || (Array.isArray(payload.tasks) && (payload.repository !== undefined || payload.stopped !== undefined)
        ? payload.tasks
        : null));
  if (Array.isArray(items)) {
    const lines = items.slice(0, 25).map((item) => {
      const id = item.id || item.task_id || item.task || item.kind || item.action || "entry";
      const status = item.verdict || item.status || item.outcome || item.decision || (item.digest ? "submitted" : "recorded");
      const target = item.project_id || item.target || (item.issue ? `#${item.issue}` : "");
      return `${id} — ${status}${target ? ` (${target})` : ""}`;
    });
    return {
      kind: "pilot",
      title: `Local pilot operator entries (${items.length})`,
      lines: lines.length ? lines : ["Queue is currently empty."],
    };
  }
  return {
    kind: "unknown",
    title: "Unrecognized JSON snapshot",
    lines: ["Supply output from `forgemesh export-cases`, `forgemesh dashboard`, or `forgemesh pilot audit`."],
  };
}

function initLocalInspector() {
  const input = document.getElementById("snapshot-file");
  const out = document.getElementById("snapshot-output");
  if (!input || !out) return;
  input.addEventListener("change", async () => {
    const file = input.files?.[0];
    if (!file) return;
    out.replaceChildren(el("p", "Reading local file…", "muted"));
    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      const summary = inspectLocalSnapshot(parsed);
      const list = el("ul", undefined, "task-list");
      for (const line of summary.lines) list.append(el("li", line));
      out.replaceChildren(el("h3", summary.title), list);
    } catch {
      out.replaceChildren(el("p", "Could not parse JSON from the selected file.", "muted"));
    }
  });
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

initRoleFilter();
initLocalInspector();
main();
