import assert from "node:assert/strict";
import test from "node:test";

import { buildSchedulePlan } from "../src/schedule.js";
import { parseDuration } from "../src/time.js";

test("computes 100 over 60m as one email every 36 seconds", () => {
  const result = buildSchedulePlan({
    requestedCount: 100,
    actualCount: 100,
    overMs: parseDuration("60m"),
    sentLast24Hours: 0,
    limits: { maxPerHour: 100, maxPerDay: 250 },
    campaignSlug: "demo",
  });

  assert.equal(result.ok, true);
  if (result.ok) {
    assert.equal(result.plan.intervalMs, 36_000);
  }
});

test("rejects runs above hourly and daily caps", () => {
  const fast = buildSchedulePlan({
    requestedCount: 101,
    actualCount: 101,
    overMs: parseDuration("60m"),
    sentLast24Hours: 0,
    limits: { maxPerHour: 100, maxPerDay: 250 },
    campaignSlug: "demo",
  });

  assert.equal(fast.ok, false);
  if (!fast.ok) {
    assert.match(fast.issues.join("\n"), /above the 100\/hour cap/);
    assert.match(fast.safeCommand, /--over/);
  }

  const daily = buildSchedulePlan({
    requestedCount: 10,
    actualCount: 10,
    overMs: parseDuration("60m"),
    sentLast24Hours: 245,
    limits: { maxPerHour: 100, maxPerDay: 250 },
    campaignSlug: "demo",
  });

  assert.equal(daily.ok, false);
  if (!daily.ok) {
    assert.match(daily.issues.join("\n"), /250\/day cap/);
  }
});
