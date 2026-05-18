import { formatDuration, parseDuration } from "./time.js";

export function resolveSendDuration(input: {
  count: number;
  over: string;
  every: string;
}) {
  const over = input.over.trim();
  const every = input.every.trim();

  if (!over && !every) {
    throw new Error("Missing --over or --every.");
  }
  if (over && every) {
    throw new Error("Use either --over or --every, not both.");
  }

  return every ? formatDuration(parseDuration(every) * input.count) : over;
}

