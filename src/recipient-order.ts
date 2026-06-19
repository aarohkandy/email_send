import { createSeededRandom } from "./sending-plan.js";
import type { RecipientRow } from "./types.js";

export function schoolDomain(email: string) {
  const domain = email.trim().toLowerCase().split("@")[1] ?? "unknown";
  const parts = domain.split(".").filter(Boolean);

  if (parts.length >= 2 && parts[parts.length - 1] === "edu") {
    return parts.slice(-2).join(".");
  }

  return parts.length >= 2 ? parts.slice(-2).join(".") : domain;
}

export function rotateRowsBySchool(input: {
  rows: RecipientRow[];
  seed: string;
  cooldown: number;
  poolSize?: number;
}) {
  if (!Number.isInteger(input.cooldown) || input.cooldown < 0) {
    throw new Error("--school-cooldown must be a non-negative integer.");
  }

  const random = createSeededRandom(input.seed);
  const groups = new Map<string, RecipientRow[]>();
  for (const row of input.rows) {
    const domain = schoolDomain(row.email);
    groups.set(domain, [...(groups.get(domain) ?? []), row]);
  }

  const output: RecipientRow[] = [];
  const recentSchools: string[] = [];
  const poolSize = input.poolSize ?? 12;

  while (output.length < input.rows.length) {
    const candidates = rankedCandidates(groups, recentSchools);
    if (candidates.length === 0) {
      throw new Error("Unable to choose the next recipient row.");
    }

    const pool = candidates.slice(0, Math.max(1, poolSize));
    const [school, rows] = weightedPick(pool, random);
    const row = rows.shift();
    if (!row) {
      throw new Error("Selected an empty school bucket.");
    }

    output.push(row);
    recentSchools.push(school);
    while (recentSchools.length > input.cooldown) {
      recentSchools.shift();
    }
  }

  return output;
}

function rankedCandidates(groups: Map<string, RecipientRow[]>, recentSchools: string[]) {
  const available = [...groups.entries()].filter(([, rows]) => rows.length > 0);
  const outsideCooldown = available.filter(([school]) => !recentSchools.includes(school));
  const nonAdjacent = available.filter(([school]) => school !== recentSchools[recentSchools.length - 1]);

  return (outsideCooldown.length > 0 ? outsideCooldown : nonAdjacent.length > 0 ? nonAdjacent : available)
    .sort((left, right) => right[1].length - left[1].length || left[0].localeCompare(right[0]));
}

function weightedPick(
  entries: Array<[string, RecipientRow[]]>,
  random: () => number,
): [string, RecipientRow[]] {
  const total = entries.reduce((sum, [, rows]) => sum + Math.pow(rows.length, 1.15), 0);
  let ticket = random() * total;

  for (const entry of entries) {
    ticket -= Math.pow(entry[1].length, 1.15);
    if (ticket <= 0) {
      return entry;
    }
  }

  return entries[entries.length - 1];
}
