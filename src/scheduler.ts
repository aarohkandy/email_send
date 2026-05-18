import { appendFile, mkdir, open, readFile, rename, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

import { campaignPaths, schedulerPaths } from "./paths.js";
import { resolveSendDuration } from "./send-options.js";
import { buildSendingPlan } from "./sending-plan.js";
import { runSend } from "./sender.js";
import { nowIso, parseScheduleAt, sleep } from "./time.js";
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
  status: "started" | "completed" | "failed";
  pid?: number;
  error?: string;
};

type StartDueJob = (job: ScheduledJob, cwd: string) => Promise<{ pid: number }>;

const EMPTY_STORE: ScheduleStore = { version: 1, jobs: [] };
const MAX_STARTED_JOBS_PER_CHECK = 1;
const MAX_JOB_LATENESS_MS = 5 * 60 * 1000;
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
    row: null,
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
    seed: input.seed,
    now: input.now,
  });
  const jobs: ScheduledJob[] = [];

  for (const send of planned) {
    jobs.push(
      await scheduleCampaign({
        campaign: input.campaign,
        count: 1,
        at: send.runAt.toISOString(),
        over: "1m",
        every: "",
        dryRun: input.dryRun,
        cwd,
        now: input.now,
      }),
    );
  }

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

export async function listScheduledJobs(cwd = process.cwd()) {
  return (await readScheduleStore(cwd)).jobs;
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
  let changed = false;
  let startedJobs = 0;
  const dueJobs = store.jobs
    .filter((job) => job.status === "pending" && new Date(job.runAt).getTime() <= now.getTime())
    .sort((left, right) => new Date(left.runAt).getTime() - new Date(right.runAt).getTime());

  for (const job of dueJobs) {
    const lateMs = now.getTime() - new Date(job.runAt).getTime();

    if (lateMs > MAX_JOB_LATENESS_MS) {
      const message = "Scheduled job missed its send window; reschedule to avoid catch-up bursts.";
      job.status = "failed";
      job.error = message;
      results.push({ id: job.id, campaign: job.campaign, status: "failed", error: message });
      await appendSchedulerEvent(
        { type: "job_failed", id: job.id, campaign: job.campaign, error: message },
        cwd,
      );
      changed = true;
      continue;
    }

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
