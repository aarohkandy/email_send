import { invalidRowReasons } from "./csv.js";
import { createGmailDrafts, deleteGmailDrafts } from "./imap-drafts.js";
import { findGlobalSentConflicts, formatGlobalSentConflictError } from "./safety.js";
import {
  appendDraft,
  appendEvent,
  loadCampaign,
  readDrafts,
  readFailed,
  readGlobalSent,
  readSent,
  resetDrafts,
} from "./store.js";
import { nowIso } from "./time.js";
import { renderRecipient, validateCampaign } from "./validate.js";
import type { GmailEnv } from "./env.js";

export async function createCampaignDrafts(input: {
  slug: string;
  count?: number | null;
  cwd?: string;
  gmail: GmailEnv;
}) {
  const cwd = input.cwd ?? process.cwd();
  const campaign = await loadCampaign(input.slug, cwd);
  const issues = validateCampaign(campaign);
  if (issues.length > 0) {
    throw new Error(`Campaign is not valid:\n${issues.map((issue) => `- ${issue}`).join("\n")}`);
  }

  const [sent, failed, drafted, globalSent] = await Promise.all([
    readSent(input.slug, cwd),
    readFailed(input.slug, cwd),
    readDrafts(input.slug, cwd),
    readGlobalSent(cwd),
  ]);
  const sentIds = new Set(sent.map((record) => record.rowId));
  const failedIds = new Set(failed.map((record) => record.rowId));
  const draftedIds = new Set(drafted.map((record) => record.rowId));
  const candidates = campaign.recipients.rows.filter(
    (row) =>
      !sentIds.has(row.rowId) &&
      !failedIds.has(row.rowId) &&
      !draftedIds.has(row.rowId) &&
      invalidRowReasons(row).length === 0,
  );
  const count = input.count ?? candidates.length;
  const queue = candidates.slice(0, count);
  const globalConflicts = findGlobalSentConflicts(queue, globalSent);

  if (globalConflicts.length > 0) {
    throw new Error(formatGlobalSentConflictError(globalConflicts));
  }

  const messages = queue.map((row) => {
    const rendered = renderRecipient(campaign, row);
    return {
      row,
      rendered,
      message: {
        to: row.email,
        subject: rendered.subject,
        text: rendered.body,
        fromName: campaign.config.fromName,
        replyTo: campaign.config.replyTo,
        attachments: campaign.config.attachments,
      },
    };
  });
  const createdRows: Array<{ rowNumber: number; email: string; draftId: string }> = [];
  await createGmailDrafts(
    { user: input.gmail.user, appPassword: input.gmail.appPassword },
    messages.map((entry) => entry.message),
    async (result, index) => {
      const entry = messages[index];
      await appendDraft(input.slug, {
        rowId: entry.row.rowId,
        rowNumber: entry.row.rowNumber,
        email: entry.row.email,
        at: nowIso(),
        draftId: result.draftId,
        subject: entry.rendered.subject,
      }, cwd);
      await appendEvent(input.slug, {
        type: "draft_created",
        row: entry.row.rowNumber,
        email: entry.row.email,
        draftId: result.draftId,
        mailbox: result.mailbox,
      }, cwd);
      createdRows.push({
        rowNumber: entry.row.rowNumber,
        email: entry.row.email,
        draftId: result.draftId,
      });
    },
  );

  return {
    drafted: createdRows.length,
    rows: createdRows,
  };
}

export async function deleteCampaignDrafts(input: {
  slug: string;
  cwd?: string;
  gmail: GmailEnv;
}) {
  const cwd = input.cwd ?? process.cwd();
  const drafted = await readDrafts(input.slug, cwd);
  const draftIds = drafted.map((record) => record.draftId).filter(Boolean);
  const result = await deleteGmailDrafts(
    { user: input.gmail.user, appPassword: input.gmail.appPassword },
    draftIds,
  );
  const backup = await resetDrafts(input.slug, cwd);

  await appendEvent(input.slug, {
    type: "drafts_deleted",
    requested: result.requested,
    deleted: result.deleted,
    mailbox: result.mailbox,
    backup,
  }, cwd);

  return {
    ...result,
    backup,
  };
}
