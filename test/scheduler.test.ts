import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  cancelPendingScheduledJobsForCampaign,
  cancelScheduledJob,
  getSchedulerHealth,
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

test("scheduleCampaignPlan pins rows to saved one-email jobs", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "relay-plan-rows-"));
  const rows = [11, 22, 33, 44];
  const result = await scheduleCampaignPlan({
    campaign: "demo",
    count: rows.length,
    startDate: "2026-05-19",
    minBatch: rows.length,
    maxBatch: rows.length,
    minGap: "7m",
    maxGap: "12m",
    windowStart: "08:00",
    windowEnd: "17:00",
    dryRun: true,
    rows,
    cwd,
    now: new Date(2026, 4, 18, 12, 0, 0),
  });

  assert.equal(result.jobs.length, rows.length);
  assert.deepEqual(result.jobs.map((job) => job.row), rows);

  const jobs = await listScheduledJobs(cwd);
  assert.deepEqual(jobs.map((job) => job.row), rows);
});

test("scheduleCampaignPlan rejects row counts that do not match planned sends", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "relay-plan-rows-mismatch-"));
  await assert.rejects(
    () =>
      scheduleCampaignPlan({
        campaign: "demo",
        count: 4,
        startDate: "2026-05-19",
        minBatch: 4,
        maxBatch: 4,
        minGap: "7m",
        maxGap: "12m",
        windowStart: "08:00",
        windowEnd: "17:00",
        dryRun: true,
        rows: [1, 2, 3],
        cwd,
        now: new Date(2026, 4, 18, 12, 0, 0),
      }),
    /same length/,
  );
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

test("cancelPendingScheduledJobsForCampaign only cancels matching pending jobs", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "relay-schedule-cancel-campaign-"));
  const now = new Date(2026, 4, 16, 12, 0, 0);
  const first = await scheduleCampaign({
    campaign: "demo",
    count: 1,
    at: "2026-05-16 12:10",
    every: "2m",
    over: "",
    dryRun: true,
    cwd,
    now,
  });
  const second = await scheduleCampaign({
    campaign: "demo",
    count: 1,
    at: "2026-05-16 12:20",
    every: "2m",
    over: "",
    dryRun: true,
    cwd,
    now,
  });
  const other = await scheduleCampaign({
    campaign: "other",
    count: 1,
    at: "2026-05-16 12:30",
    every: "2m",
    over: "",
    dryRun: true,
    cwd,
    now,
  });

  const result = await cancelPendingScheduledJobsForCampaign({ campaign: "demo", cwd });

  assert.equal(result.cancelledCount, 2);
  const jobs = await listScheduledJobs(cwd);
  assert.equal(jobs.find((job) => job.id === first.id)?.status, "cancelled");
  assert.equal(jobs.find((job) => job.id === second.id)?.status, "cancelled");
  assert.equal(jobs.find((job) => job.id === other.id)?.status, "pending");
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

test("runDueScheduledJobs rolls stale missed jobs forward instead of burning them", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "relay-due-stale-"));
  const now = new Date(2026, 4, 20, 12, 0, 0);
  const first = await scheduleCampaign({
    campaign: "demo",
    count: 1,
    at: "2026-05-20 12:01",
    every: "2m",
    over: "",
    dryRun: false,
    cwd,
    now,
  });
  const second = await scheduleCampaign({
    campaign: "demo",
    count: 1,
    at: "2026-05-20 12:11",
    every: "2m",
    over: "",
    dryRun: false,
    cwd,
    now,
  });
  const third = await scheduleCampaign({
    campaign: "demo",
    count: 1,
    at: "2026-05-20 12:21",
    every: "2m",
    over: "",
    dryRun: false,
    cwd,
    now,
  });

  const started: string[] = [];
  const runNow = new Date(2026, 4, 20, 12, 20, 0);
  const results = await runDueScheduledJobs({
    cwd,
    now: runNow,
    startJob: async (job) => {
      started.push(job.id);
      return { pid: 1234 };
    },
  });

  assert.deepEqual(started, [first.id]);
  assert.equal(results[0].status, "rescheduled");
  assert.equal(results[0].count, 3);
  assert.equal(results[1].status, "started");

  const jobs = await listScheduledJobs(cwd);
  assert.equal(jobs.find((job) => job.id === first.id)?.status, "started");
  assert.equal(jobs.find((job) => job.id === second.id)?.status, "pending");
  assert.equal(
    new Date(jobs.find((job) => job.id === second.id)?.runAt ?? "").getTime(),
    runNow.getTime() + 10 * 60 * 1000,
  );
  assert.equal(
    new Date(jobs.find((job) => job.id === third.id)?.runAt ?? "").getTime(),
    runNow.getTime() + 20 * 60 * 1000,
  );
  assert.equal(jobs.some((job) => job.status === "failed"), false);
});

test("runDueScheduledJobs repairs stale sends into the next safe send window", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "relay-due-window-"));
  const now = new Date(2026, 4, 20, 12, 0, 0);
  const first = await scheduleCampaign({
    campaign: "demo",
    count: 1,
    at: "2026-05-20 12:01",
    every: "2m",
    over: "",
    dryRun: false,
    cwd,
    now,
  });
  const second = await scheduleCampaign({
    campaign: "demo",
    count: 1,
    at: "2026-05-20 12:11",
    every: "2m",
    over: "",
    dryRun: false,
    cwd,
    now,
  });

  const started: string[] = [];
  const results = await runDueScheduledJobs({
    cwd,
    now: new Date(2026, 4, 20, 20, 30, 0),
    startJob: async (job) => {
      started.push(job.id);
      return { pid: 1234 };
    },
  });

  assert.deepEqual(started, []);
  assert.equal(results[0].status, "rescheduled");

  const jobs = await listScheduledJobs(cwd);
  const firstJob = jobs.find((job) => job.id === first.id);
  const secondJob = jobs.find((job) => job.id === second.id);
  assert.equal(firstJob?.status, "pending");
  assert.equal(firstJob?.runAt, new Date(2026, 4, 21, 9, 0, 0).toISOString());
  assert.equal(secondJob?.runAt, new Date(2026, 4, 21, 9, 10, 0).toISOString());
});

test("runDueScheduledJobs preserves weekend repair windows for weekend jobs", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "relay-due-weekend-window-"));
  const now = new Date(2026, 5, 6, 9, 0, 0);
  const first = await scheduleCampaign({
    campaign: "demo",
    count: 1,
    at: "2026-06-06 09:34",
    every: "2m",
    over: "",
    dryRun: false,
    cwd,
    now,
  });
  const second = await scheduleCampaign({
    campaign: "demo",
    count: 1,
    at: "2026-06-06 11:28",
    every: "2m",
    over: "",
    dryRun: false,
    cwd,
    now,
  });

  const results = await runDueScheduledJobs({
    cwd,
    now: new Date(2026, 5, 6, 16, 10, 0),
    startJob: async () => {
      throw new Error("No jobs should start after the repair window closes.");
    },
  });

  assert.equal(results[0].status, "rescheduled");

  const jobs = await listScheduledJobs(cwd);
  const firstJob = jobs.find((job) => job.id === first.id);
  const secondJob = jobs.find((job) => job.id === second.id);
  assert.equal(firstJob?.status, "pending");
  assert.equal(firstJob?.runAt, new Date(2026, 5, 7, 9, 0, 0).toISOString());
  assert.equal(secondJob?.runAt, new Date(2026, 5, 7, 10, 54, 0).toISOString());
});

test("getSchedulerHealth reports overdue pending jobs", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "relay-health-"));
  await scheduleCampaign({
    campaign: "demo",
    count: 1,
    at: "2026-05-20 12:01",
    every: "2m",
    over: "",
    dryRun: false,
    cwd,
    now: new Date(2026, 4, 20, 12, 0, 0),
  });

  const health = await getSchedulerHealth({
    cwd,
    now: new Date(2026, 4, 20, 12, 10, 1),
  });

  assert.equal(health.pending, 1);
  assert.equal(health.due, 1);
  assert.equal(health.overdue, 1);
  assert.equal(health.autoRepairNeeded, true);
  assert.equal(health.nextPending?.campaign, "demo");
});
