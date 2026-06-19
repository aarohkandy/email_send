import { appendFile, mkdir, open, readFile, rename, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

import { campaignPaths, schedulerPaths } from "./paths.js";
import { resolveSendDuration } from "./send-options.js";
import { buildSendingPlan } from "./sending-plan.js";
import { runSend } from "./sender.js";
import { nowIso, parseDuration, parseScheduleAt, sleep } from "./time.js";
import type { Mailer } from "./types.js";

export type ScheduledJobStatus = "pending" | "started" | "completed" | "cancelled" | "failed";
export type ScheduledJobKind = "send" | "test";

export type ScheduledJob = {
  id: string;
  kind?: ScheduledJobKind;
  campaign: string;
  count: number;
  over: string;
  every: string | null;
  row: number | null;
  to: string | null;
  runAt: string;
  dryRun: boolean;
  status: ScheduledJobStatus;
  createdAt: string;
  startedAt: string | null;
  daemonPid: number | null;
  cancelledAt: string | null;
  error: string | null;
};

export type ScheduleStore = {
  version: 1;
  jobs: ScheduledJob[];
};

export type DueJobResult = {
  id: string;
  campaign: string;
  status: "rescheduled" | "started" | "completed" | "failed";
  pid?: number;
  error?: string;
  count?: number;
  firstRunAt?: string;
  lastRunAt?: string;
};

export type SchedulerHealth = {
  now: string;
  counts: Record<ScheduledJobStatus, number>;
  total: number;
  pending: number;
  due: number;
  overdue: number;
  autoRepairNeeded: boolean;
  nextPending: ScheduledJob | null;
  firstOverdue: ScheduledJob | null;
  nextSafeSendWindow: string;
};

type StartDueJob = (job: ScheduledJob, cwd: string) => Promise<{ pid: number }>;

const EMPTY_STORE: ScheduleStore = { version: 1, jobs: [] };
const MAX_STARTED_JOBS_PER_CHECK = 1;
const AUTO_RESCHEDULE_AFTER_MS = 5 * 60 * 1000;
const MIN_AUTO_RESCHEDULE_SEND_GAP_MS = 7 * 60 * 1000;
const MIN_AUTO_RESCHEDULE_TEST_GAP_MS = 60 * 1000;
const AUTO_RESCHEDULE_SEND_WINDOW_START = { hour: 9, minute: 0 };
const AUTO_RESCHEDULE_SEND_WINDOW_END = { hour: 15, minute: 45 };
const daemonMailer: Mailer = {
  async send() {
    return { messageId: "daemon-parent" };
  },
};

export async function scheduleCampaign(input: {
  campaign: string;
  count: number;
  at: string;
  over: string;
  every: string;
  dryRun: boolean;
  row?: number | null;
  cwd?: string;
  now?: Date;
}) {
  const cwd = input.cwd ?? process.cwd();
  const runAt = parseScheduleAt(input.at, input.now).toISOString();
  const over = resolveSendDuration({
    count: input.count,
    over: input.over,
    every: input.every,
  });
  const store = await readScheduleStore(cwd);
  const job: ScheduledJob = {
    id: randomUUID().slice(0, 8),
    kind: "send",
    campaign: input.campaign,
    count: input.count,
    over,
    every: input.every.trim() || null,
    row: input.row ?? null,
    to: null,
    runAt,
    dryRun: input.dryRun,
    status: "pending",
    createdAt: nowIso(),
    startedAt: null,
    daemonPid: null,
    cancelledAt: null,
    error: null,
  };

  store.jobs.push(job);
  await writeScheduleStore(store, cwd);
  await appendSchedulerEvent({ type: "job_scheduled", id: job.id, campaign: job.campaign }, cwd);

  return job;
}

export async function scheduleCampaignTest(input: {
  campaign: string;
  row: number;
  to: string;
  at: string;
  cwd?: string;
  now?: Date;
}) {
  const cwd = input.cwd ?? process.cwd();
  const runAt = parseScheduleAt(input.at, input.now).toISOString();
  const store = await readScheduleStore(cwd);
  const job: ScheduledJob = {
    id: randomUUID().slice(0, 8),
    kind: "test",
    campaign: input.campaign,
    count: 1,
    over: "1m",
    every: null,
    row: input.row,
    to: input.to,
    runAt,
    dryRun: false,
    status: "pending",
    createdAt: nowIso(),
    startedAt: null,
    daemonPid: null,
    cancelledAt: null,
    error: null,
  };

  store.jobs.push(job);
  await writeScheduleStore(store, cwd);
  await appendSchedulerEvent(
    { type: "test_job_scheduled", id: job.id, campaign: job.campaign, row: job.row, to: job.to },
    cwd,
  );

  return job;
}

export async function scheduleCampaignPlan(input: {
  campaign: string;
  count: number;
  startDate: string;
  minBatch: number;
  maxBatch: number;
  minGap: string;
  maxGap: string;
  windowStart: string;
  windowEnd: string;
  dryRun: boolean;
  skipWeekends?: boolean;
  skipUsHolidays?: boolean;
  spreadEvenly?: boolean;
  rows?: number[];
  seed?: string;
  cwd?: string;
  now?: Date;
}) {
  const cwd = input.cwd ?? process.cwd();
  const planned = buildSendingPlan({
    totalCount: input.count,
    startDate: input.startDate,
    minBatch: input.minBatch,
    maxBatch: input.maxBatch,
    minGap: input.minGap,
    maxGap: input.maxGap,
    windowStart: input.windowStart,
    windowEnd: input.windowEnd,
    skipWeekends: input.skipWeekends,
    skipUsHolidays: input.skipUsHolidays,
    spreadEvenly: input.spreadEvenly,
    seed: input.seed,
    now: input.now,
  });
  const jobs = await scheduleCampaignAtTimes({
    campaign: input.campaign,
    planned,
    rows: input.rows,
    dryRun: input.dryRun,
    cwd,
  });

  await appendSchedulerEvent(
    {
      type: "plan_scheduled",
      campaign: input.campaign,
      count: input.count,
      jobs: jobs.map((job) => job.id),
    },
    cwd,
  );

  return { planned, jobs };
}

export async function scheduleCampaignAtTimes(input: {
  campaign: string;
  planned: Array<{ runAt: Date }>;
  rows?: number[];
  dryRun: boolean;
  cwd?: string;
}) {
  const cwd = input.cwd ?? process.cwd();
  if (input.rows && input.rows.length !== input.planned.length) {
    throw new Error("Scheduled rows and planned sends must have the same length.");
  }
  const store = await readScheduleStore(cwd);
  const jobs: ScheduledJob[] = input.planned.map((send, index) => ({
    id: randomUUID().slice(0, 8),
    kind: "send",
    campaign: input.campaign,
    count: 1,
    over: "1m",
    every: null,
    row: input.rows?.[index] ?? null,
    to: null,
    runAt: send.runAt.toISOString(),
    dryRun: input.dryRun,
    status: "pending",
    createdAt: nowIso(),
    startedAt: null,
    daemonPid: null,
    cancelledAt: null,
    error: null,
  }));

  store.jobs.push(...jobs);
  await writeScheduleStore(store, cwd);
  await appendSchedulerEvent(
    {
      type: "smart_plan_scheduled",
      campaign: input.campaign,
      count: jobs.length,
      jobs: jobs.map((job) => job.id),
    },
    cwd,
  );

  return jobs;
}

export async function listScheduledJobs(cwd = process.cwd()) {
  return (await readScheduleStore(cwd)).jobs;
}

export async function getSchedulerHealth(input: {
  cwd?: string;
  now?: Date;
} = {}): Promise<SchedulerHealth> {
  const cwd = input.cwd ?? process.cwd();
  const now = input.now ?? new Date();
  const jobs = (await readScheduleStore(cwd)).jobs;
  const counts: Record<ScheduledJobStatus, number> = {
    pending: 0,
    started: 0,
    completed: 0,
    cancelled: 0,
    failed: 0,
  };

  for (const job of jobs) {
    counts[job.status] += 1;
  }

  const pending = jobs
    .filter((job) => job.status === "pending")
    .sort((left, right) => new Date(left.runAt).getTime() - new Date(right.runAt).getTime());
  const due = pending.filter((job) => new Date(job.runAt).getTime() <= now.getTime());
  const overdue = pending.filter(
    (job) => now.getTime() - new Date(job.runAt).getTime() > AUTO_RESCHEDULE_AFTER_MS,
  );

  return {
    now: now.toISOString(),
    counts,
    total: jobs.length,
    pending: counts.pending,
    due: due.length,
    overdue: overdue.length,
    autoRepairNeeded: overdue.length > 0,
    nextPending: pending[0] ?? null,
    firstOverdue: overdue[0] ?? null,
    nextSafeSendWindow: new Date(nextAllowedSendTime(now.getTime())).toISOString(),
  };
}

export async function cancelScheduledJob(id: string, cwd = process.cwd()) {
  const store = await readScheduleStore(cwd);
  const job = store.jobs.find((entry) => entry.id === id);

  if (!job) {
    throw new Error(`Scheduled job not found: ${id}`);
  }
  if (job.status !== "pending") {
    throw new Error(`Only pending jobs can be cancelled. Job ${id} is ${job.status}.`);
  }

  job.status = "cancelled";
  job.cancelledAt = nowIso();
  await writeScheduleStore(store, cwd);
  await appendSchedulerEvent({ type: "job_cancelled", id: job.id, campaign: job.campaign }, cwd);

  return job;
}

export async function cancelPendingScheduledJobsForCampaign(input: {
  campaign: string;
  cwd?: string;
}) {
  const cwd = input.cwd ?? process.cwd();
  const store = await readScheduleStore(cwd);
  const now = nowIso();
  const cancelled: ScheduledJob[] = [];

  for (const job of store.jobs) {
    if (job.campaign !== input.campaign || job.status !== "pending") {
      continue;
    }

    job.status = "cancelled";
    job.cancelledAt = now;
    cancelled.push(job);
  }

  if (cancelled.length > 0) {
    await writeScheduleStore(store, cwd);
    await appendSchedulerEvent(
      {
        type: "campaign_pending_jobs_cancelled",
        campaign: input.campaign,
        count: cancelled.length,
        jobs: cancelled.map((job) => job.id),
      },
      cwd,
    );
  }

  return {
    campaign: input.campaign,
    cancelled,
    cancelledCount: cancelled.length,
  };
}

export async function runDueScheduledJobs(input: {
  cwd?: string;
  now?: Date;
  startJob?: StartDueJob;
} = {}) {
  const cwd = input.cwd ?? process.cwd();
  const now = input.now ?? new Date();
  const startJob = input.startJob ?? startDaemonForJob;
  const store = await readScheduleStore(cwd);
  const results: DueJobResult[] = [];
  const rescheduled = await autoRescheduleOverduePendingJobs(store, cwd, now);
  let changed = rescheduled !== null;
  let startedJobs = 0;

  if (rescheduled) {
    results.push({
      id: rescheduled.firstJob,
      campaign: rescheduled.campaign,
      status: "rescheduled",
      count: rescheduled.count,
      firstRunAt: rescheduled.firstNewRunAt,
      lastRunAt: rescheduled.lastNewRunAt,
    });
  }

  const dueJobs = store.jobs
    .filter((job) => job.status === "pending" && new Date(job.runAt).getTime() <= now.getTime())
    .sort((left, right) => new Date(left.runAt).getTime() - new Date(right.runAt).getTime());

  for (const job of dueJobs) {
    if (startedJobs >= MAX_STARTED_JOBS_PER_CHECK) {
      continue;
    }

    try {
      const started = await startJob(job, cwd);
      job.status = job.kind === "test" ? "completed" : "started";
      job.startedAt = nowIso();
      job.daemonPid = started.pid;
      job.error = null;
      startedJobs += 1;
      results.push({ id: job.id, campaign: job.campaign, status: job.status, pid: started.pid });
      await appendSchedulerEvent(
        {
          type: job.status === "completed" ? "job_completed" : "job_started",
          id: job.id,
          campaign: job.campaign,
          pid: started.pid,
        },
        cwd,
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      job.status = "failed";
      job.error = message;
      results.push({ id: job.id, campaign: job.campaign, status: "failed", error: message });
      await appendSchedulerEvent(
        { type: "job_failed", id: job.id, campaign: job.campaign, error: message },
        cwd,
      );
    }

    changed = true;
  }

  if (changed) {
    await writeScheduleStore(store, cwd);
  }

  return results;
}

async function autoRescheduleOverduePendingJobs(
  store: ScheduleStore,
  cwd: string,
  now: Date,
) {
  const pending = store.jobs
    .filter((job) => job.status === "pending")
    .sort((left, right) => new Date(left.runAt).getTime() - new Date(right.runAt).getTime());

  if (pending.length === 0) {
    return null;
  }

  const earliestRunAt = new Date(pending[0].runAt).getTime();
  if (now.getTime() - earliestRunAt <= AUTO_RESCHEDULE_AFTER_MS) {
    return null;
  }

  let previousOriginalRunAt = earliestRunAt;
  let previousRescheduledRunAt = nextAllowedRunTime(pending[0], now.getTime());
  let previousJob = pending[0];
  const changedJobs: Array<{ id: string; oldRunAt: string; newRunAt: string }> = [];

  for (let index = 0; index < pending.length; index += 1) {
    const job = pending[index];
    const originalRunAt = new Date(job.runAt).getTime();
    let nextRunAt = originalRunAt;

    if (index === 0) {
      nextRunAt = previousRescheduledRunAt;
    } else {
      const plannedGap = Math.max(
        minAutoRescheduleGapMs(previousJob, job),
        originalRunAt - previousOriginalRunAt,
      );
      const earliestAllowed = previousRescheduledRunAt + plannedGap;
      if (nextRunAt < earliestAllowed) {
        nextRunAt = earliestAllowed;
      }
      nextRunAt = nextAllowedRunTime(job, nextRunAt);
    }

    if (nextRunAt !== originalRunAt) {
      const oldRunAt = job.runAt;
      job.runAt = new Date(nextRunAt).toISOString();
      job.error = null;
      changedJobs.push({ id: job.id, oldRunAt, newRunAt: job.runAt });
    }

    previousOriginalRunAt = originalRunAt;
    previousRescheduledRunAt = nextRunAt;
    previousJob = job;
  }

  if (changedJobs.length === 0) {
    return null;
  }

  const first = changedJobs[0];
  const last = changedJobs[changedJobs.length - 1];
  const summary = {
    campaign: pending[0].campaign,
    count: changedJobs.length,
    firstJob: first.id,
    firstOldRunAt: first.oldRunAt,
    firstNewRunAt: first.newRunAt,
    lastJob: last.id,
    lastOldRunAt: last.oldRunAt,
    lastNewRunAt: last.newRunAt,
  };

  await appendSchedulerEvent(
    {
      type: "jobs_auto_rescheduled_after_missed_window",
      ...summary,
    },
    cwd,
  );

  return summary;
}

function minAutoRescheduleGapMs(left: ScheduledJob, right: ScheduledJob) {
  const baseline = (left.kind ?? "send") === "test" && (right.kind ?? "send") === "test"
    ? MIN_AUTO_RESCHEDULE_TEST_GAP_MS
    : MIN_AUTO_RESCHEDULE_SEND_GAP_MS;
  return Math.max(baseline, safeDurationMs(left.over));
}

function nextAllowedRunTime(job: ScheduledJob, candidateMs: number) {
  return (job.kind ?? "send") === "test"
    ? candidateMs
    : nextAllowedSendTime(candidateMs, { allowWeekends: isWeekend(new Date(job.runAt)) });
}

function nextAllowedSendTime(candidateMs: number, options: { allowWeekends?: boolean } = {}) {
  let candidate = new Date(candidateMs);

  while (!isEligibleSendDay(candidate, options)) {
    candidate = atAutoWindowStart(addDays(candidate, 1));
  }

  const start = atAutoWindowStart(candidate);
  const end = atAutoWindowEnd(candidate);

  if (candidate.getTime() < start.getTime()) {
    return start.getTime();
  }
  if (candidate.getTime() <= end.getTime()) {
    return candidate.getTime();
  }

  return nextAllowedSendTime(atAutoWindowStart(addDays(candidate, 1)).getTime(), options);
}

function isEligibleSendDay(date: Date, options: { allowWeekends?: boolean } = {}) {
  return (options.allowWeekends || !isWeekend(date)) && !isCommonUsHoliday(date);
}

function isWeekend(date: Date) {
  return date.getDay() === 0 || date.getDay() === 6;
}

function isCommonUsHoliday(date: Date) {
  const month = date.getMonth();
  const day = date.getDate();
  const weekday = date.getDay();

  if (
    isObservedFixedHoliday(date, 0, 1) ||
    isObservedFixedHoliday(date, 5, 19) ||
    isObservedFixedHoliday(date, 6, 4) ||
    isObservedFixedHoliday(date, 11, 25)
  ) {
    return true;
  }
  if (month === 4 && weekday === 1 && day + 7 > 31) {
    return true;
  }
  if (month === 8 && weekday === 1 && day <= 7) {
    return true;
  }
  if (month === 10 && weekday === 4 && day >= 22 && day <= 28) {
    return true;
  }
  return false;
}

function isObservedFixedHoliday(date: Date, month: number, day: number) {
  if (date.getMonth() === month && date.getDate() === day) {
    return true;
  }

  const holiday = new Date(date.getFullYear(), month, day, 0, 0, 0, 0);
  if (holiday.getDay() === 6) {
    return sameDate(date, new Date(date.getFullYear(), month, day - 1, 0, 0, 0, 0));
  }
  if (holiday.getDay() === 0) {
    return sameDate(date, new Date(date.getFullYear(), month, day + 1, 0, 0, 0, 0));
  }
  return false;
}

function sameDate(left: Date, right: Date) {
  return (
    left.getFullYear() === right.getFullYear() &&
    left.getMonth() === right.getMonth() &&
    left.getDate() === right.getDate()
  );
}

function addDays(date: Date, days: number) {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + days, 0, 0, 0, 0);
}

function atAutoWindowStart(date: Date) {
  return new Date(
    date.getFullYear(),
    date.getMonth(),
    date.getDate(),
    AUTO_RESCHEDULE_SEND_WINDOW_START.hour,
    AUTO_RESCHEDULE_SEND_WINDOW_START.minute,
    0,
    0,
  );
}

function atAutoWindowEnd(date: Date) {
  return new Date(
    date.getFullYear(),
    date.getMonth(),
    date.getDate(),
    AUTO_RESCHEDULE_SEND_WINDOW_END.hour,
    AUTO_RESCHEDULE_SEND_WINDOW_END.minute,
    0,
    0,
  );
}

function safeDurationMs(value: string) {
  try {
    return parseDuration(value);
  } catch {
    return 0;
  }
}

async function startDaemonForJob(job: ScheduledJob, cwd: string) {
  if (job.kind === "test") {
    return startTestWorkerForJob(job, cwd);
  }

  const result = await runSend(
    {
      slug: job.campaign,
      count: job.count,
      over: job.over,
      daemon: true,
      daemonWorker: false,
      dryRun: job.dryRun,
      row: job.row,
      cwd,
    },
    daemonMailer,
  );

  if (!("pid" in result)) {
    throw new Error("Expected background worker to start.");
  }

  return { pid: result.pid };
}

async function startTestWorkerForJob(job: ScheduledJob, cwd: string) {
  if (!job.row || !job.to) {
    throw new Error("Scheduled test job is missing row or recipient.");
  }

  const paths = campaignPaths(job.campaign, cwd);
  const cliPath = fileURLToPath(import.meta.url).replace(/scheduler\.js$/, "cli.js");
  const args = [
    cliPath,
    "test",
    "--campaign",
    job.campaign,
    "--row",
    String(job.row),
    "--to",
    job.to,
  ];
  const out = await open(paths.workerOut, "a");
  const err = await open(paths.workerErr, "a");

  let pid = 0;
  let exitCode: number | null = null;
  try {
    const child = spawn(process.execPath, args, {
      cwd,
      stdio: ["ignore", out.fd, err.fd],
      windowsHide: true,
    });
    pid = child.pid ?? 0;
    exitCode = await new Promise<number | null>((resolve, reject) => {
      child.once("error", reject);
      child.once("exit", (code) => resolve(code));
    });
  } finally {
    await out.close();
    await err.close();
  }

  if (exitCode !== 0) {
    throw new Error(`Scheduled practice test failed. See ${paths.workerErr}`);
  }

  return { pid };
}

async function readScheduleStore(cwd: string): Promise<ScheduleStore> {
  const paths = schedulerPaths(cwd);
  await mkdir(paths.logs, { recursive: true });

  try {
    return JSON.parse(await readFile(paths.jobs, "utf8")) as ScheduleStore;
  } catch (error) {
    if (isMissingFile(error)) {
      return { ...EMPTY_STORE, jobs: [] };
    }
    throw error;
  }
}

async function writeScheduleStore(store: ScheduleStore, cwd: string) {
  const paths = schedulerPaths(cwd);
  await mkdir(dirname(paths.jobs), { recursive: true });
  const temp = `${paths.jobs}.tmp`;
  await writeFile(temp, `${JSON.stringify(store, null, 2)}\n`, "utf8");
  await renameWithRetry(temp, paths.jobs);
}

async function appendSchedulerEvent(event: Record<string, unknown>, cwd: string) {
  const paths = schedulerPaths(cwd);
  await mkdir(dirname(paths.events), { recursive: true });
  await appendFile(paths.events, `${JSON.stringify({ at: nowIso(), ...event })}\n`, "utf8");
}

function isMissingFile(error: unknown) {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: string }).code === "ENOENT"
  );
}

async function renameWithRetry(from: string, to: string) {
  for (let attempt = 0; attempt < 6; attempt += 1) {
    try {
      await rename(from, to);
      return;
    } catch (error) {
      if (!isWindowsFileBusy(error) || attempt === 5) {
        throw error;
      }
      await sleep(50 * (attempt + 1));
    }
  }
}

function isWindowsFileBusy(error: unknown) {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    ((error as { code?: string }).code === "EPERM" ||
      (error as { code?: string }).code === "EBUSY")
  );
}
