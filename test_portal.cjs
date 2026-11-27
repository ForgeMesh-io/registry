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
