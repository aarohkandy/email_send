import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  cancelScheduledJob,
  listScheduledJobs,
  runDueScheduledJobs,
  scheduleCampaign,
  scheduleCampaignPlan,
  scheduleCampaignTest,
} from "../src/scheduler.js";
import { parseScheduleAt } from "../src/time.js";

test("parses local schedule times and rejects the past", () => {
  const now = new Date(2026, 4, 16, 12, 0, 0);
  const parsed = parseScheduleAt("2026-05-16 12:30", now);

  assert.equal(parsed.getFullYear(), 2026);
  assert.equal(parsed.getMonth(), 4);
  assert.equal(parsed.getDate(), 16);
  assert.equal(parsed.getHours(), 12);
  assert.equal(parsed.getMinutes(), 30);
  assert.throws(() => parseScheduleAt("2026-05-16 11:59", now), /future/);
});

test("scheduleCampaignPlan creates one pending job per planned email", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "relay-plan-"));
  const result = await scheduleCampaignPlan({
    campaign: "demo",
    count: 12,
    startDate: "2026-05-19",
    minBatch: 10,
    maxBatch: 15,
    minGap: "7m",
    maxGap: "12m",
    windowStart: "08:00",
    windowEnd: "17:00",
    dryRun: true,
    cwd,
    now: new Date(2026, 4, 18, 12, 0, 0),
  });

  assert.equal(result.planned.length, 12);
  assert.equal(result.jobs.length, 12);

  const jobs = await listScheduledJobs(cwd);
  assert.equal(jobs.length, 12);
  assert.equal(jobs.every((job) => job.status === "pending"), true);
  assert.equal(jobs.every((job) => job.count === 1), true);
  assert.equal(jobs.every((job) => job.over === "1m"), true);
});

test("schedules and cancels a pending campaign job", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "relay-schedule-"));
  const job = await scheduleCampaign({
    campaign: "demo",
    count: 3,
    at: "2026-05-16 12:10",
    every: "2m",
    over: "",
    dryRun: true,
    cwd,
    now: new Date(2026, 4, 16, 12, 0, 0),
  });

  assert.equal(job.status, "pending");
  assert.equal(job.over, "6m");
  assert.equal(job.every, "2m");

  const cancelled = await cancelScheduledJob(job.id, cwd);
  assert.equal(cancelled.status, "cancelled");

  const jobs = await listScheduledJobs(cwd);
  assert.equal(jobs[0].status, "cancelled");
});

test("schedules practice test jobs to the allowed test recipient", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "relay-test-schedule-"));
  const job = await scheduleCampaignTest({
    campaign: "demo",
    row: 4,
    to: "aarohkandy@gmail.com",
    at: "2026-05-16 12:10",
    cwd,
    now: new Date(2026, 4, 16, 12, 0, 0),
  });

  assert.equal(job.kind, "test");
  assert.equal(job.campaign, "demo");
  assert.equal(job.count, 1);
  assert.equal(job.row, 4);
  assert.equal(job.to, "aarohkandy@gmail.com");

  const jobs = await listScheduledJobs(cwd);
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].kind, "test");
});

test("runDueScheduledJobs starts only due pending jobs", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "relay-due-"));
  const now = new Date(2026, 4, 16, 12, 0, 0);
  const due = await scheduleCampaign({
    campaign: "due",
    count: 2,
    at: "2026-05-16 12:01",
    every: "2m",
    over: "",
    dryRun: false,
    cwd,
    now,
  });
  const later = await scheduleCampaign({
    campaign: "later",
    count: 2,
    at: "2026-05-16 12:30",
    every: "2m",
    over: "",
    dryRun: false,
    cwd,
    now,
  });

  const started: string[] = [];
  const results = await runDueScheduledJobs({
    cwd,
    now: new Date(2026, 4, 16, 12, 2, 0),
    startJob: async (job) => {
      started.push(job.id);
      return { pid: 1234 };
    },
  });

  assert.deepEqual(started, [due.id]);
  assert.equal(results.length, 1);
  assert.equal(results[0].status, "started");

  const jobs = await listScheduledJobs(cwd);
  assert.equal(jobs.find((job) => job.id === due.id)?.status, "started");
  assert.equal(jobs.find((job) => job.id === later.id)?.status, "pending");
});

test("runDueScheduledJobs can start a scheduled practice test job", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "relay-due-test-"));
  const now = new Date(2026, 4, 16, 12, 0, 0);
  const due = await scheduleCampaignTest({
    campaign: "demo",
    row: 2,
    to: "aarohkandy@gmail.com",
    at: "2026-05-16 12:01",
    cwd,
    now,
  });

  const started: Array<{ id: string; kind: string | undefined; row: number | null }> = [];
  const results = await runDueScheduledJobs({
    cwd,
    now: new Date(2026, 4, 16, 12, 2, 0),
    startJob: async (job) => {
      started.push({ id: job.id, kind: job.kind, row: job.row });
      return { pid: 4321 };
    },
  });

  assert.deepEqual(started, [{ id: due.id, kind: "test", row: 2 }]);
  assert.equal(results.length, 1);
  assert.equal(results[0].status, "completed");

  const jobs = await listScheduledJobs(cwd);
  assert.equal(jobs.find((job) => job.id === due.id)?.status, "completed");
});

test("runDueScheduledJobs fails a scheduled practice test when sending fails", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "relay-due-test-fail-"));
  const now = new Date(2026, 4, 16, 12, 0, 0);
  const due = await scheduleCampaignTest({
    campaign: "demo",
    row: 2,
    to: "aarohkandy@gmail.com",
    at: "2026-05-16 12:01",
    cwd,
    now,
  });

  const results = await runDueScheduledJobs({
    cwd,
    now: new Date(2026, 4, 16, 12, 2, 0),
    startJob: async () => {
      throw new Error("SMTP connection timed out");
    },
  });

  assert.equal(results.length, 1);
  assert.equal(results[0].status, "failed");
  assert.match(results[0].error ?? "", /SMTP connection timed out/);

  const jobs = await listScheduledJobs(cwd);
  assert.equal(jobs.find((job) => job.id === due.id)?.status, "failed");
});

test("runDueScheduledJobs starts at most one due job per checker pass", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "relay-due-one-"));
  const now = new Date(2026, 4, 16, 12, 0, 0);
  const first = await scheduleCampaign({
    campaign: "first",
    count: 1,
    at: "2026-05-16 12:01",
    every: "2m",
    over: "",
    dryRun: false,
    cwd,
    now,
  });
  const second = await scheduleCampaign({
    campaign: "second",
    count: 1,
    at: "2026-05-16 12:02",
    every: "2m",
    over: "",
    dryRun: false,
    cwd,
    now,
  });

  const started: string[] = [];
  const results = await runDueScheduledJobs({
    cwd,
    now: new Date(2026, 4, 16, 12, 2, 0),
    startJob: async (job) => {
      started.push(job.id);
      return { pid: 1234 };
    },
  });

  assert.deepEqual(started, [first.id]);
  assert.equal(results.length, 1);

  const jobs = await listScheduledJobs(cwd);
  assert.equal(jobs.find((job) => job.id === first.id)?.status, "started");
  assert.equal(jobs.find((job) => job.id === second.id)?.status, "pending");
});

test("runDueScheduledJobs fails stale missed jobs instead of catching up", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "relay-due-stale-"));
  const now = new Date(2026, 4, 16, 12, 0, 0);
  const stale = await scheduleCampaign({
    campaign: "stale",
    count: 1,
    at: "2026-05-16 12:01",
    every: "2m",
    over: "",
    dryRun: false,
    cwd,
    now,
  });

  const started: string[] = [];
  const results = await runDueScheduledJobs({
    cwd,
    now: new Date(2026, 4, 16, 12, 7, 1),
    startJob: async (job) => {
      started.push(job.id);
      return { pid: 1234 };
    },
  });

  assert.deepEqual(started, []);
  assert.equal(results[0].status, "failed");
  assert.match(results[0].error ?? "", /missed its send window/);

  const jobs = await listScheduledJobs(cwd);
  assert.equal(jobs.find((job) => job.id === stale.id)?.status, "failed");
});
