import assert from "node:assert/strict";
import test from "node:test";

import { buildSendingPlan, buildSmartSendingPlan } from "../src/sending-plan.js";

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

test("regular plan can skip observed US holidays", () => {
  const plan = buildSendingPlan({
    totalCount: 10,
    startDate: "2026-07-03",
    minBatch: 10,
    maxBatch: 10,
    minGap: "7m",
    maxGap: "12m",
    windowStart: "08:00",
    windowEnd: "17:00",
    skipUsHolidays: true,
    now: new Date(2026, 6, 1, 12, 0, 0),
    seed: "skip-observed-july-fourth",
  });

  assert.equal(plan[0].runAt.getFullYear(), 2026);
  assert.equal(plan[0].runAt.getMonth(), 6);
  assert.equal(plan[0].runAt.getDate(), 6);
});

test("spread-evenly plan uses the full window and can start later today", () => {
  const plan = buildSendingPlan({
    totalCount: 23,
    startDate: "2026-06-15",
    minBatch: 23,
    maxBatch: 23,
    minGap: "7m",
    maxGap: "12m",
    windowStart: "08:00",
    windowEnd: "18:00",
    spreadEvenly: true,
    now: new Date(2026, 5, 15, 8, 36, 0),
    seed: "spread-test",
  });

  assert.equal(plan.length, 23);
  assert.equal(plan[0].runAt.getHours(), 8);
  assert.ok(plan[0].runAt.getMinutes() >= 44);
  assert.equal(plan[22].runAt.getHours(), 17);
  assert.ok(plan[22].runAt.getMinutes() >= 55);

  const gaps = plan.slice(1).map((send, index) => send.runAt.getTime() - plan[index].runAt.getTime());
  assert.ok(Math.min(...gaps) >= 14 * 60 * 1000);
  assert.ok(Math.max(...gaps) <= 36 * 60 * 1000);
  assert.ok(new Set(gaps).size > 3);
});

test("smart plan ramps volume, skips Memorial Day, and avoids neat timestamps", () => {
  const plan = buildSmartSendingPlan({
    totalCount: 90,
    startDate: "2026-05-25",
    now: new Date(2026, 4, 23, 12, 0, 0),
    seed: "smart-test",
  });
  const byDay = new Map<string, typeof plan>();

  for (const send of plan) {
    const key = send.runAt.toDateString();
    byDay.set(key, [...(byDay.get(key) ?? []), send]);

    assert.notEqual(send.runAt.getMinutes() % 5, 0);
    assert.notEqual(send.runAt.getSeconds() % 5, 0);
    assert.notEqual(send.runAt.getSeconds(), 28);
    assert.equal(send.runAt.getMilliseconds(), 0);
  }

  const days = [...byDay.values()];
  assert.equal(days[0][0].runAt.getFullYear(), 2026);
  assert.equal(days[0][0].runAt.getMonth(), 4);
  assert.equal(days[0][0].runAt.getDate(), 26);
  const counts = days.map((sends) => sends.length);
  assert.ok(counts[0] >= 14 && counts[0] <= 16);
  assert.ok(counts[1] >= 18 && counts[1] <= 21);
  assert.ok(counts[2] >= 23 && counts[2] <= 26);
  assert.ok(counts[3] >= 28 && counts[3] <= 31);
});

test("smart plan skips observed fixed-date US holidays", () => {
  const plan = buildSmartSendingPlan({
    totalCount: 45,
    startDate: "2026-07-03",
    now: new Date(2026, 6, 1, 12, 0, 0),
    seed: "holiday-test",
  });

  assert.equal(plan[0].runAt.getFullYear(), 2026);
  assert.equal(plan[0].runAt.getMonth(), 6);
  assert.equal(plan[0].runAt.getDate(), 6);
});
