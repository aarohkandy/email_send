import { closeSync, openSync } from "node:fs";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

import { invalidRowReasons } from "./csv.js";
import { classifyMailError } from "./mailer.js";
import { campaignPaths } from "./paths.js";
import { buildSchedulePlan } from "./schedule.js";
import {
  appendEvent,
  appendFailed,
  appendSent,
  loadCampaign,
  readFailed,
  readGlobalSent,
  readSent,
  saveState,
  writeWorkerPid,
} from "./store.js";
import { findGlobalSentConflicts, formatGlobalSentConflictError } from "./safety.js";
import { nowIso, parseDuration, sleep } from "./time.js";
import { fingerprintCampaign, renderRecipient, validateCampaign } from "./validate.js";
import type { Mailer, RecipientRow } from "./types.js";

export type SendOptions = {
  slug: string;
  count: number;
  over: string;
  daemon: boolean;
  daemonWorker: boolean;
  dryRun: boolean;
  row?: number | null;
  cwd?: string;
};

export async function runSend(options: SendOptions, mailer: Mailer) {
  const cwd = options.cwd ?? process.cwd();

  const campaign = await loadCampaign(options.slug, cwd);
  const issues = validateCampaign(campaign);
  if (issues.length > 0) {
    throw new Error(`Campaign is not valid:\n${issues.map((issue) => `- ${issue}`).join("\n")}`);
  }

  const fingerprint = fingerprintCampaign(campaign);
  if (!campaign.state.approved || campaign.state.approvedFingerprint !== fingerprint) {
    throw new Error("Campaign is not approved for the current template/CSV content.");
  }
  if (campaign.state.paused) {
    throw new Error(`Campaign is paused: ${campaign.state.pauseReason ?? "No reason recorded"}`);
  }

  if (options.daemon && !options.daemonWorker) {
    return startDaemon(options, cwd);
  }

  const sent = await readSent(options.slug, cwd);
  const failed = await readFailed(options.slug, cwd);
  const globalSent = await readGlobalSent(cwd);
  const sentIds = new Set(sent.map((record) => record.rowId));
  const failedIds = new Set(failed.map((record) => record.rowId));
  const invalidRows = campaign.recipients.rows.filter((row) => invalidRowReasons(row).length > 0);

  for (const row of invalidRows) {
    if (!failedIds.has(row.rowId) && !sentIds.has(row.rowId)) {
      const error = invalidRowReasons(row).join(", ");
      await appendFailed(options.slug, {
        rowId: row.rowId,
        rowNumber: row.rowNumber,
        email: row.email,
        at: nowIso(),
        error,
      }, cwd);
      await appendEvent(options.slug, { type: "row_invalid", row: row.rowNumber, error }, cwd);
      failedIds.add(row.rowId);
    }
  }

  const candidates = campaign.recipients.rows.filter(
    (row) => !sentIds.has(row.rowId) && !failedIds.has(row.rowId) && invalidRowReasons(row).length === 0,
  );
  const queue = options.row
    ? [selectPendingCandidate(candidates, options.row)]
    : candidates.slice(0, options.count);
  const requestedCount = queue.length;
  const globalConflicts = findGlobalSentConflicts(queue, globalSent);

  if (globalConflicts.length > 0) {
    throw new Error(formatGlobalSentConflictError(globalConflicts));
  }

  const sentLast24Hours = sent.filter(
    (record) => Date.now() - new Date(record.at).getTime() < 24 * 60 * 60 * 1000,
  ).length;
  const overMs = parseDuration(options.over);
  const schedule = buildSchedulePlan({
    requestedCount,
    actualCount: queue.length,
    overMs,
    sentLast24Hours,
    limits: campaign.config.schedule,
    campaignSlug: options.slug,
  });

  if (!schedule.ok) {
    throw new Error(
      [
        "Requested send plan is outside the configured safety limits.",
        ...schedule.issues.map((issue) => `- ${issue}`),
        schedule.safeCommand ? `Safer command: ${schedule.safeCommand}` : null,
      ]
        .filter(Boolean)
        .join("\n"),
    );
  }

  await appendEvent(options.slug, {
    type: options.dryRun ? "send_dry_run_started" : "send_started",
    count: schedule.plan.count,
    intervalMs: schedule.plan.intervalMs,
  }, cwd);

  const state = { ...campaign.state, lastRunAt: nowIso() };
  await saveState(options.slug, state, cwd);

  for (let index = 0; index < queue.length; index += 1) {
    const row = queue[index];
    const latest = await loadCampaign(options.slug, cwd);

    if (latest.state.paused) {
      await appendEvent(options.slug, { type: "send_stopped_paused", row: row.rowNumber }, cwd);
      break;
    }

    const rendered = renderRecipient(campaign, row);

    if (options.dryRun) {
      await appendEvent(options.slug, {
        type: "send_dry_run_row",
        row: row.rowNumber,
        email: row.email,
        subject: rendered.subject,
      }, cwd);
    } else {
      await sendOne({
        slug: options.slug,
        row,
        rendered,
        mailer,
        fromName: campaign.config.fromName,
        replyTo: campaign.config.replyTo,
        attachments: campaign.config.attachments,
        cwd,
      });
    }

    if (index < queue.length - 1) {
      await sleep(schedule.plan.intervalMs);
    }
  }

  await appendEvent(options.slug, {
    type: options.dryRun ? "send_dry_run_finished" : "send_finished",
  }, cwd);

  return {
    sent: options.dryRun ? 0 : queue.length,
    planned: queue.length,
    intervalMs: schedule.plan.intervalMs,
  };
}

async function sendOne(input: {
  slug: string;
  row: RecipientRow;
  rendered: { subject: string; body: string };
  mailer: Mailer;
  fromName: string;
  replyTo: string;
  attachments: string[];
  cwd: string;
}) {
  try {
    const result = await input.mailer.send({
      to: input.row.email,
      subject: input.rendered.subject,
      text: input.rendered.body,
      fromName: input.fromName,
      replyTo: input.replyTo,
      attachments: input.attachments,
    });

    await appendSent(input.slug, {
      rowId: input.row.rowId,
      rowNumber: input.row.rowNumber,
      email: input.row.email,
      at: nowIso(),
      messageId: result.messageId,
      subject: input.rendered.subject,
    }, input.cwd);
    await appendEvent(input.slug, {
      type: "row_sent",
      row: input.row.rowNumber,
      email: input.row.email,
      messageId: result.messageId,
    }, input.cwd);
  } catch (error) {
    const classified = classifyMailError(error);
    await appendFailed(input.slug, {
      rowId: input.row.rowId,
      rowNumber: input.row.rowNumber,
      email: input.row.email,
      at: nowIso(),
      error: classified.message,
    }, input.cwd);
    await appendEvent(input.slug, {
      type: "row_failed",
      row: input.row.rowNumber,
      email: input.row.email,
      fatal: classified.fatal,
      error: classified.message,
    }, input.cwd);

    if (classified.fatal) {
      const campaign = await loadCampaign(input.slug, input.cwd);
      await saveState(
        input.slug,
        {
          ...campaign.state,
          paused: true,
          pauseReason: classified.message,
        },
        input.cwd,
      );
      throw new Error(`Campaign paused after fatal Gmail error: ${classified.message}`);
    }
  }
}

async function startDaemon(options: SendOptions, cwd: string) {
  const paths = campaignPaths(options.slug, cwd);
  const cliPath = fileURLToPath(import.meta.url).replace(/sender\.js$/, "cli.js");
  const args = [
    cliPath,
    "send",
    "--campaign",
    options.slug,
    "--count",
    String(options.count),
    "--over",
    options.over,
    "--daemon-worker",
  ];

  if (options.dryRun) {
    args.push("--dry-run");
  }
  if (options.row) {
    args.push("--row", String(options.row));
  }

  const out = openSync(paths.workerOut, "a");
  const err = openSync(paths.workerErr, "a");
  const child = spawn(process.execPath, args, {
    cwd,
    detached: true,
    stdio: ["ignore", out, err],
    windowsHide: true,
  });
  closeSync(out);
  closeSync(err);

  child.unref();
  await writeWorkerPid(options.slug, child.pid ?? 0, cwd);
  await appendEvent(options.slug, { type: "daemon_started", pid: child.pid }, cwd);

  return { pid: child.pid ?? 0 };
}

function selectPendingCandidate(candidates: RecipientRow[], rowNumber: number) {
  const row = candidates.find((entry) => entry.rowNumber === rowNumber);
  if (!row) {
    throw new Error(`Row ${rowNumber} is not pending, valid, and unsent.`);
  }
  return row;
}
