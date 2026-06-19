import { mkdir, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

import { invalidRowReasons, parseOutputRows } from "./csv.js";
import { cloudQueuePath } from "./paths.js";
import { createSeededRandom, buildSendingPlan, type PlannedSend } from "./sending-plan.js";
import { renderRecipient } from "./validate.js";
import { normalizeEmail } from "./safety.js";
import type {
  Campaign,
  FailedRecord,
  GlobalSendRecord,
  RecipientRow,
  SendRecord,
  DraftRecord,
} from "./types.js";

export const DEFAULT_FAST_SHEET_CAMPAIGN = "research-professors-impact-practice-2026-05-18";
const FAST_SHEET_PROFILE = "sheet-fast-v2-weekend-three-week";
const FAST_SHEET_WINDOW_START = "09:00";
const FAST_SHEET_WINDOW_END = "16:30";
const FAST_SHEET_PLAN_DAYS = 21;
const FAST_SHEET_DAILY_RAMP = [45, 50, 55];
const FAST_SHEET_EARLY_STEADY_DAYS = 8;
const FAST_SHEET_EARLY_WEEKDAY_VOLUME = 55;
const FAST_SHEET_EARLY_WEEKEND_VOLUME = 50;
const FAST_SHEET_STEADY_WEEKDAY_VOLUME = 60;
const FAST_SHEET_STEADY_WEEKEND_VOLUME = 55;
const FAST_SHEET_MAX_DAILY_VOLUME = 60;
const FAST_SHEET_SKIP_US_HOLIDAYS = true;
const FAST_SHEET_EXCLUDED_DOMAINS = ["stanford.edu"];

export type CloudQueueMessage = {
  id: string;
  campaign: string;
  rowId: string;
  rowNumber: number;
  to: string;
  subject: string;
  body: string;
  dueAt: string;
  status: "queued";
  fromName: string;
  replyTo: string;
  driveAttachmentIds: string[];
  sendMode?: "new" | "draft";
};

export type CloudQueueExpectedDay = {
  date: string;
  count: number;
};

export type CloudQueueMetadata = {
  profile: string;
  generatedAt: string;
  dailyCap: number;
  safeWindowStart: string;
  safeWindowEnd: string;
  skipWeekends: boolean;
  skipUsHolidays?: boolean;
  planDays?: number;
  sendMode?: "new" | "draft";
  excludedDomains: string[];
  expectedDailyCounts: CloudQueueExpectedDay[];
};

export type CloudQueue = {
  version: 1;
  createdAt: string;
  timezone: "America/Los_Angeles";
  campaign: string;
  fingerprint: string;
  metadata?: CloudQueueMetadata;
  messages: CloudQueueMessage[];
};

export type CloudSheetSentRow = {
  id: string;
  campaign: string;
  rowId: string;
  rowNumber: number;
  email: string;
  subject: string;
  sentAt: string;
  status: string;
};

export function buildCloudQueue(input: {
  campaign: Campaign;
  rows: RecipientRow[];
  planned: PlannedSend[];
  fingerprint: string;
  driveAttachmentIds?: string[];
  metadata?: CloudQueueMetadata;
  sendMode?: "new" | "draft";
}) {
  if (input.rows.length !== input.planned.length) {
    throw new Error("Cloud queue rows and planned sends must have the same length.");
  }

  const driveAttachmentIds = input.driveAttachmentIds ?? [];
  const messages = input.rows.map((row, index): CloudQueueMessage => {
    const rendered = renderRecipient(input.campaign, row);

    return {
      id: `${input.campaign.slug}:${row.rowId}`,
      campaign: input.campaign.slug,
      rowId: row.rowId,
      rowNumber: row.rowNumber,
      to: row.email.trim(),
      subject: rendered.subject,
      body: rendered.body,
      dueAt: input.planned[index].runAt.toISOString(),
      status: "queued",
      fromName: input.campaign.config.fromName,
      replyTo: input.campaign.config.replyTo,
      driveAttachmentIds,
      sendMode: input.sendMode ?? "new",
    };
  });

  return {
    version: 1,
    createdAt: new Date().toISOString(),
    timezone: "America/Los_Angeles",
    campaign: input.campaign.slug,
    fingerprint: input.fingerprint,
    metadata: input.metadata,
    messages,
  } satisfies CloudQueue;
}

export async function writeCloudQueue(input: {
  queue: CloudQueue;
  output?: string;
  cwd?: string;
}) {
  const cwd = input.cwd ?? process.cwd();
  const output = input.output || cloudQueuePath(input.queue.campaign, cwd);
  await mkdir(dirname(output), { recursive: true });
  await writeFile(output, `${JSON.stringify(input.queue, null, 2)}\n`, "utf8");
  return output;
}

export function buildSingleDayPlan(input: {
  count: number;
  startDate: string;
  at: string;
  every: string;
  now?: Date;
}) {
  return buildSendingPlan({
    totalCount: input.count,
    startDate: input.startDate,
    minBatch: input.count,
    maxBatch: input.count,
    minGap: input.every,
    maxGap: input.every,
    windowStart: input.at,
    windowEnd: "23:59",
    skipWeekends: false,
    seed: `${input.startDate}|${input.at}|${input.every}|${input.count}`,
    now: input.now,
    random: () => 0,
  });
}

export function parseCloudSheetQueueCsv(input: string): CloudSheetSentRow[] {
  return parseOutputRows(input).map((row) => ({
    id: row.id ?? "",
    campaign: row.campaign ?? "",
    rowId: row.rowId ?? row.row_id ?? "",
    rowNumber: Number(row.rowNumber ?? row.row_number ?? 0),
    email: row.to ?? row.email ?? "",
    subject: row.subject ?? "",
    sentAt: row.sentAt ?? row.sent_at ?? "",
    status: row.status ?? "",
  }));
}

export type FastSheetPlanResult = {
  queue: CloudQueue;
  selectedRows: RecipientRow[];
  planned: PlannedSend[];
  expectedDailyCounts: CloudQueueExpectedDay[];
  excludedCounts: Record<string, number>;
  eligibleCount: number;
  selectedCount: number;
  startDate: string;
  lastDate: string;
};

export function buildFastSheetPlan(input: {
  campaign: Campaign;
  sent: SendRecord[];
  failed: FailedRecord[];
  globalSent: GlobalSendRecord[];
  fingerprint: string;
  startDate?: string;
  count?: number;
  now?: Date;
  seed?: string;
  excludedDomains?: string[];
  driveAttachmentIds?: string[];
  sendMode?: "new" | "draft";
}) {
  const now = input.now ?? new Date();
  const excludedDomains = input.excludedDomains ?? FAST_SHEET_EXCLUDED_DOMAINS;
  const eligible = selectFastSheetRows({
    campaign: input.campaign,
    sent: input.sent,
    failed: input.failed,
    globalSent: input.globalSent,
    excludedDomains,
  });
  const selectedCount = input.count ?? eligible.rows.length;

  if (!Number.isInteger(selectedCount) || selectedCount <= 0) {
    throw new Error("--count must be a positive integer.");
  }
  if (selectedCount > eligible.rows.length) {
    throw new Error(`Only ${eligible.rows.length} eligible non-Stanford recipients remain.`);
  }

  const selectedRows = interleaveRowsBySchool(eligible.rows).slice(0, selectedCount);
  const startDate = input.startDate ?? nextEligibleSendDate(now);
  const planned = buildFastSheetPlannedSends({
    count: selectedRows.length,
    startDate,
    seed: input.seed ?? `${input.campaign.slug}|${selectedRows.length}|${startDate}|${FAST_SHEET_PROFILE}`,
  });
  const expectedDailyCounts = getExpectedDailyCounts(planned);
  const metadata: CloudQueueMetadata = {
    profile: FAST_SHEET_PROFILE,
    generatedAt: new Date().toISOString(),
    dailyCap: FAST_SHEET_MAX_DAILY_VOLUME,
    safeWindowStart: FAST_SHEET_WINDOW_START,
    safeWindowEnd: FAST_SHEET_WINDOW_END,
    skipWeekends: false,
    skipUsHolidays: FAST_SHEET_SKIP_US_HOLIDAYS,
    planDays: FAST_SHEET_PLAN_DAYS,
    sendMode: input.sendMode ?? "new",
    excludedDomains,
    expectedDailyCounts,
  };
  const queue = buildCloudQueue({
    campaign: input.campaign,
    rows: selectedRows,
    planned,
    fingerprint: input.fingerprint,
    driveAttachmentIds: input.driveAttachmentIds,
    metadata,
    sendMode: input.sendMode,
  });

  return {
    queue,
    selectedRows,
    planned,
    expectedDailyCounts,
    excludedCounts: eligible.excludedCounts,
    eligibleCount: eligible.rows.length,
    selectedCount: selectedRows.length,
    startDate,
    lastDate: expectedDailyCounts[expectedDailyCounts.length - 1]?.date ?? startDate,
  } satisfies FastSheetPlanResult;
}

export function buildFastSheetReviewPacket(result: FastSheetPlanResult) {
  const lines = [
    "# Claude Review Packet: Relay Fast Sheet Plan",
    "",
    "## Summary",
    "",
    `- Campaign: ${result.queue.campaign}`,
    `- Selected messages: ${result.selectedCount}`,
    `- Eligible non-Stanford recipients: ${result.eligibleCount}`,
    `- Excluded Stanford recipients: ${result.excludedCounts.excluded_domain ?? 0}`,
    `- First send date: ${result.startDate}`,
    `- Last send date: ${result.lastDate}`,
    `- Daily cap: ${result.queue.metadata?.dailyCap ?? FAST_SHEET_MAX_DAILY_VOLUME}`,
    `- Safe window: ${result.queue.metadata?.safeWindowStart ?? FAST_SHEET_WINDOW_START} to ${result.queue.metadata?.safeWindowEnd ?? FAST_SHEET_WINDOW_END}`,
    `- Weekends: ${result.queue.metadata?.skipWeekends ? "skipped" : "included"}`,
    `- Common US holidays: ${result.queue.metadata?.skipUsHolidays ? "skipped" : "not skipped"}`,
    `- Send mode: ${result.queue.metadata?.sendMode ?? "new"}`,
    "",
    "## Daily Counts",
    "",
    ...result.expectedDailyCounts.map((day) => `- ${day.date}: ${day.count}`),
    "",
    "## Exclusions",
    "",
    ...Object.entries(result.excludedCounts).map(([reason, count]) => `- ${reason}: ${count}`),
    "",
    "## First 20 Rendered Emails",
    "",
  ];

  for (const message of result.queue.messages.slice(0, 20)) {
    lines.push(
      `### Row ${message.rowNumber}: ${message.to}`,
      "",
      `Subject: ${message.subject}`,
      "",
      "```text",
      message.body,
      "```",
      "",
    );
  }

  lines.push(
    "## Stop Conditions",
    "",
    "- Stop on Gmail quota, throttle, suspicious-activity, auth, or deferral errors.",
    "- Stop on any bounce spike or delivery-failure warning.",
    "- Stop if any recipient asks not to be contacted.",
    "- Stop on multiple negative replies.",
    "- Do not resume rows marked `needs_review` until Gmail Sent is checked manually.",
    "",
    "## Quota Assumptions",
    "",
    "- Apps Script is the primary executor under aarohkandy@gmail.com.",
    "- Daily volume stays under the 100-recipient/day Apps Script consumer quota.",
    "- This plan does not use local SMTP overflow or Gmail drafts as the executor.",
    "",
  );

  return `${lines.join("\n")}\n`;
}

export function fastSheetReviewPath(queueOutput: string) {
  return queueOutput.replace(/\.json$/i, ".claude-review.md");
}

export function fastSheetSchedulePath(queueOutput: string) {
  return queueOutput.replace(/\.json$/i, ".schedule.csv");
}

export function buildFastSheetScheduleCsv(result: FastSheetPlanResult) {
  const lines = [
    ["date", "local_time", "due_at_iso", "row_number", "email", "send_mode"].map(csvCell).join(","),
  ];

  for (let index = 0; index < result.queue.messages.length; index += 1) {
    const message = result.queue.messages[index];
    const runAt = result.planned[index].runAt;
    lines.push(
      [
        formatLocalDate(runAt),
        formatLocalTime(runAt),
        message.dueAt,
        String(message.rowNumber),
        message.to,
        message.sendMode ?? result.queue.metadata?.sendMode ?? "new",
      ]
        .map(csvCell)
        .join(","),
    );
  }

  return `${lines.join("\n")}\n`;
}

export function countMissingDraftsForRows(rows: RecipientRow[], drafted: DraftRecord[]) {
  const draftRowIds = new Set(drafted.map((draft) => draft.rowId));
  return rows.filter((row) => !draftRowIds.has(row.rowId));
}

function selectFastSheetRows(input: {
  campaign: Campaign;
  sent: SendRecord[];
  failed: FailedRecord[];
  globalSent: GlobalSendRecord[];
  excludedDomains: string[];
}) {
  const sentIds = new Set(input.sent.map((record) => record.rowId));
  const failedIds = new Set(input.failed.map((record) => record.rowId));
  const globalEmails = new Set(input.globalSent.map((record) => normalizeEmail(record.email)));
  const seenEmails = new Set<string>();
  const rows: RecipientRow[] = [];
  const excludedCounts: Record<string, number> = {
    sent: 0,
    failed: 0,
    invalid: 0,
    global_sent: 0,
    duplicate: 0,
    excluded_domain: 0,
  };

  for (const row of input.campaign.recipients.rows) {
    const email = normalizeEmail(row.email);

    if (input.excludedDomains.some((domain) => email.endsWith(`@${domain}`))) {
      excludedCounts.excluded_domain += 1;
      continue;
    }
    if (sentIds.has(row.rowId)) {
      excludedCounts.sent += 1;
      continue;
    }
    if (failedIds.has(row.rowId)) {
      excludedCounts.failed += 1;
      continue;
    }
    if (invalidRowReasons(row).length > 0) {
      excludedCounts.invalid += 1;
      continue;
    }
    if (globalEmails.has(email)) {
      excludedCounts.global_sent += 1;
      continue;
    }
    if (seenEmails.has(email)) {
      excludedCounts.duplicate += 1;
      continue;
    }

    seenEmails.add(email);
    rows.push(row);
  }

  return { rows, excludedCounts };
}

export function interleaveRowsBySchool(rows: RecipientRow[]) {
  const groups = new Map<string, RecipientRow[]>();

  for (const row of rows) {
    const school = schoolDomain(row.email);
    const group = groups.get(school);
    if (group) {
      group.push(row);
    } else {
      groups.set(school, [row]);
    }
  }

  const buckets = [...groups.values()].map((group) => [...group]);
  const interleaved: RecipientRow[] = [];

  while (buckets.length > 0) {
    for (let index = 0; index < buckets.length; index += 1) {
      const row = buckets[index].shift();
      if (row) {
        interleaved.push(row);
      }
    }

    for (let index = buckets.length - 1; index >= 0; index -= 1) {
      if (buckets[index].length === 0) {
        buckets.splice(index, 1);
      }
    }
  }

  return interleaved;
}

export function schoolDomain(email: string) {
  const domain = normalizeEmail(email).split("@")[1] ?? "unknown";
  const parts = domain.split(".").filter(Boolean);

  if (parts.length >= 2 && parts[parts.length - 1] === "edu") {
    return parts.slice(-2).join(".");
  }

  return parts.length >= 2 ? parts.slice(-2).join(".") : domain;
}

function buildFastSheetPlannedSends(input: {
  count: number;
  startDate: string;
  seed: string;
}) {
  const random = createSeededRandom(input.seed);
  const planned: PlannedSend[] = [];
  let remaining = input.count;
  let dayIndex = 0;
  let date = parseLocalDate(input.startDate);
  const planEndDate = addDays(date, FAST_SHEET_PLAN_DAYS - 1);
  const capacity = getFastSheetPlanCapacity(input.startDate);

  if (input.count > capacity) {
    throw new Error(
      `Cannot fit ${input.count} recipients into the ${FAST_SHEET_PLAN_DAYS}-day fast Sheet plan. ` +
        `This plan can fit ${capacity} with a ${FAST_SHEET_MAX_DAILY_VOLUME}/day cap while skipping common US holidays.`,
    );
  }

  while (remaining > 0) {
    while (FAST_SHEET_SKIP_US_HOLIDAYS && isCommonUsHoliday(date)) {
      date = addDays(date, 1);
    }

    if (date.getTime() > planEndDate.getTime()) {
      throw new Error(
        `Cannot fit remaining recipients before ${formatLocalDate(planEndDate)} with the fast Sheet plan.`,
      );
    }

    const count = Math.min(remaining, fastSheetDailyVolume(dayIndex, date));
    planned.push(...buildFastSheetDayTimes({ date, count, batchNumber: dayIndex + 1, random }));
    remaining -= count;
    dayIndex += 1;
    date = addDays(date, 1);
  }

  return planned;
}

function getFastSheetPlanCapacity(startDate: string) {
  let capacity = 0;
  let dayIndex = 0;
  let date = parseLocalDate(startDate);
  const planEndDate = addDays(date, FAST_SHEET_PLAN_DAYS - 1);

  while (date.getTime() <= planEndDate.getTime()) {
    if (!FAST_SHEET_SKIP_US_HOLIDAYS || !isCommonUsHoliday(date)) {
      capacity += fastSheetDailyVolume(dayIndex, date);
      dayIndex += 1;
    }
    date = addDays(date, 1);
  }

  return capacity;
}

function buildFastSheetDayTimes(input: {
  date: Date;
  count: number;
  batchNumber: number;
  random: () => number;
}) {
  const start = atClock(input.date, FAST_SHEET_WINDOW_START, randomHumanSecond(input.random));
  const end = atClock(input.date, FAST_SHEET_WINDOW_END, randomHumanSecond(input.random));
  const sends: PlannedSend[] = [];

  for (let index = 0; index < input.count; index += 1) {
    sends.push({
      batchNumber: input.batchNumber,
      sendNumber: index + 1,
      runAt: unniceTime(jitteredSlotTime(start, end, index, input.count, input.random), input.random),
    });
  }

  return sends;
}

function fastSheetDailyVolume(dayIndex: number, date: Date) {
  const rampVolume = FAST_SHEET_DAILY_RAMP[dayIndex];
  if (rampVolume) {
    return rampVolume;
  }
  if (dayIndex < FAST_SHEET_EARLY_STEADY_DAYS) {
    return isWeekend(date) ? FAST_SHEET_EARLY_WEEKEND_VOLUME : FAST_SHEET_EARLY_WEEKDAY_VOLUME;
  }
  return isWeekend(date) ? FAST_SHEET_STEADY_WEEKEND_VOLUME : FAST_SHEET_STEADY_WEEKDAY_VOLUME;
}

function getExpectedDailyCounts(planned: PlannedSend[]) {
  const byDate = new Map<string, number>();
  for (const send of planned) {
    const key = formatLocalDate(send.runAt);
    byDate.set(key, (byDate.get(key) ?? 0) + 1);
  }
  return [...byDate.entries()].map(([date, count]) => ({ date, count }));
}

function nextEligibleSendDate(now: Date) {
  let date = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0, 0);
  if (now.getHours() >= 9) {
    date = addDays(date, 1);
  }
  while (FAST_SHEET_SKIP_US_HOLIDAYS && isCommonUsHoliday(date)) {
    date = addDays(date, 1);
  }
  return formatLocalDate(date);
}

function parseLocalDate(value: string) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.trim());
  if (!match) {
    throw new Error("Use --start-date like 2026-05-29.");
  }

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const parsed = new Date(year, month - 1, day, 0, 0, 0, 0);
  if (
    parsed.getFullYear() !== year ||
    parsed.getMonth() !== month - 1 ||
    parsed.getDate() !== day
  ) {
    throw new Error("Use a real calendar date for --start-date.");
  }
  return parsed;
}

function atClock(date: Date, value: string, second: number) {
  const [hour, minute] = value.split(":").map(Number);
  return new Date(date.getFullYear(), date.getMonth(), date.getDate(), hour, minute, second, 0);
}

function jitteredSlotTime(start: Date, end: Date, index: number, count: number, random: () => number) {
  if (count === 1) {
    return start;
  }
  const slotMs = (end.getTime() - start.getTime()) / (count - 1);
  const maxJitterMs = Math.min(2 * 60 * 1000, Math.floor(slotMs * 0.25));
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

function unniceTime(date: Date, random: () => number) {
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

function formatLocalDate(date: Date) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function formatLocalTime(date: Date) {
  const hours = String(date.getHours()).padStart(2, "0");
  const minutes = String(date.getMinutes()).padStart(2, "0");
  const seconds = String(date.getSeconds()).padStart(2, "0");
  return `${hours}:${minutes}:${seconds}`;
}

function csvCell(value: string) {
  return /[",\n\r]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}
