const DURATION_PATTERN = /^(\d+)(s|m|h)$/i;
const LOCAL_DATETIME_PATTERN = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{1,2}):(\d{2})(?::(\d{2}))?$/;
const OFFSET_DATETIME_PATTERN =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?(?:\.\d{3})?(?:Z|[+-]\d{2}:\d{2})$/i;

export function nowIso() {
  return new Date().toISOString();
}

export function parseDuration(value: string) {
  const match = DURATION_PATTERN.exec(value.trim());

  if (!match) {
    throw new Error("Duration must look like 30s, 60m, or 2h.");
  }

  const amount = Number(match[1]);
  const unit = match[2].toLowerCase();

  if (!Number.isInteger(amount) || amount <= 0) {
    throw new Error("Duration amount must be a positive integer.");
  }

  if (unit === "s") {
    return amount * 1000;
  }
  if (unit === "m") {
    return amount * 60 * 1000;
  }
  return amount * 60 * 60 * 1000;
}

export function formatDuration(ms: number) {
  const seconds = Math.ceil(ms / 1000);

  if (seconds % 3600 === 0) {
    return `${seconds / 3600}h`;
  }
  if (seconds % 60 === 0) {
    return `${seconds / 60}m`;
  }
  return `${seconds}s`;
}

export function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function parseScheduleAt(value: string, now = new Date()) {
  const trimmed = value.trim();
  const withOffset = OFFSET_DATETIME_PATTERN.test(trimmed);
  const parsed = withOffset ? new Date(trimmed) : parseLocalDateTime(trimmed);

  if (Number.isNaN(parsed.getTime())) {
    throw new Error(
      'Use --at like "2026-05-19 13:20" for local time or "2026-05-19T13:20:00-07:00".',
    );
  }
  if (parsed.getTime() <= now.getTime()) {
    throw new Error("--at must be in the future.");
  }

  return parsed;
}

function parseLocalDateTime(value: string) {
  const match = LOCAL_DATETIME_PATTERN.exec(value);

  if (!match) {
    return new Date(Number.NaN);
  }

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6] ?? "0");

  const parsed = new Date(year, month - 1, day, hour, minute, second);
  if (
    parsed.getFullYear() !== year ||
    parsed.getMonth() !== month - 1 ||
    parsed.getDate() !== day ||
    parsed.getHours() !== hour ||
    parsed.getMinutes() !== minute ||
    parsed.getSeconds() !== second
  ) {
    return new Date(Number.NaN);
  }

  return parsed;
}
