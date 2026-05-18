import assert from "node:assert/strict";
import test from "node:test";

import { buildSendingPlan } from "../src/sending-plan.js";

test("builds 10 to 15 email batches inside the send window", () => {
  const plan = buildSendingPlan({
    totalCount: 50,
    startDate: "2026-05-19",
    minBatch: 10,
    maxBatch: 15,
    minGap: "7m",
    maxGap: "12m",
    windowStart: "08:00",
    windowEnd: "17:00",
    now: new Date(2026, 4, 18, 12, 0, 0),
    random: () => 0.5,
  });

  assert.equal(plan.length, 50);

  const byBatch = new Map<number, typeof plan>();
  for (const send of plan) {
    byBatch.set(send.batchNumber, [...(byBatch.get(send.batchNumber) ?? []), send]);
  }
  for (const sends of byBatch.values()) {
    assert.ok(sends.length >= 10);
    assert.ok(sends.length <= 15);

    for (let index = 0; index < sends.length; index += 1) {
      const send = sends[index];
      assert.ok(send.runAt.getHours() >= 8);
      assert.ok(send.runAt.getHours() < 17);

      if (index > 0) {
        const gapMs = send.runAt.getTime() - sends[index - 1].runAt.getTime();
        assert.ok(gapMs >= 7 * 60 * 1000);
        assert.ok(gapMs <= 12 * 60 * 1000);
      }
    }
  }
});

test("skips weekends by default", () => {
  const plan = buildSendingPlan({
    totalCount: 20,
    startDate: "2026-05-23",
    minBatch: 10,
    maxBatch: 15,
    minGap: "7m",
    maxGap: "12m",
    windowStart: "08:00",
    windowEnd: "17:00",
    now: new Date(2026, 4, 22, 12, 0, 0),
    random: () => 0,
  });

  assert.equal(plan[0].runAt.getDay(), 1);
  assert.equal(plan[0].runAt.getFullYear(), 2026);
  assert.equal(plan[0].runAt.getMonth(), 4);
  assert.equal(plan[0].runAt.getDate(), 25);
});

test("uses seeds so preview and saved schedules can match", () => {
  const base = {
    totalCount: 20,
    startDate: "2026-05-19",
    minBatch: 10,
    maxBatch: 15,
    minGap: "7m",
    maxGap: "12m",
    windowStart: "08:00",
    windowEnd: "17:00",
    now: new Date(2026, 4, 18, 12, 0, 0),
  };
  const first = buildSendingPlan({ ...base, seed: "same-seed" });
  const second = buildSendingPlan({ ...base, seed: "same-seed" });
  const third = buildSendingPlan({ ...base, seed: "different-seed" });

  assert.deepEqual(
    first.map((send) => send.runAt.toISOString()),
    second.map((send) => send.runAt.toISOString()),
  );
  assert.notDeepEqual(
    first.map((send) => send.runAt.toISOString()),
    third.map((send) => send.runAt.toISOString()),
  );
});
