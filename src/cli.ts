#!/usr/bin/env node

import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { booleanFlag, intFlag, parseArgs, requireString, stringFlag } from "./args.js";
import { ALLOWED_GMAIL_USER, loadEnvFiles, readGmailEnv } from "./env.js";
import { createGmailMailer, verifyGmailSmtp } from "./mailer.js";
import {
  DEFAULT_FAST_SHEET_CAMPAIGN,
  buildCloudQueue,
  buildFastSheetPlan,
  buildFastSheetReviewPacket,
  buildFastSheetScheduleCsv,
  buildSingleDayPlan,
  countMissingDraftsForRows,
  fastSheetReviewPath,
  fastSheetSchedulePath,
  parseCloudSheetQueueCsv,
  type FastSheetPlanResult,
  writeCloudQueue,
} from "./cloud-queue.js";
import { createCampaignDrafts, deleteCampaignDrafts } from "./drafter.js";
import { campaignPaths } from "./paths.js";
import { schoolDomain } from "./recipient-order.js";
import { buildSmartSendingPlan, createSeededRandom } from "./sending-plan.js";
import {
  cancelPendingScheduledJobsForCampaign,
  cancelScheduledJob,
  getSchedulerHealth,
  listScheduledJobs,
  runDueScheduledJobs,
  scheduleCampaign,
  scheduleCampaignAtTimes,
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
  appendSent,
  createCampaign,
  loadCampaign,
  readDrafts,
  readFailed,
  readGlobalSent,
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
    case "smtp-check":
      return commandSmtpCheck();
    case "approve":
      return commandApprove(flags);
    case "preflight":
      return commandPreflight(flags);
    case "send":
      return commandSend(flags);
    case "draft":
      return commandDraft(flags);
    case "draft-delete":
      return commandDraftDelete(flags);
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
    case "schedule-smart-plan":
      return commandScheduleSmartPlan(flags);
    case "schedule-test":
      return commandScheduleTest(flags);
    case "sheet-fast-plan":
      return commandSheetFastPlan(flags);
    case "local-fast-plan":
      return commandLocalFastPlan(flags);
    case "sheet-plan":
      return commandCloudPlan(flags, "sheet");
    case "cloud-plan":
      return commandCloudPlan(flags, "cloud");
    case "sheet-import-sent":
      return commandSheetImportSent(flags);
    case "schedule-list":
      return commandScheduleList();
    case "schedule-health":
      return commandScheduleHealth();
    case "schedule-cancel":
      return commandScheduleCancel(flags);
    case "schedule-cancel-campaign":
      return commandScheduleCancelCampaign(flags);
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
  // A test only invalidates an existing approval when the campaign content has
  // actually changed since it was approved. Re-testing unchanged, already-approved
  // content (e.g. an autonomous scheduled practice test) must not un-approve an
  // actively-sending campaign.
  const keepApproval =
    campaign.state.approved && campaign.state.approvedFingerprint === fingerprint;
  const state = {
    ...campaign.state,
    approved: keepApproval,
    approvedAt: keepApproval ? campaign.state.approvedAt : null,
    approvedFingerprint: keepApproval ? campaign.state.approvedFingerprint : null,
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

async function commandSmtpCheck() {
  await requireSmtpReady();
  console.log("SMTP preflight passed.");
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
  const row = intFlag(flags, "row");
  const count = intFlag(flags, "count") ?? (row ? 1 : null);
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
      row,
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
  const [sent, failed, drafted] = await Promise.all([
    readSent(slug),
    readFailed(slug),
    readDrafts(slug),
  ]);
  const currentFingerprint = fingerprintCampaign(campaign);
  const approvedCurrent =
    campaign.state.approved && campaign.state.approvedFingerprint === currentFingerprint;
  const sentIds = new Set(sent.map((record) => record.rowId));
  const failedIds = new Set(failed.map((record) => record.rowId));
  const draftedIds = new Set(drafted.map((record) => record.rowId));
  const pending = campaign.recipients.rows.filter(
    (row) => !sentIds.has(row.rowId) && !failedIds.has(row.rowId),
  ).length;
  const notSentOrDrafted = campaign.recipients.rows.filter(
    (row) =>
      !sentIds.has(row.rowId) && !failedIds.has(row.rowId) && !draftedIds.has(row.rowId),
  ).length;

  console.log(`Campaign: ${campaign.config.name} (${slug})`);
  console.log(
    `Approved: ${
      approvedCurrent ? "yes" : campaign.state.approved ? "stale (files changed since approval)" : "no"
    }`,
  );
  console.log(`Paused: ${campaign.state.paused ? `yes (${campaign.state.pauseReason})` : "no"}`);
  console.log(`Recipients: ${campaign.recipients.rows.length}`);
  console.log(`Pending send: ${pending}`);
  console.log(`Drafted: ${drafted.length}`);
  console.log(`Not sent or drafted: ${notSentOrDrafted}`);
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
  refreshWindowsScheduledTasks();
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
    printPlannedSends(report.planned, options.pinRows ? report.selectedRows.map((row) => row.rowNumber) : undefined);
    printPinnedRowsSummary(report.selectedRows, options);
    console.log("Preview only. No scheduled jobs were created.");
    return;
  }

  await requireSmtpReady();

  const rows = options.pinRows ? report.selectedRows.map((row) => row.rowNumber) : undefined;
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
    skipUsHolidays: options.skipUsHolidays,
    spreadEvenly: options.spreadEvenly,
    rows,
    seed: options.seed,
  });

  console.log(`Plan seed: ${options.seed}`);
  printPlannedSends(result.planned, rows);
  printPinnedRowsSummary(report.selectedRows, options);
  console.log(`Scheduled ${result.jobs.length} one-email jobs.`);
  console.log(`Dry run: ${booleanFlag(flags, "dryRun") ? "yes" : "no"}`);
  refreshWindowsScheduledTasks({ perJob: false });
}

async function commandScheduleSmartPlan(flags: Record<string, string | boolean>) {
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

  const report = await buildPreflightReport({ slug, count });
  throwIfPreflightFailed(report);

  const seed = stringFlag(flags, "seed") || [
    slug,
    count,
    startDate,
    "smart-ramp-v1",
    booleanFlag(flags, "includeWeekends") ? "all-days" : "weekdays",
    booleanFlag(flags, "includeUsHolidays") ? "all-holidays" : "skip-us-holidays",
  ].join("|");
  const planned = buildSmartSendingPlan({
    totalCount: count,
    startDate,
    skipWeekends: !booleanFlag(flags, "includeWeekends"),
    skipUsHolidays: !booleanFlag(flags, "includeUsHolidays"),
    seed,
  });

  console.log(`Plan seed: ${seed}`);
  printPlannedSends(planned);
  printSmartPlanSummary(planned);

  if (booleanFlag(flags, "preview")) {
    console.log("Preview only. No scheduled jobs were created.");
    return;
  }

  const jobs = await scheduleCampaignAtTimes({
    campaign: slug,
    planned,
    dryRun: booleanFlag(flags, "dryRun"),
  });
  console.log(`Scheduled ${jobs.length} one-email jobs.`);
  console.log(`Dry run: ${booleanFlag(flags, "dryRun") ? "yes" : "no"}`);
  refreshWindowsScheduledTasks();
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
  const jobs: Awaited<ReturnType<typeof scheduleCampaignTest>>[] = [];

  try {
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
  } finally {
    if (jobs.length > 0) {
      refreshWindowsScheduledTasks();
    }
  }

  console.log(`Scheduled ${jobs.length} practice test job(s).`);
  for (const job of jobs) {
    console.log(
      `${job.id} | row ${job.row} | to ${job.to} | at ${new Date(job.runAt).toString()}`,
    );
  }
}

async function commandDraft(flags: Record<string, string | boolean>) {
  const slug = requireString(flags, "campaign");
  const count = intFlag(flags, "count");
  const gmail = readGmailEnv();
  const result = await createCampaignDrafts({
    slug,
    count,
    gmail,
  });

  console.log(`Created ${result.drafted} Gmail draft(s).`);
  for (const row of result.rows) {
    console.log(`- Row ${row.rowNumber}: ${row.email}${row.draftId ? ` | draft ${row.draftId}` : ""}`);
  }
  console.log("Nothing was sent.");
}

async function commandDraftDelete(flags: Record<string, string | boolean>) {
  const slug = requireString(flags, "campaign");
  if (!booleanFlag(flags, "yes")) {
    throw new Error("Pass --yes to delete Gmail drafts listed in this campaign's out/drafts.csv.");
  }

  const gmail = readGmailEnv();
  const result = await deleteCampaignDrafts({
    slug,
    gmail,
  });

  console.log(`Deleted ${result.deleted} Gmail draft(s) from ${result.mailbox}.`);
  console.log(`Requested: ${result.requested}`);
  console.log(`Local draft ledger backup: ${result.backup}`);
  console.log("Nothing was sent.");
}

async function commandCloudPlan(
  flags: Record<string, string | boolean>,
  mode: "cloud" | "sheet" = "cloud",
) {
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
    throw new Error(`Approve the current campaign before exporting a ${mode} send queue.`);
  }
  if (campaign.state.paused) {
    throw new Error(`Resume the campaign before exporting a ${mode} send queue: ${campaign.state.pauseReason}`);
  }

  const at = stringFlag(flags, "at");
  const schedule = at ? undefined : buildPreflightSchedule(flags, slug, count, startDate);
  const report = await buildPreflightReport({
    slug,
    count,
    schedule,
  });
  throwIfPreflightFailed(report);

  const planned = at
    ? buildSingleDayPlan({
        count,
        startDate,
        at,
        every: stringFlag(flags, "every") || "10m",
      })
    : report.planned;
  const queue = buildCloudQueue({
    campaign,
    rows: report.selectedRows,
    planned,
    fingerprint,
    driveAttachmentIds: parseCommaList(stringFlag(flags, "driveAttachmentIds")),
  });
  const output = await writeCloudQueue({
    queue,
    output: stringFlag(flags, "output"),
  });

  printPlannedSends(planned);
  console.log(`${mode === "sheet" ? "Sheet" : "Cloud"} queue exported: ${output}`);
  console.log(`Messages: ${queue.messages.length}`);
  console.log("Nothing was sent or locally scheduled.");
  if (mode === "sheet") {
    console.log("Load this JSON into the Google Sheet Apps Script, then review, approve, and resume there.");
  }
}

async function commandSheetFastPlan(flags: Record<string, string | boolean>) {
  const slug = stringFlag(flags, "campaign") || DEFAULT_FAST_SHEET_CAMPAIGN;
  const count = intFlag(flags, "count") ?? undefined;
  const startDate = stringFlag(flags, "startDate") || undefined;
  const preview = booleanFlag(flags, "preview");
  const driveAttachmentIds = parseCommaList(stringFlag(flags, "driveAttachmentIds"));
  const campaign = await loadCampaign(slug);
  throwIfInvalid(campaign);

  const fingerprint = fingerprintCampaign(campaign);
  if (!campaign.state.approved || campaign.state.approvedFingerprint !== fingerprint) {
    throw new Error("Approve the current campaign before exporting a fast Sheet queue.");
  }
  if (campaign.state.paused) {
    throw new Error(`Resume the campaign before exporting a fast Sheet queue: ${campaign.state.pauseReason}`);
  }

  const [sent, failed, globalSent, drafted] = await Promise.all([
    readSent(slug),
    readFailed(slug),
    readGlobalSent(),
    readDrafts(slug),
  ]);
  const result = buildFastSheetPlan({
    campaign,
    sent,
    failed,
    globalSent,
    fingerprint,
    startDate,
    count,
    driveAttachmentIds,
    seed: stringFlag(flags, "seed") || undefined,
  });
  const missingDrafts = countMissingDraftsForRows(result.selectedRows, drafted);
  const requestedSendMode = stringFlag(flags, "sendMode");
  const canUseDrafts = missingDrafts.length === 0;
  const sendMode = requestedSendMode === "draft" ||
    (!requestedSendMode && campaign.config.attachments.length > 0 && driveAttachmentIds.length === 0 && canUseDrafts)
    ? "draft"
    : "new";

  if (requestedSendMode && requestedSendMode !== "draft" && requestedSendMode !== "new") {
    throw new Error("Use --send-mode draft or --send-mode new.");
  }
  if (sendMode === "draft" && missingDrafts.length > 0) {
    throw new Error(
      `Cannot use draft send mode; ${missingDrafts.length} selected row(s) do not have recorded Gmail drafts.`,
    );
  }
  if (!preview && sendMode === "new" && campaign.config.attachments.length > 0 && driveAttachmentIds.length === 0) {
    throw new Error(
      "This campaign has local attachments. Upload them to Google Drive and pass --drive-attachment-ids, or use complete Gmail drafts with --send-mode draft.",
    );
  }
  if (sendMode === "draft") {
    if (result.queue.metadata) {
      result.queue.metadata.sendMode = "draft";
    }
    result.queue.messages = result.queue.messages.map((message) => ({
      ...message,
      sendMode: "draft",
      driveAttachmentIds: [],
    }));
  }

  printFastSheetPlanSummary(result);
  console.log(`Recorded drafts: ${drafted.length}`);
  console.log(`Selected rows missing drafts: ${missingDrafts.length}`);

  if (preview) {
    console.log("Preview only. No queue files were written.");
    return;
  }

  const output = await writeCloudQueue({
    queue: result.queue,
    output: stringFlag(flags, "output"),
  });
  const reviewOutput = fastSheetReviewPath(output);
  const scheduleOutput = fastSheetSchedulePath(output);
  await writeFile(reviewOutput, buildFastSheetReviewPacket(result), "utf8");
  await writeFile(scheduleOutput, buildFastSheetScheduleCsv(result), "utf8");

  console.log(`Sheet fast queue exported: ${output}`);
  console.log(`Claude review packet: ${reviewOutput}`);
  console.log(`Exact schedule CSV: ${scheduleOutput}`);
  console.log("Nothing was sent or locally scheduled.");
  console.log("Cancel old Windows jobs, load this JSON into the Sheet, review, approve, install trigger, then resumeRelay().");
}

async function commandLocalFastPlan(flags: Record<string, string | boolean>) {
  const slug = stringFlag(flags, "campaign") || DEFAULT_FAST_SHEET_CAMPAIGN;
  const count = intFlag(flags, "count") ?? undefined;
  const now = new Date();
  const startDate = stringFlag(flags, "startDate") || formatLocalDate(now);
  const seed = stringFlag(flags, "seed") || undefined;
  const campaign = await loadCampaign(slug);
  throwIfInvalid(campaign);

  const fingerprint = fingerprintCampaign(campaign);
  if (!campaign.state.approved || campaign.state.approvedFingerprint !== fingerprint) {
    throw new Error("Approve the current campaign before scheduling a local fast plan.");
  }
  if (campaign.state.paused) {
    throw new Error(`Resume the campaign before scheduling a local fast plan: ${campaign.state.pauseReason}`);
  }

  const [sent, failed, globalSent] = await Promise.all([
    readSent(slug),
    readFailed(slug),
    readGlobalSent(),
  ]);
  const result = buildFastSheetPlan({
    campaign,
    sent,
    failed,
    globalSent,
    fingerprint,
    startDate,
    count,
    seed,
  });
  const planned = adjustLocalFastPlanStart({
    planned: result.planned,
    now,
    seed: seed || `${slug}|${result.selectedCount}|${startDate}|local-fast-start`,
  });
  result.planned = planned;
  result.queue.messages = result.queue.messages.map((message, index) => ({
    ...message,
    dueAt: planned[index].runAt.toISOString(),
    sendMode: "new",
  }));
  if (result.queue.metadata) {
    result.queue.metadata.sendMode = "new";
  }

  const report = await buildPreflightReport({ slug, count: result.selectedCount });
  throwIfPreflightFailed(report);
  printFastSheetPlanSummary(result);

  const scheduleOutput = await writeLocalScheduleCsv(result);
  console.log(`Exact local schedule CSV: ${scheduleOutput}`);

  if (booleanFlag(flags, "preview")) {
    printLocalSchedulePreview(planned);
    console.log("Preview only. No local jobs were created.");
    return;
  }

  const cancelResult = await cancelPendingScheduledJobsForCampaign({ campaign: slug });
  const jobs = await scheduleCampaignAtTimes({
    campaign: slug,
    planned,
    rows: result.selectedRows.map((row) => row.rowNumber),
    dryRun: booleanFlag(flags, "dryRun"),
  });

  console.log(`Cancelled ${cancelResult.cancelledCount} old pending local job(s).`);
  console.log(`Scheduled ${jobs.length} local one-email job(s).`);
  console.log(`First local send: ${planned[0]?.runAt.toLocaleString() ?? "none"}`);
  console.log(`Last local send: ${planned[planned.length - 1]?.runAt.toLocaleString() ?? "none"}`);
  console.log(`Dry run: ${booleanFlag(flags, "dryRun") ? "yes" : "no"}`);
  refreshWindowsScheduledTasks();
}

async function commandSheetImportSent(flags: Record<string, string | boolean>) {
  const input = requireString(flags, "input");
  const campaignFilter = stringFlag(flags, "campaign");
  const rows = parseCloudSheetQueueCsv(await readFile(input, "utf8"))
    .filter((row) => row.status === "sent")
    .filter((row) => !campaignFilter || row.campaign === campaignFilter);

  if (rows.length === 0) {
    console.log("No sent rows found in the Sheet export.");
    return;
  }

  const campaignSentCache = new Map<string, Set<string>>();
  const globalSent = await readGlobalSent();
  const globalSentEmails = new Set(globalSent.map((record) => record.email.trim().toLowerCase()));
  let imported = 0;
  let skipped = 0;

  for (const row of rows) {
    if (!row.campaign) {
      skipped += 1;
      continue;
    }

    if (!campaignSentCache.has(row.campaign)) {
      const sent = await readSent(row.campaign);
      campaignSentCache.set(row.campaign, new Set(sent.map((record) => record.rowId)));
    }

    const sentIds = campaignSentCache.get(row.campaign);
    if (!sentIds || sentIds.has(row.rowId) || globalSentEmails.has(row.email.trim().toLowerCase())) {
      skipped += 1;
      continue;
    }

    await appendSent(row.campaign, {
      rowId: row.rowId,
      rowNumber: row.rowNumber,
      email: row.email,
      at: row.sentAt,
      messageId: `apps-script:${row.id}`,
      subject: row.subject,
    });
    await appendEvent(row.campaign, {
      type: "cloud_sheet_sent_imported",
      row: row.rowNumber,
      email: row.email,
      sheetId: row.id,
    });

    sentIds.add(row.rowId);
    globalSentEmails.add(row.email.trim().toLowerCase());
    imported += 1;
  }

  console.log(`Imported ${imported} Sheet sent row(s).`);
  console.log(`Skipped ${skipped} row(s).`);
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
        job.row ? `row ${job.row}` : `count ${job.count}`,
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

async function commandScheduleHealth() {
  const health = await getSchedulerHealth();
  const nextPending = health.nextPending;
  const firstOverdue = health.firstOverdue;

  console.log(`Scheduler health at ${new Date(health.now).toString()}`);
  console.log(`Jobs: ${health.total}`);
  console.log(
    `Pending: ${health.pending} | Due now: ${health.due} | Overdue: ${health.overdue}`,
  );
  console.log(
    `Started: ${health.counts.started} | Completed: ${health.counts.completed} | Failed: ${health.counts.failed} | Cancelled: ${health.counts.cancelled}`,
  );
  console.log(`Auto repair needed: ${health.autoRepairNeeded ? "yes" : "no"}`);
  console.log(`Next safe send window: ${new Date(health.nextSafeSendWindow).toString()}`);

  if (nextPending) {
    console.log(
      `Next pending: ${nextPending.id} | ${nextPending.campaign} | ${new Date(nextPending.runAt).toString()}`,
    );
  } else {
    console.log("Next pending: none");
  }

  if (firstOverdue) {
    console.log(
      `First overdue: ${firstOverdue.id} | ${firstOverdue.campaign} | ${new Date(firstOverdue.runAt).toString()}`,
    );
  }
}

async function commandScheduleCancel(flags: Record<string, string | boolean>) {
  const id = requireString(flags, "id");
  const job = await cancelScheduledJob(id);
  console.log(`Cancelled scheduled job ${job.id}.`);
  refreshWindowsScheduledTasks();
}

async function commandScheduleCancelCampaign(flags: Record<string, string | boolean>) {
  const campaign = requireString(flags, "campaign");
  if (!booleanFlag(flags, "yes")) {
    throw new Error("Pass --yes to cancel all pending scheduled jobs for this campaign.");
  }

  const result = await cancelPendingScheduledJobsForCampaign({ campaign });
  console.log(`Cancelled ${result.cancelledCount} pending scheduled job(s) for ${campaign}.`);
  refreshWindowsScheduledTasks();
}

async function commandScheduleRunDue() {
  let results: Awaited<ReturnType<typeof runDueScheduledJobs>> = [];

  try {
    results = await runDueScheduledJobs();
  } finally {
    refreshWindowsScheduledTasks({ perJob: false });
  }

  if (results.length === 0) {
    console.log("No due scheduled jobs.");
    return;
  }

  for (const result of results) {
    if (result.status === "rescheduled") {
      console.log(
        `Rescheduled ${result.count} pending job(s) for ${result.campaign}. First: ${new Date(result.firstRunAt ?? "").toString()}. Last: ${new Date(result.lastRunAt ?? "").toString()}.`,
      );
    } else if (result.status === "started") {
      console.log(`Started ${result.id} for ${result.campaign} with PID ${result.pid}.`);
    } else if (result.status === "completed") {
      console.log(`Completed ${result.id} for ${result.campaign}.`);
    } else {
      console.log(`Failed ${result.id} for ${result.campaign}: ${result.error}`);
      process.exitCode = 1;
    }
  }
}

function refreshWindowsScheduledTasks(options: { perJob?: boolean } = { perJob: false }) {
  if (process.platform !== "win32") {
    return;
  }

  refreshWindowsSchedulerScript("update-next-windows-scheduler.ps1", "exact next-run task");
  if (options.perJob === true) {
    refreshWindowsSchedulerScript("update-job-windows-schedulers.ps1", "per-job Windows tasks");
  }
}

function refreshWindowsSchedulerScript(scriptName: string, label: string) {
  const script = join(process.cwd(), "scripts", scriptName);
  if (!existsSync(script)) {
    return;
  }

  const result = spawnSync(
    "powershell.exe",
    [
      "-NoLogo",
      "-NoProfile",
      "-NonInteractive",
      "-ExecutionPolicy",
      "Bypass",
      "-File",
      script,
      "-Quiet",
    ],
    {
      cwd: process.cwd(),
      encoding: "utf8",
    },
  );

  if (result.error) {
    console.warn(`Warning: could not refresh ${label}: ${result.error.message}`);
    return;
  }

  if (result.status !== 0) {
    const message = (result.stderr || result.stdout || "unknown error").trim();
    console.warn(`Warning: could not refresh ${label}: ${message}`);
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

async function requireSmtpReady() {
  try {
    await verifyGmailSmtp(readGmailEnv());
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(
      [
        "SMTP preflight failed. No scheduled jobs were created.",
        "Fix GMAIL_APP_PASSWORD in .env.local, then run the practice test before scheduling.",
        message,
      ].join("\n"),
    );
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

function parseCommaList(value: string) {
  return value
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean);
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
    skipUsHolidays: booleanFlag(flags, "skipUsHolidays"),
    spreadEvenly: booleanFlag(flags, "spreadEvenly"),
    pinRows: booleanFlag(flags, "pinRows"),
    rotateSchools: booleanFlag(flags, "rotateSchools"),
    schoolCooldown: intFlag(flags, "schoolCooldown") ?? 5,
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
    schedule.skipUsHolidays ? "skip-us-holidays" : "include-us-holidays",
    schedule.spreadEvenly ? "spread-evenly" : "random-start-gaps",
    schedule.pinRows ? "pin-rows" : "floating-rows",
    schedule.rotateSchools ? `rotate-schools-${schedule.schoolCooldown}` : "csv-order",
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
  smtp-check
  approve --campaign <slug>
  preflight --campaign <slug> --count 50 [--start-date 2026-05-19]
  send --campaign <slug> --count 100 --over 60m [--daemon] [--dry-run]
  send --campaign <slug> --count 100 --every 2m --daemon
  draft --campaign <slug> [--count 12]
  draft-delete --campaign <slug> --yes
  sheet-fast-plan [--campaign <slug>] [--count 1113] [--start-date 2026-05-31] [--preview]
  local-fast-plan [--campaign <slug>] [--count 1113] [--start-date 2026-05-31] [--preview]
  schedule --campaign <slug> --count 100 --every 2m --at "2026-05-19 13:20"
  schedule-plan --campaign <slug> --count 50 --start-date 2026-05-19 [--spread-evenly] [--pin-rows] [--rotate-schools] [--skip-us-holidays] [--preview]
  schedule-smart-plan --campaign <slug> --count 1220 --start-date 2026-05-26 [--preview]
  sheet-plan --campaign <slug> --count 50 --start-date 2026-05-19 [--at 15:00 --every 10m]
  cloud-plan --campaign <slug> --count 50 --start-date 2026-05-19 [--at 15:00 --every 10m]
  sheet-import-sent --input relay-queue.csv [--campaign <slug>]
  schedule-test --campaign <slug> --rows 1-10 --to aarohkandy@gmail.com --at "2026-05-19 09:00" [--every 1m]
  schedule-list
  schedule-health
  schedule-cancel --id <job-id>
  schedule-cancel-campaign --campaign <slug> --yes
  schedule-run-due
  status --campaign <slug>
  pause --campaign <slug> [--reason "..."]
  resume --campaign <slug>`);
}

function printFastSheetPlanSummary(result: FastSheetPlanResult) {
  console.log(`Fast Sheet plan for ${result.queue.campaign}`);
  console.log(`Selected: ${result.selectedCount}`);
  console.log(`Eligible non-Stanford: ${result.eligibleCount}`);
  console.log(`Excluded Stanford/domain rows: ${result.excludedCounts.excluded_domain ?? 0}`);
  console.log(`First send date: ${result.startDate}`);
  console.log(`Last send date: ${result.lastDate}`);
  console.log(`Daily cap: ${result.queue.metadata?.dailyCap ?? "unknown"}`);
  console.log(`Send mode: ${result.queue.metadata?.sendMode ?? "new"}`);
  console.log("");
  console.log("Daily counts:");
  for (const day of result.expectedDailyCounts) {
    console.log(`- ${day.date}: ${day.count}`);
  }
  console.log("");
  console.log("Exclusions:");
  for (const [reason, count] of Object.entries(result.excludedCounts)) {
    console.log(`- ${reason}: ${count}`);
  }
}

function printPlannedSends(
  planned: Array<{ batchNumber: number; sendNumber: number; runAt: Date }>,
  rows?: number[],
) {
  let currentBatch = 0;

  for (let index = 0; index < planned.length; index += 1) {
    const send = planned[index];
    if (send.batchNumber !== currentBatch) {
      currentBatch = send.batchNumber;
      console.log(`Batch ${currentBatch}:`);
    }

    const rowSuffix = rows ? ` | row ${rows[index]}` : "";
    console.log(
      `  ${send.sendNumber}. ${send.runAt.toLocaleString()} (${send.runAt.toISOString()})${rowSuffix}`,
    );
  }
}

function printPinnedRowsSummary(
  rows: Array<{ email: string; rowNumber: number }>,
  options: Pick<PreflightScheduleOptions, "pinRows" | "rotateSchools" | "schoolCooldown">,
) {
  if (!options.pinRows) {
    return;
  }

  const domains = rows.map((row) => schoolDomain(row.email));
  let adjacentSameSchool = 0;
  let cooldownBreaches = 0;

  for (let index = 0; index < domains.length; index += 1) {
    if (index > 0 && domains[index] === domains[index - 1]) {
      adjacentSameSchool += 1;
    }

    const recentStart = Math.max(0, index - options.schoolCooldown);
    for (let recentIndex = recentStart; recentIndex < index; recentIndex += 1) {
      if (domains[recentIndex] === domains[index]) {
        cooldownBreaches += 1;
        break;
      }
    }
  }

  console.log("");
  console.log(`Pinned rows: ${rows.length}`);
  console.log(`School rotation: ${options.rotateSchools ? `yes (cooldown ${options.schoolCooldown})` : "no"}`);
  console.log(`Unique schools: ${new Set(domains).size}`);
  console.log(`Adjacent same-school sends: ${adjacentSameSchool}`);
  console.log(`Cooldown repeat breaches: ${cooldownBreaches}`);
}

function printSmartPlanSummary(planned: Array<{ runAt: Date }>) {
  const byDay = new Map<string, Date[]>();

  for (const send of planned) {
    const key = send.runAt.toDateString();
    byDay.set(key, [...(byDay.get(key) ?? []), send.runAt]);
  }

  console.log("");
  console.log(`Plan days: ${byDay.size}`);
  for (const [day, sends] of byDay) {
    const sorted = [...sends].sort((left, right) => left.getTime() - right.getTime());
    console.log(
      `${day}: ${sorted.length} send(s), ${sorted[0].toLocaleTimeString()} to ${
        sorted[sorted.length - 1].toLocaleTimeString()
      }`,
    );
  }
}

function adjustLocalFastPlanStart(input: {
  planned: Array<{ batchNumber: number; sendNumber: number; runAt: Date }>;
  now: Date;
  seed: string;
}) {
  const planned = input.planned.map((send) => ({ ...send, runAt: new Date(send.runAt) }));
  const today = formatLocalDate(input.now);
  const firstToday = planned.findIndex((send) => formatLocalDate(send.runAt) === today);
  if (firstToday === -1) {
    return planned;
  }

  const todayIndexes = planned
    .map((send, index) => ({ send, index }))
    .filter((entry) => formatLocalDate(entry.send.runAt) === today)
    .map((entry) => entry.index);
  const earliestAllowed = new Date(input.now.getTime() + 8 * 60 * 1000);
  earliestAllowed.setMilliseconds(0);

  if (todayIndexes.every((index) => planned[index].runAt.getTime() > earliestAllowed.getTime())) {
    return planned;
  }

  const random = createSeededRandom(input.seed);
  const start = unniceLocalTime(earliestAllowed, random);
  const end = new Date(
    input.now.getFullYear(),
    input.now.getMonth(),
    input.now.getDate(),
    16,
    30,
    randomHumanSecond(random),
    0,
  );
  if (start.getTime() >= end.getTime()) {
    throw new Error("It is too late in today's local send window to start the fast local plan.");
  }

  const count = todayIndexes.length;
  for (let offset = 0; offset < count; offset += 1) {
    const index = todayIndexes[offset];
    planned[index].runAt = unniceLocalTime(
      jitteredLocalSlotTime(start, end, offset, count, random),
      random,
    );
  }

  return planned;
}

async function writeLocalScheduleCsv(result: FastSheetPlanResult) {
  const outputDir = join(process.cwd(), "cloud-queues");
  await mkdir(outputDir, { recursive: true });
  const generatedAt = new Date().toISOString().replace(/[:.]/g, "-");
  const output = join(outputDir, `${result.queue.campaign}-local-${generatedAt}.schedule.csv`);
  await writeFile(output, buildFastSheetScheduleCsv(result), "utf8");
  return output;
}

function printLocalSchedulePreview(planned: Array<{ runAt: Date }>) {
  console.log("");
  console.log("First 20 local send times:");
  for (const send of planned.slice(0, 20)) {
    console.log(`- ${send.runAt.toLocaleString()} (${send.runAt.toISOString()})`);
  }
}

function jitteredLocalSlotTime(
  start: Date,
  end: Date,
  index: number,
  count: number,
  random: () => number,
) {
  if (count === 1) {
    return start;
  }
  const slotMs = (end.getTime() - start.getTime()) / (count - 1);
  const maxJitterMs = Math.min(75 * 1000, Math.floor(slotMs * 0.18));
  const jitterMs = index === 0 || index === count - 1
    ? 0
    : randomInt(-maxJitterMs, maxJitterMs, random);
  return new Date(start.getTime() + Math.round(index * slotMs + jitterMs));
}

function randomHumanSecond(random: () => number) {
  const seconds = [
    1, 2, 3, 4, 6, 7, 8, 9, 11, 12, 13, 14, 16, 17, 18, 19, 21, 22, 23, 24, 26,
    27, 29, 31, 32, 33, 34, 36, 37, 38, 39, 41, 42, 43, 44, 46, 47, 48, 49, 51,
    52, 53, 54, 56, 57, 58, 59,
  ];
  return seconds[randomInt(0, seconds.length - 1, random)];
}

function unniceLocalTime(date: Date, random: () => number) {
  const next = new Date(date);
  next.setMilliseconds(0);
  if (next.getMinutes() % 5 === 0) {
    next.setMinutes(next.getMinutes() + 1);
  }
  if (next.getSeconds() % 5 === 0 || next.getSeconds() === 28 || next.getSeconds() === 30) {
    next.setSeconds(randomHumanSecond(random));
  }
  return next;
}

function randomInt(min: number, max: number, random: () => number) {
  return Math.floor(random() * (max - min + 1)) + min;
}

function formatLocalDate(date: Date) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}
