import type { GlobalSendRecord, RecipientRow } from "./types.js";

export type GlobalSentConflict = {
  rowNumber: number;
  email: string;
  sentAt: string;
  campaign: string;
  subject: string;
};

export function normalizeEmail(email: string) {
  return email.trim().toLowerCase();
}

export function findGlobalSentConflicts(
  rows: RecipientRow[],
  globalSent: GlobalSendRecord[],
) {
  const sentByEmail = new Map<string, GlobalSendRecord>();

  for (const record of globalSent) {
    const email = normalizeEmail(record.email);
    if (email && !sentByEmail.has(email)) {
      sentByEmail.set(email, record);
    }
  }

  const conflicts: GlobalSentConflict[] = [];
  for (const row of rows) {
    const record = sentByEmail.get(normalizeEmail(row.email));
    if (!record) {
      continue;
    }

    conflicts.push({
      rowNumber: row.rowNumber,
      email: row.email,
      sentAt: record.at,
      campaign: record.campaign,
      subject: record.subject,
    });
  }

  return conflicts;
}

export function formatGlobalSentConflictError(conflicts: GlobalSentConflict[]) {
  const shown = conflicts.slice(0, 10);
  const lines = shown.map(
    (conflict) =>
      `- Row ${conflict.rowNumber} ${conflict.email} was already sent in ${conflict.campaign} at ${conflict.sentAt}`,
  );

  if (conflicts.length > shown.length) {
    lines.push(`- ${conflicts.length - shown.length} more duplicate conflict(s) hidden`);
  }

  return [
    "Global duplicate safety stop: at least one selected recipient was already sent before.",
    ...lines,
  ].join("\n");
}
