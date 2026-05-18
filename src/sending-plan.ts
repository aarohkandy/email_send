import { parseDuration } from "./time.js";

const DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const CLOCK_PATTERN = /^(\d{1,2}):(\d{2})$/;

export type PlannedSend = {
  batchNumber: number;
  sendNumber: number;
  runAt: Date;
};

export type BuildSendingPlanInput = {
  totalCount: number;
  startDate: string;
  minBatch: number;
  maxBatch: number;
  minGap: string;
  maxGap: string;
  windowStart: string;
  windowEnd: string;
  skipWeekends?: boolean;
  now?: Date;
  random?: () => number;
  seed?: string;
};

export function buildSendingPlan(input: BuildSendingPlanInput) {
  const now = input.now ?? new Date();
  const random = input.random ?? createSeededRandom(input.seed ?? "relay-default-plan-seed");
  const minGapMs = parseDuration(input.minGap);
  const maxGapMs = parseDuration(input.maxGap);
  const windowStart = parseClock(input.windowStart);
  const windowEnd = parseClock(input.windowEnd);

  if (!Number.isInteger(input.totalCount) || input.totalCount <= 0) {
    throw new Error("--count must be a positive integer.");
  }
  if (!Number.isInteger(input.minBatch) || input.minBatch <= 0) {
    throw new Error("--min-batch must be a positive integer.");
  }
  if (!Number.isInteger(input.maxBatch) || input.maxBatch < input.minBatch) {
    throw new Error("--max-batch must be greater than or equal to --min-batch.");
  }
  if (maxGapMs < minGapMs) {
    throw new Error("--max-gap must be greater than or equal to --min-gap.");
  }
  if (clockToMinutes(windowEnd) <= clockToMinutes(windowStart)) {
    throw new Error("--window-end must be after --window-start.");
  }

  const batchCounts = splitIntoBatches(input.totalCount, input.minBatch, input.maxBatch, random);
  const planned: PlannedSend[] = [];
  let date = parseLocalDate(input.startDate);

  for (let batchIndex = 0; batchIndex < batchCounts.length; batchIndex += 1) {
    while (input.skipWeekends !== false && isWeekend(date)) {
      date = addDays(date, 1);
    }

    const batch = buildBatchTimes({
      batchNumber: batchIndex + 1,
      count: batchCounts[batchIndex],
      date,
      minGapMs,
      maxGapMs,
      windowStart,
      windowEnd,
      random,
    });

    if (batch.some((send) => send.runAt.getTime() <= now.getTime())) {
      date = addDays(date, 1);
      batchIndex -= 1;
      continue;
    }

    planned.push(...batch);
    date = addDays(date, 1);
  }

  return planned;
}

export function createSeededRandom(seed: string) {
  let value = 0x811c9dc5;

  for (let index = 0; index < seed.length; index += 1) {
    value ^= seed.charCodeAt(index);
    value = Math.imul(value, 0x01000193);
  }

  return () => {
    value += 0x6d2b79f5;
    let next = value;
    next = Math.imul(next ^ (next >>> 15), next | 1);
    next ^= next + Math.imul(next ^ (next >>> 7), next | 61);
    return ((next ^ (next >>> 14)) >>> 0) / 4294967296;
  };
}

function splitIntoBatches(total: number, minBatch: number, maxBatch: number, random: () => number) {
  if (total <= maxBatch) {
    return [total];
  }

  const batchCount = Math.floor(total / minBatch);
  const batches = Array.from({ length: batchCount }, () => minBatch);
  let remaining = total - batchCount * minBatch;

  while (remaining > 0) {
    const candidates = batches
      .map((count, index) => ({ count, index }))
      .filter((entry) => entry.count < maxBatch);
    if (candidates.length === 0) {
      throw new Error("Unable to split count into requested batch sizes.");
    }

    const candidate = candidates[randomInt(0, candidates.length - 1, random)];
    candidate.count += 1;
    batches[candidate.index] = candidate.count;
    remaining -= 1;
  }

  return batches;
}

function buildBatchTimes(input: {
  batchNumber: number;
  count: number;
  date: Date;
  minGapMs: number;
  maxGapMs: number;
  windowStart: Clock;
  windowEnd: Clock;
  random: () => number;
}) {
  const start = atClock(input.date, input.windowStart);
  const end = atClock(input.date, input.windowEnd);
  const latestStart = end.getTime() - (input.count - 1) * input.maxGapMs;

  if (latestStart < start.getTime()) {
    throw new Error("The requested batch cannot fit inside the sending window.");
  }

  let runAt = new Date(randomInt(start.getTime(), latestStart, input.random));
  const sends: PlannedSend[] = [];

  for (let index = 0; index < input.count; index += 1) {
    sends.push({
      batchNumber: input.batchNumber,
      sendNumber: index + 1,
      runAt,
    });

    if (index < input.count - 1) {
      runAt = new Date(runAt.getTime() + randomInt(input.minGapMs, input.maxGapMs, input.random));
    }
  }

  return sends;
}

type Clock = {
  hour: number;
  minute: number;
};

function parseLocalDate(value: string) {
  const match = DATE_PATTERN.exec(value.trim());
  if (!match) {
    throw new Error("Use --start-date like 2026-05-19.");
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

function parseClock(value: string): Clock {
  const match = CLOCK_PATTERN.exec(value.trim());
  if (!match) {
    throw new Error("Use times like 08:00 or 17:00.");
  }

  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59) {
    throw new Error("Use a valid 24-hour clock time.");
  }

  return { hour, minute };
}

function clockToMinutes(clock: Clock) {
  return clock.hour * 60 + clock.minute;
}

function atClock(date: Date, clock: Clock) {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate(), clock.hour, clock.minute, 0, 0);
}

function isWeekend(date: Date) {
  return date.getDay() === 0 || date.getDay() === 6;
}

function addDays(date: Date, days: number) {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + days, 0, 0, 0, 0);
}

function randomInt(min: number, max: number, random: () => number) {
  return Math.floor(random() * (max - min + 1)) + min;
}
