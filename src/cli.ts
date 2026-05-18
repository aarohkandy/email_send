#!/usr/bin/env node

import { booleanFlag, intFlag, parseArgs, requireString, stringFlag } from "./args.js";
import { ALLOWED_GMAIL_USER, loadEnvFiles, readGmailEnv } from "./env.js";
import { createGmailMailer } from "./mailer.js";
import { campaignPaths } from "./paths.js";
import {
  cancelScheduledJob,
  listScheduledJobs,
  runDueScheduledJobs,
  scheduleCampaign,
  scheduleCampaignPlan,
  scheduleCampaignTest,
} from "./scheduler.js";
import { resolveSendDuration } from "./send-options.js";
import { runSend } from "./sender.js";
import {
  buildPreflightReport,
  type PreflightReport,
  type PreflightScheduleOptions,
} from "./preflight.js";
import {
  appendEvent,
  createCampaign,
  loadCampaign,
  readFailed,
  readSent,
  saveState,
} from "./store.js";
import { nowIso, parseDuration, parseScheduleAt } from "./time.js";
import {
  fingerprintCampaign,
  renderRecipient,
  selectRow,
  validateCampaign,
} from "./validate.js";
import { buildTestMessage } from "./test-message.js";

loadEnvFiles();

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});

async function main() {
  const { command, flags } = parseArgs(process.argv.slice(2));

  switch (command) {
    case "new":
      return commandNew(flags);
    case "validate":
      return commandValidate(flags);
    case "preview":
      return commandPreview(flags);
    case "test":
      return commandTest(flags);
    case "approve":
      return commandApprove(flags);
    case "preflight":
      return commandPreflight(flags);
    case "send":
      return commandSend(flags);
    case "status":
      return commandStatus(flags);
    case "pause":
      return commandPause(flags);
    case "resume":
      return commandResume(flags);
    case "schedule":
      return commandSchedule(flags);
    case "schedule-plan":
      return commandSchedulePlan(flags);
    case "schedule-test":
      return commandScheduleTest(flags);
    case "schedule-list":
      return commandScheduleList();
    case "schedule-cancel":
      return commandScheduleCancel(flags);
    case "schedule-run-due":
      return commandScheduleRunDue();
    default:
      printHelp();
  }
}

async function commandNew(flags: Record<string, string | boolean>) {
  const name = requireString(flags, "name");
  const created = await createCampaign(name);
  console.log(`Created campaign ${created.slug}`);
  console.log(created.dir);
}

async function commandValidate(flags: Record<string, string | boolean>) {
  const campaign = await loadCampaign(requireString(flags, "campaign"));
  const issues = validateCampaign(campaign);

  if (issues.length > 0) {
    console.log("Campaign has issues:");
    for (const issue of issues) {
      console.log(`- ${issue}`);
    }
    process.exitCode = 1;
    return;
  }

  console.log("Campaign is valid.");
  console.log(`${campaign.recipients.rows.length} recipient rows found.`);
}

async function commandPreview(flags: Record<string, string | boolean>) {
  const campaign = await loadCampaign(requireString(flags, "campaign"));
  throwIfInvalid(campaign);

  const row = selectRow(campaign, intFlag(flags, "row") ?? 1);
  const rendered = renderRecipient(campaign, row);

  console.log(`To: ${row.email}`);
  console.log(`Subject: ${rendered.subject}`);
  console.log("");
  console.log(rendered.body);
}

async function commandTest(flags: Record<string, string | boolean>) {
  const slug = requireString(flags, "campaign");
  const campaign = await loadCampaign(slug);
  throwIfInvalid(campaign);

  const gmail = readGmailEnv();
  const to = stringFlag(flags, "to") || gmail.testEmail;

  if (!to) {
    throw new Error("Missing --to and TEST_EMAIL is not set.");
  }
  ensureAllowedGmailAddress(to, "--to");

  const row = selectRow(campaign, intFlag(flags, "row") ?? 1);
  const rendered = renderRecipient(campaign, row);
  const testMessage = buildTestMessage({
    rowNumber: row.rowNumber,
    originalTo: row.email,
    subject: rendered.subject,
    body: rendered.body,
  });
  const mailer = createGmailMailer(gmail);
  const result = await mailer.send({
    to,
    subject: testMessage.subject,
    text: testMessage.body,
    fromName: campaign.config.fromName,
    replyTo: campaign.config.replyTo,
    attachments: campaign.config.attachments,
  });
  const fingerprint = fingerprintCampaign(campaign);
  const state = {
    ...campaign.state,
    approved: false,
    approvedAt: null,
    approvedFingerprint: null,
    lastTest: {
      at: nowIso(),
      row: row.rowNumber,
      to,
      messageId: result.messageId,
      fingerprint,
    },
  };

  await saveState(slug, state);
  await appendEvent(slug, {
    type: "test_sent",
    row: row.rowNumber,
    originalTo: row.email,
    to,
    subject: testMessage.subject,
    messageId: result.messageId,
  });

  console.log(`Test sent to ${to}`);
  console.log(`Message ID: ${result.messageId}`);
}

async function commandApprove(flags: Record<string, string | boolean>) {
  const slug = requireString(flags, "campaign");
  const campaign = await loadCampaign(slug);
  throwIfInvalid(campaign);

  const fingerprint = fingerprintCampaign(campaign);

  if (!campaign.state.lastTest || campaign.state.lastTest.fingerprint !== fingerprint) {
    throw new Error("Send a successful test for the current template/CSV content before approval.");
  }

  await saveState(slug, {
    ...campaign.state,
    approved: true,
    approvedAt: nowIso(),
    approvedFingerprint: fingerprint,
    paused: false,
    pauseReason: null,
  });
  await appendEvent(slug, { type: "campaign_approved" });

  console.log(`Campaign ${slug} approved.`);
}

async function commandPreflight(flags: Record<string, string | boolean>) {
  const slug = requireString(flags, "campaign");
  const count = intFlag(flags, "count");

  if (!count) {
    throw new Error("Missing --count.");
  }

  const startDate = stringFlag(flags, "startDate");
  const schedule = startDate ? buildPreflightSchedule(flags, slug, count, startDate) : undefined;
  const report = await buildPreflightReport({
    slug,
    count,
    schedule,
  });

  printPreflightReport(report);
  if (!report.ok) {
    process.exitCode = 1;
  }
}

async function commandSend(flags: Record<string, string | boolean>) {
  const slug = requireString(flags, "campaign");
  const count = intFlag(flags, "count");
  const overFlag = stringFlag(flags, "over");
  const everyFlag = stringFlag(flags, "every");

  if (!count) {
    throw new Error("Missing --count.");
  }
  const over = resolveSendDuration({ count, over: overFlag, every: everyFlag });
  const dryRun = booleanFlag(flags, "dryRun");
  const mailer = dryRun
    ? { send: async () => ({ messageId: "dry-run" }) }
    : createGmailMailer(readGmailEnv());
  const result = await runSend(
    {
      slug,
      count,
      over,
      daemon: booleanFlag(flags, "daemon"),
      daemonWorker: booleanFlag(flags, "daemonWorker"),
      dryRun,
    },
    mailer,
  );

  if ("pid" in result) {
    console.log(`Background worker started with PID ${result.pid}.`);
    console.log(campaignPaths(slug).workerOut);
    return;
  }

  if (dryRun) {
    console.log(`Dry run planned ${result.planned} emails.`);
  } else {
    console.log(`Send finished. Attempted ${result.planned} emails.`);
  }
  console.log(`Interval: ${Math.ceil(result.intervalMs / 1000)} seconds.`);
}

async function commandStatus(flags: Record<string, string | boolean>) {
  const slug = requireString(flags, "campaign");
  const campaign = await loadCampaign(slug);
  const sent = await readSent(slug);
  const failed = await readFailed(slug);
  const currentFingerprint = fingerprintCampaign(campaign);
  const approvedCurrent =
    campaign.state.approved && campaign.state.approvedFingerprint === currentFingerprint;
  const sentIds = new Set(sent.map((record) => record.rowId));
  const failedIds = new Set(failed.map((record) => record.rowId));
  const pending = campaign.recipients.rows.filter(
    (row) => !sentIds.has(row.rowId) && !failedIds.has(row.rowId),
  ).length;

  console.log(`Campaign: ${campaign.config.name} (${slug})`);
  console.log(
    `Approved: ${
      approvedCurrent ? "yes" : campaign.state.approved ? "stale (files changed since approval)" : "no"
    }`,
  );
  console.log(`Paused: ${campaign.state.paused ? `yes (${campaign.state.pauseReason})` : "no"}`);
  console.log(`Recipients: ${campaign.recipients.rows.length}`);
  console.log(`Pending: ${pending}`);
  console.log(`Sent: ${sent.length}`);
  console.log(`Failed: ${failed.length}`);
  console.log(`Last test: ${campaign.state.lastTest?.at ?? "none"}`);
  console.log(`Last run: ${campaign.state.lastRunAt ?? "none"}`);
}

async function commandPause(flags: Record<string, string | boolean>) {
  const slug = requireString(flags, "campaign");
  const campaign = await loadCampaign(slug);
  const reason = stringFlag(flags, "reason") || "Paused manually.";

  await saveState(slug, {
    ...campaign.state,
    paused: true,
    pauseReason: reason,
  });
  await appendEvent(slug, { type: "campaign_paused", reason });
  console.log(`Campaign ${slug} paused.`);
}

async function commandResume(flags: Record<string, string | boolean>) {
  const slug = requireString(flags, "campaign");
  const campaign = await loadCampaign(slug);

  await saveState(slug, {
    ...campaign.state,
    paused: false,
    pauseReason: null,
  });
  await appendEvent(slug, { type: "campaign_resumed" });
  console.log(`Campaign ${slug} resumed.`);
}

async function commandSchedule(flags: Record<string, string | boolean>) {
  const slug = requireString(flags, "campaign");
  const count = intFlag(flags, "count");
  const at = requireString(flags, "at");

  if (!count) {
    throw new Error("Missing --count.");
  }

  const campaign = await loadCampaign(slug);
  throwIfInvalid(campaign);

  const fingerprint = fingerprintCampaign(campaign);
  if (!campaign.state.approved || campaign.state.approvedFingerprint !== fingerprint) {
    throw new Error("Approve the current campaign before scheduling it.");
  }
  if (campaign.state.paused) {
    throw new Error(`Resume the campaign before scheduling it: ${campaign.state.pauseReason}`);
  }

  const report = await buildPreflightReport({ slug, count });
  throwIfPreflightFailed(report);

  const job = await scheduleCampaign({
    campaign: slug,
    count,
    at,
    over: stringFlag(flags, "over"),
    every: stringFlag(flags, "every"),
    dryRun: booleanFlag(flags, "dryRun"),
  });

  console.log(`Scheduled job ${job.id}.`);
  console.log(`Campaign: ${job.campaign}`);
  console.log(`Run at: ${new Date(job.runAt).toString()}`);
  console.log(`Count: ${job.count}`);
  console.log(job.every ? `Every: ${job.every}` : `Over: ${job.over}`);
  console.log(`Dry run: ${job.dryRun ? "yes" : "no"}`);
}

async function commandSchedulePlan(flags: Record<string, string | boolean>) {
  const slug = requireString(flags, "campaign");
  const count = intFlag(flags, "count");
  const startDate = requireString(flags, "startDate");

  if (!count) {
    throw new Error("Missing --count.");
  }

  const campaign = await loadCampaign(slug);
  throwIfInvalid(campaign);

  const fingerprint = fingerprintCampaign(campaign);
  if (!campaign.state.approved || campaign.state.approvedFingerprint !== fingerprint) {
    throw new Error("Approve the current campaign before scheduling it.");
  }
  if (campaign.state.paused) {
    throw new Error(`Resume the campaign before scheduling it: ${campaign.state.pauseReason}`);
  }

  const options = buildPreflightSchedule(flags, slug, count, startDate);
  const report = await buildPreflightReport({
    slug,
    count,
    schedule: options,
  });
  throwIfPreflightFailed(report);

  if (booleanFlag(flags, "preview")) {
    console.log(`Plan seed: ${options.seed}`);
    printPlannedSends(report.planned);
    console.log("Preview only. No scheduled jobs were created.");
    return;
  }

  const result = await scheduleCampaignPlan({
    campaign: slug,
    count,
    startDate,
    minBatch: options.minBatch,
    maxBatch: options.maxBatch,
    minGap: options.minGap,
    maxGap: options.maxGap,
    windowStart: options.windowStart,
    windowEnd: options.windowEnd,
    dryRun: booleanFlag(flags, "dryRun"),
    skipWeekends: options.skipWeekends,
    seed: options.seed,
  });

  console.log(`Plan seed: ${options.seed}`);
  printPlannedSends(result.planned);
  console.log(`Scheduled ${result.jobs.length} one-email jobs.`);
  console.log(`Dry run: ${booleanFlag(flags, "dryRun") ? "yes" : "no"}`);
}

async function commandScheduleTest(flags: Record<string, string | boolean>) {
  const slug = requireString(flags, "campaign");
  const at = requireString(flags, "at");
  const gmail = readGmailEnv();
  const to = stringFlag(flags, "to") || gmail.testEmail;

  if (!to) {
    throw new Error("Missing --to and TEST_EMAIL is not set.");
  }
  ensureAllowedGmailAddress(to, "--to");

  const campaign = await loadCampaign(slug);
  throwIfInvalid(campaign);

  const rows = parseRowsSelection(flags);
  for (const rowNumber of rows) {
    selectRow(campaign, rowNumber);
  }

  const startAt = parseScheduleAt(at);
  const gapMs = parseDuration(stringFlag(flags, "every") || "1m");
  const jobs = [];

  for (let index = 0; index < rows.length; index += 1) {
    jobs.push(
      await scheduleCampaignTest({
        campaign: slug,
        row: rows[index],
        to,
        at: new Date(startAt.getTime() + index * gapMs).toISOString(),
      }),
    );
  }

  console.log(`Scheduled ${jobs.length} practice test job(s).`);
  for (const job of jobs) {
    console.log(
      `${job.id} | row ${job.row} | to ${job.to} | at ${new Date(job.runAt).toString()}`,
    );
  }
}

async function commandScheduleList() {
  const jobs = await listScheduledJobs();

  if (jobs.length === 0) {
    console.log("No scheduled jobs.");
    return;
  }

  for (const job of jobs) {
    console.log(
      [
        job.id,
        job.status,
        job.kind ?? "send",
        job.campaign,
        `at ${new Date(job.runAt).toString()}`,
        (job.kind ?? "send") === "test" ? `row ${job.row}` : `count ${job.count}`,
        job.to ? `to ${job.to}` : null,
        job.every ? `every ${job.every}` : `over ${job.over}`,
        job.dryRun ? "dry-run" : "live",
        job.daemonPid ? `pid ${job.daemonPid}` : null,
        job.error ? `error: ${job.error}` : null,
      ]
        .filter(Boolean)
        .join(" | "),
    );
  }
}

async function commandScheduleCancel(flags: Record<string, string | boolean>) {
  const id = requireString(flags, "id");
  const job = await cancelScheduledJob(id);
  console.log(`Cancelled scheduled job ${job.id}.`);
}

async function commandScheduleRunDue() {
  const results = await runDueScheduledJobs();

  if (results.length === 0) {
    console.log("No due scheduled jobs.");
    return;
  }

  for (const result of results) {
    if (result.status === "started") {
      console.log(`Started ${result.id} for ${result.campaign} with PID ${result.pid}.`);
    } else if (result.status === "completed") {
      console.log(`Completed ${result.id} for ${result.campaign}.`);
    } else {
      console.log(`Failed ${result.id} for ${result.campaign}: ${result.error}`);
      process.exitCode = 1;
    }
  }
}

function throwIfInvalid(campaign: Awaited<ReturnType<typeof loadCampaign>>) {
  const issues = validateCampaign(campaign);

  if (issues.length > 0) {
    throw new Error(`Campaign is not valid:\n${issues.map((issue) => `- ${issue}`).join("\n")}`);
  }
}

function ensureAllowedGmailAddress(email: string, flagName: string) {
  if (email.trim().toLowerCase() !== ALLOWED_GMAIL_USER) {
    throw new Error(`Refusing ${flagName} ${email}. Only ${ALLOWED_GMAIL_USER} is allowed.`);
  }
}

function parseRowsSelection(flags: Record<string, string | boolean>) {
  const rowsFlag = stringFlag(flags, "rows");
  const rowFlag = intFlag(flags, "row");
  const countFlag = intFlag(flags, "count");

  if (rowsFlag) {
    const rows = rowsFlag
      .split(",")
      .flatMap((part) => {
        const trimmed = part.trim();
        const range = /^(\d+)-(\d+)$/.exec(trimmed);
        if (range) {
          const start = Number(range[1]);
          const end = Number(range[2]);
          if (end < start) {
            throw new Error(`Invalid --rows range: ${trimmed}`);
          }
          return Array.from({ length: end - start + 1 }, (_, index) => start + index);
        }

        const row = Number(trimmed);
        if (!Number.isInteger(row) || row <= 0) {
          throw new Error(`Invalid --rows value: ${trimmed}`);
        }
        return [row];
      });

    return [...new Set(rows)];
  }

  if (rowFlag) {
    return [rowFlag];
  }

  if (countFlag) {
    return Array.from({ length: countFlag }, (_, index) => index + 1);
  }

  throw new Error("Pass --row <n>, --rows 1-10, or --count <n>.");
}

function buildPreflightSchedule(
  flags: Record<string, string | boolean>,
  slug: string,
  count: number,
  startDate: string,
): PreflightScheduleOptions {
  const schedule = {
    startDate,
    minBatch: intFlag(flags, "minBatch") ?? 10,
    maxBatch: intFlag(flags, "maxBatch") ?? 15,
    minGap: stringFlag(flags, "minGap") || "7m",
    maxGap: stringFlag(flags, "maxGap") || "12m",
    windowStart: stringFlag(flags, "windowStart") || "08:00",
    windowEnd: stringFlag(flags, "windowEnd") || "17:00",
    skipWeekends: !booleanFlag(flags, "includeWeekends"),
    seed: "",
  };

  schedule.seed = stringFlag(flags, "seed") || [
    slug,
    count,
    startDate,
    schedule.minBatch,
    schedule.maxBatch,
    schedule.minGap,
    schedule.maxGap,
    schedule.windowStart,
    schedule.windowEnd,
    schedule.skipWeekends ? "weekdays" : "all-days",
  ].join("|");

  return schedule;
}

function throwIfPreflightFailed(report: PreflightReport) {
  if (report.ok) {
    return;
  }

  throw new Error(
    [
      "Preflight failed. Nothing was scheduled or sent.",
      ...report.issues.map((issue) => `- ${issue}`),
      ...report.globalConflicts.map(
        (conflict) =>
          `- Row ${conflict.rowNumber} ${conflict.email} was already sent in ${conflict.campaign} at ${conflict.sentAt}`,
      ),
    ].join("\n"),
  );
}

function printPreflightReport(report: PreflightReport) {
  console.log(`Preflight: ${report.ok ? "PASS" : "STOP"}`);
  console.log(`Campaign: ${report.campaign.config.name} (${report.campaign.slug})`);
  console.log(`Recipients: ${report.recipients}`);
  console.log(`Selected: ${report.selectedRows.length}`);
  console.log(`Pending: ${report.pending}`);
  console.log(`Sent in campaign: ${report.sent}`);
  console.log(`Failed/skipped in campaign: ${report.failed}`);
  console.log(`Invalid rows: ${report.invalid}`);
  console.log(`Global sent ledger: ${report.globalSent}`);
  console.log(`Global sent in last 24h: ${report.globalSentLast24Hours}`);

  if (report.planned.length > 0) {
    const first = report.planned[0];
    const last = report.planned[report.planned.length - 1];
    console.log(`Schedule: ${report.planned.length} sends in ${report.batchSizes.length} batch(es)`);
    console.log(`Batch sizes: ${report.batchSizes.join(", ")}`);
    console.log(`First send: ${first.runAt.toString()}`);
    console.log(`Last send: ${last.runAt.toString()}`);
  }

  if (report.issues.length > 0) {
    console.log("");
    console.log("Issues:");
    for (const issue of report.issues) {
      console.log(`- ${issue}`);
    }
  }

  if (report.globalConflicts.length > 0) {
    console.log("");
    console.log("Global duplicate conflicts:");
    for (const conflict of report.globalConflicts.slice(0, 20)) {
      console.log(
        `- Row ${conflict.rowNumber}: ${conflict.email} already sent in ${conflict.campaign} at ${conflict.sentAt}`,
      );
    }
    if (report.globalConflicts.length > 20) {
      console.log(`- ${report.globalConflicts.length - 20} more`);
    }
  }

  if (report.warnings.length > 0) {
    console.log("");
    console.log("Warnings:");
    for (const warning of report.warnings) {
      console.log(`- ${warning}`);
    }
  }

  if (report.previews.length > 0) {
    console.log("");
    console.log("First selected recipients:");
    for (const preview of report.previews.slice(0, 20)) {
      console.log(
        `- Row ${preview.rowNumber}: ${preview.email} | ${preview.personalName} | ${preview.subject}`,
      );
    }
    if (report.previews.length > 20) {
      console.log(`- ${report.previews.length - 20} more selected recipient(s) hidden`);
    }
  }
}

function printHelp() {
  console.log(`Relay campaign commands:
  new --name "Campaign Name"
  validate --campaign <slug>
  preview --campaign <slug> --row 1
  test --campaign <slug> --row 1 --to you@gmail.com
  approve --campaign <slug>
  preflight --campaign <slug> --count 50 [--start-date 2026-05-19]
  send --campaign <slug> --count 100 --over 60m [--daemon] [--dry-run]
  send --campaign <slug> --count 100 --every 2m --daemon
  schedule --campaign <slug> --count 100 --every 2m --at "2026-05-19 13:20"
  schedule-plan --campaign <slug> --count 50 --start-date 2026-05-19 [--preview]
  schedule-test --campaign <slug> --rows 1-10 --to aarohkandy@gmail.com --at "2026-05-19 09:00" [--every 1m]
  schedule-list
  schedule-cancel --id <job-id>
  schedule-run-due
  status --campaign <slug>
  pause --campaign <slug> [--reason "..."]
  resume --campaign <slug>`);
}

function printPlannedSends(planned: Array<{ batchNumber: number; sendNumber: number; runAt: Date }>) {
  let currentBatch = 0;

  for (const send of planned) {
    if (send.batchNumber !== currentBatch) {
      currentBatch = send.batchNumber;
      console.log(`Batch ${currentBatch}:`);
    }

    console.log(
      `  ${send.sendNumber}. ${send.runAt.toLocaleString()} (${send.runAt.toISOString()})`,
    );
  }
}
