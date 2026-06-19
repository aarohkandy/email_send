import { stat } from "node:fs/promises";
import { isAbsolute, resolve } from "node:path";

import { invalidRowReasons } from "./csv.js";
import { rotateRowsBySchool } from "./recipient-order.js";
import { findGlobalSentConflicts, normalizeEmail } from "./safety.js";
import { buildSendingPlan, type PlannedSend } from "./sending-plan.js";
import { loadCampaign, readFailed, readGlobalSent, readSent } from "./store.js";
import { renderRecipient, validateCampaign, fingerprintCampaign } from "./validate.js";
import type { GlobalSentConflict } from "./safety.js";
import type { Campaign, RecipientRow } from "./types.js";

export type PreflightScheduleOptions = {
  startDate: string;
  minBatch: number;
  maxBatch: number;
  minGap: string;
  maxGap: string;
  windowStart: string;
  windowEnd: string;
  skipWeekends: boolean;
  skipUsHolidays: boolean;
  spreadEvenly: boolean;
  pinRows: boolean;
  rotateSchools: boolean;
  schoolCooldown: number;
  seed: string;
};

export type PreflightRecipientPreview = {
  rowNumber: number;
  email: string;
  personalName: string;
  subject: string;
};

export type PreflightReport = {
  ok: boolean;
  campaign: Campaign;
  issues: string[];
  warnings: string[];
  recipients: number;
  sent: number;
  failed: number;
  invalid: number;
  pending: number;
  globalSent: number;
  globalSentLast24Hours: number;
  selectedRows: RecipientRow[];
  previews: PreflightRecipientPreview[];
  globalConflicts: GlobalSentConflict[];
  planned: PlannedSend[];
  batchSizes: number[];
};

export async function buildPreflightReport(input: {
  slug: string;
  count: number;
  schedule?: PreflightScheduleOptions;
  cwd?: string;
  now?: Date;
}): Promise<PreflightReport> {
  const cwd = input.cwd ?? process.cwd();
  const now = input.now ?? new Date();
  const campaign = await loadCampaign(input.slug, cwd);
  const issues = validateCampaign(campaign);
  const warnings: string[] = [];

  if (!campaign.state.approved || campaign.state.approvedFingerprint !== fingerprintCampaign(campaign)) {
    issues.push("Campaign is not approved for the current template/CSV content.");
  }
  if (campaign.state.paused) {
    issues.push(`Campaign is paused: ${campaign.state.pauseReason ?? "No reason recorded"}`);
  }

  const [sent, failed, globalSent] = await Promise.all([
    readSent(input.slug, cwd),
    readFailed(input.slug, cwd),
    readGlobalSent(cwd),
  ]);
  const sentIds = new Set(sent.map((record) => record.rowId));
  const failedIds = new Set(failed.map((record) => record.rowId));
  const invalidRows = campaign.recipients.rows.filter((row) => invalidRowReasons(row).length > 0);
  const globalEmails = new Set(globalSent.map((record) => normalizeEmail(record.email)));
  const pendingRows = campaign.recipients.rows.filter(
    (row) =>
      !sentIds.has(row.rowId) &&
      !failedIds.has(row.rowId) &&
      invalidRowReasons(row).length === 0,
  );
  const eligibleRows = input.schedule?.pinRows
    ? pendingRows.filter((row) => !globalEmails.has(normalizeEmail(row.email)))
    : pendingRows;

  if (!Number.isInteger(input.count) || input.count <= 0) {
    issues.push("--count must be a positive integer.");
  }
  if (input.count > eligibleRows.length) {
    issues.push(`Only ${eligibleRows.length} eligible pending recipients remain in ${input.slug}.`);
  }
  if (input.schedule?.rotateSchools && !input.schedule.pinRows) {
    issues.push("--rotate-schools requires --pin-rows.");
  }

  const baseSelectedRows = eligibleRows.slice(0, Math.max(0, input.count));
  const selectedRows = input.schedule?.rotateSchools
    ? rotateRowsBySchool({
        rows: baseSelectedRows,
        seed: `${input.schedule.seed}|school-rotation`,
        cooldown: input.schedule.schoolCooldown,
      })
    : baseSelectedRows;
  const globalConflicts = findGlobalSentConflicts(selectedRows, globalSent);
  if (globalConflicts.length > 0) {
    issues.push("Selected recipients include address(es) already present in the global sent ledger.");
  }
  if (input.schedule?.pinRows && pendingRows.length !== eligibleRows.length) {
    warnings.push(
      `Skipped ${pendingRows.length - eligibleRows.length} pending recipient(s) already present in the global sent ledger.`,
    );
  }

  const duplicatePendingEmails = findDuplicateEmails(selectedRows);
  if (duplicatePendingEmails.length > 0) {
    issues.push(`Selected recipients contain duplicate email(s): ${duplicatePendingEmails.join(", ")}`);
  }

  await checkAttachments(campaign, cwd, issues);

  const previews = buildPreviews(campaign, selectedRows, issues, warnings);
  const globalSentLast24Hours = globalSent.filter(
    (record) => now.getTime() - new Date(record.at).getTime() < 24 * 60 * 60 * 1000,
  ).length;

  if (!input.schedule && input.count > 15) {
    warnings.push("Direct sends above 15 at a time are more aggressive than the current outreach plan.");
  }
  if (globalSentLast24Hours + input.count > 50) {
    warnings.push(
      `This would put the global 24-hour total at ${globalSentLast24Hours + input.count}; keep ramping slowly.`,
    );
  }

  const hasValidCount = Number.isInteger(input.count) && input.count > 0;
  const planned = input.schedule && hasValidCount && input.count <= eligibleRows.length
    ? buildSendingPlan({
        totalCount: input.count,
        startDate: input.schedule.startDate,
        minBatch: input.schedule.minBatch,
        maxBatch: input.schedule.maxBatch,
        minGap: input.schedule.minGap,
        maxGap: input.schedule.maxGap,
        windowStart: input.schedule.windowStart,
        windowEnd: input.schedule.windowEnd,
        skipWeekends: input.schedule.skipWeekends,
        skipUsHolidays: input.schedule.skipUsHolidays,
        spreadEvenly: input.schedule.spreadEvenly,
        seed: input.schedule.seed,
        now,
      })
    : [];
  const batchSizes = getBatchSizes(planned);

  return {
    ok: issues.length === 0,
    campaign,
    issues,
    warnings,
    recipients: campaign.recipients.rows.length,
    sent: sent.length,
    failed: failed.length,
    invalid: invalidRows.length,
    pending: pendingRows.length,
    globalSent: globalSent.length,
    globalSentLast24Hours,
    selectedRows,
    previews,
    globalConflicts,
    planned,
    batchSizes,
  };
}

function buildPreviews(
  campaign: Campaign,
  rows: RecipientRow[],
  issues: string[],
  warnings: string[],
) {
  const previews: PreflightRecipientPreview[] = [];

  for (const row of rows) {
    try {
      const rendered = renderRecipient(campaign, row);
      const styleText = `${rendered.subject}\n${rendered.body}`;

      if (/[\u2014\u2013()]/.test(styleText)) {
        warnings.push(
          `Row ${row.rowNumber} contains an em dash, en dash, or parentheses after rendering.`,
        );
      }

      previews.push({
        rowNumber: row.rowNumber,
        email: row.email,
        personalName: row.fields.personal_name ?? "",
        subject: rendered.subject,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      issues.push(message);
    }
  }

  return previews;
}

async function checkAttachments(campaign: Campaign, cwd: string, issues: string[]) {
  for (const attachment of campaign.config.attachments) {
    const candidates = [
      isAbsolute(attachment) ? attachment : resolve(cwd, attachment),
      isAbsolute(attachment) ? attachment : resolve(campaign.dir, attachment),
    ];
    const exists = await anyExists(candidates);

    if (!exists) {
      issues.push(`Attachment not found: ${attachment}`);
    }
  }
}

async function anyExists(paths: string[]) {
  for (const path of [...new Set(paths)]) {
    try {
      await stat(path);
      return true;
    } catch {
      // Keep checking alternate attachment roots.
    }
  }

  return false;
}

function findDuplicateEmails(rows: RecipientRow[]) {
  const seen = new Set<string>();
  const duplicates = new Set<string>();

  for (const row of rows) {
    const email = normalizeEmail(row.email);
    if (!email) {
      continue;
    }
    if (seen.has(email)) {
      duplicates.add(email);
    }
    seen.add(email);
  }

  return [...duplicates];
}

function getBatchSizes(planned: PlannedSend[]) {
  const counts = new Map<number, number>();

  for (const send of planned) {
    counts.set(send.batchNumber, (counts.get(send.batchNumber) ?? 0) + 1);
  }

  return [...counts.entries()]
    .sort(([left], [right]) => left - right)
    .map(([, count]) => count);
}
