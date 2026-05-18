import { formatDuration } from "./time.js";

export type SchedulePlan = {
  count: number;
  overMs: number;
  intervalMs: number;
};

export type ScheduleLimits = {
  maxPerHour: number;
  maxPerDay: number;
};

export function buildSchedulePlan(input: {
  requestedCount: number;
  actualCount: number;
  overMs: number;
  sentLast24Hours: number;
  limits: ScheduleLimits;
  campaignSlug: string;
}) {
  const { requestedCount, actualCount, overMs, sentLast24Hours, limits, campaignSlug } = input;
  const issues: string[] = [];
  const dayRemaining = Math.max(0, limits.maxPerDay - sentLast24Hours);
  const commandParts = [
    `npm.cmd run campaign:send -- --campaign ${campaignSlug}`,
    `--count ${Math.max(1, Math.min(actualCount, dayRemaining || 1))}`,
  ];

  if (actualCount <= 0) {
    return { ok: false as const, issues: ["No pending recipients to send."], safeCommand: "" };
  }

  if (actualCount > dayRemaining) {
    issues.push(
      `This run would exceed the ${limits.maxPerDay}/day cap. Already sent ${sentLast24Hours} in the last 24 hours; ${dayRemaining} remain.`,
    );
  }

  const hourlyRate = requestedCount / (overMs / (60 * 60 * 1000));
  if (hourlyRate > limits.maxPerHour) {
    issues.push(
      `This run asks for ${Math.ceil(hourlyRate)}/hour, above the ${limits.maxPerHour}/hour cap.`,
    );
  }

  const safeOverMs = Math.ceil((requestedCount / limits.maxPerHour) * 60 * 60 * 1000);
  commandParts.push(`--over ${formatDuration(Math.max(overMs, safeOverMs))}`);

  if (issues.length > 0) {
    return {
      ok: false as const,
      issues,
      safeCommand: dayRemaining > 0 ? commandParts.join(" ") : "Wait until the 24-hour window resets.",
    };
  }

  return {
    ok: true as const,
    plan: {
      count: actualCount,
      overMs,
      intervalMs: Math.ceil(overMs / requestedCount),
    } satisfies SchedulePlan,
  };
}
