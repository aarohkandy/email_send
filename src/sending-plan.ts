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
  skipUsHolidays?: boolean;
  spreadEvenly?: boolean;
  now?: Date;
  random?: () => number;
  seed?: string;
};

export type BuildSmartSendingPlanInput = {
  totalCount: number;
  startDate: string;
  skipWeekends?: boolean;
  skipUsHolidays?: boolean;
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
    while (
      (input.skipWeekends !== false && isWeekend(date)) ||
      (input.skipUsHolidays === true && isCommonUsHoliday(date))
    ) {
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
      spreadEvenly: input.spreadEvenly === true,
      now,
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

export function buildSmartSendingPlan(input: BuildSmartSendingPlanInput) {
  const now = input.now ?? new Date();
  const random = input.random ?? createSeededRandom(input.seed ?? "relay-smart-plan-seed");
  const planned: PlannedSend[] = [];
  let remaining = input.totalCount;
  let dayIndex = 0;
  let date = parseLocalDate(input.startDate);

  if (!Number.isInteger(input.totalCount) || input.totalCount <= 0) {
    throw new Error("--count must be a positive integer.");
  }

  while (remaining > 0) {
    while (
      (input.skipWeekends !== false && isWeekend(date)) ||
      (input.skipUsHolidays !== false && isCommonUsHoliday(date))
    ) {
      date = addDays(date, 1);
    }

    let count = Math.min(remaining, smartDailyVolume(dayIndex, random));
    const leftover = remaining - count;
    if (leftover > 0 && leftover < 14 && count + leftover <= 40) {
      count += leftover;
    }
    const sends = buildSmartDayTimes({
      batchNumber: dayIndex + 1,
      count,
      date,
      random,
    });

    if (sends.some((send) => send.runAt.getTime() <= now.getTime())) {
      date = addDays(date, 1);
      continue;
    }

    planned.push(...sends);
    remaining -= count;
    dayIndex += 1;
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
  spreadEvenly: boolean;
  now: Date;
  random: () => number;
}) {
  if (input.spreadEvenly) {
    return buildSpreadBatchTimes(input);
  }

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

function buildSmartDayTimes(input: {
  batchNumber: number;
  count: number;
  date: Date;
  random: () => number;
}) {
  const volume = input.count;
  const startMinute = 9 * 60 + 10 + randomInt(0, volume <= 20 ? 35 : 20, input.random);
  const endMinute = 15 * 60 + 40 - randomInt(0, 20, input.random);
  const start = atMinuteOfDay(input.date, startMinute, randomHumanSecond(input.random));
  const end = atMinuteOfDay(input.date, endMinute, randomHumanSecond(input.random));
  const sends: PlannedSend[] = [];

  for (let index = 0; index < volume; index += 1) {
    const runAt = unniceTime(jitteredSlotTime(start, end, index, volume, input.random), input.random);
    sends.push({
      batchNumber: input.batchNumber,
      sendNumber: index + 1,
      runAt,
    });
  }

  return sends;
}

function buildSpreadBatchTimes(input: {
  batchNumber: number;
  count: number;
  date: Date;
  windowStart: Clock;
  windowEnd: Clock;
  now: Date;
  random: () => number;
}) {
  const windowStart = atClock(input.date, input.windowStart);
  const windowEnd = atClock(input.date, input.windowEnd);
  const end = new Date(windowEnd.getTime() - randomInt(90 * 1000, 4 * 60 * 1000, input.random));
  let start = windowStart;

  if (sameDate(input.date, input.now) && start.getTime() <= input.now.getTime()) {
    start = new Date(input.now.getTime() + 8 * 60 * 1000);
    start.setMilliseconds(0);
  }

  if (start.getTime() >= end.getTime()) {
    if (sameDate(input.date, input.now)) {
      // Too late to spread within today's window. Return a past-dated placeholder
      // so buildSendingPlan rolls this batch to the next eligible day (matching the
      // non-spread path) instead of throwing and aborting the whole plan.
      return [{
        batchNumber: input.batchNumber,
        sendNumber: 1,
        runAt: input.now,
      }];
    }
    throw new Error("It is too late in today's local send window to spread the batch.");
  }

  if (input.count === 1) {
    return [{
      batchNumber: input.batchNumber,
      sendNumber: 1,
      runAt: unniceTime(start, input.random),
    }];
  }

  const slotMs = (end.getTime() - start.getTime()) / (input.count - 1);
  const maxJitterMs = Math.min(6 * 60 * 1000, Math.floor(slotMs * 0.22));
  const sends: PlannedSend[] = [];

  for (let index = 0; index < input.count; index += 1) {
    const jitterMs = index === 0 || index === input.count - 1
      ? 0
      : randomInt(-maxJitterMs, maxJitterMs, input.random);
    const runAt = unniceTime(
      new Date(start.getTime() + Math.round(index * slotMs + jitterMs)),
      input.random,
    );

    sends.push({
      batchNumber: input.batchNumber,
      sendNumber: index + 1,
      runAt,
    });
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

function atMinuteOfDay(date: Date, minuteOfDay: number, second: number) {
  return new Date(
    date.getFullYear(),
    date.getMonth(),
    date.getDate(),
    Math.floor(minuteOfDay / 60),
    minuteOfDay % 60,
    second,
    0,
  );
}

function jitteredSlotTime(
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
  const maxJitterMs = Math.min(90 * 1000, Math.floor(slotMs * 0.12));
  const jitterMs =
    index === 0 || index === count - 1
      ? 0
      : randomInt(-maxJitterMs, maxJitterMs, random);
  return new Date(start.getTime() + Math.round(index * slotMs + jitterMs));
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
  // Memorial Day: last Monday in May.
  if (month === 4 && weekday === 1 && day + 7 > 31) {
    return true;
  }
  // Labor Day: first Monday in September.
  if (month === 8 && weekday === 1 && day <= 7) {
    return true;
  }
  // Thanksgiving: fourth Thursday in November.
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
    const observedFriday = new Date(date.getFullYear(), month, day - 1, 0, 0, 0, 0);
    return sameDate(date, observedFriday);
  }
  if (holiday.getDay() === 0) {
    const observedMonday = new Date(date.getFullYear(), month, day + 1, 0, 0, 0, 0);
    return sameDate(date, observedMonday);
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

function randomInt(min: number, max: number, random: () => number) {
  return Math.floor(random() * (max - min + 1)) + min;
}

function smartDailyVolume(dayIndex: number, random: () => number) {
  const ramp: Array<[number, number]> = [
    [14, 16],
    [18, 21],
    [23, 26],
    [28, 31],
    [27, 32],
    [32, 36],
    [33, 37],
  ];
  const [min, max] = ramp[dayIndex] ?? [34, 40];
  return randomInt(min, max, random);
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
