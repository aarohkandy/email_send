import { appendFile, copyFile, mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

import { campaignPaths, campaignRoot, globalLedgerPaths } from "./paths.js";
import { parseCsv, parseDraftCsv, parseFailedCsv, parseSentCsv, stripBom, toCsvLine } from "./csv.js";
import { nowIso } from "./time.js";
import type {
  Campaign,
  CampaignConfig,
  CampaignState,
  FailedRecord,
  DraftRecord,
  GlobalSendRecord,
  SendRecord,
} from "./types.js";

const SENT_HEADER = "row_id,row_number,email,sent_at,message_id,subject\n";
const FAILED_HEADER = "row_id,row_number,email,failed_at,error\n";
const DRAFTS_HEADER = "row_id,row_number,email,drafted_at,draft_id,subject\n";
const GLOBAL_SENT_HEADER = "email\tsent_at\tcampaign\trow_id\trow_number\tmessage_id\tsubject\n";

export function slugify(value: string) {
  return value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 72);
}

export async function createCampaign(name: string, cwd = process.cwd()) {
  const slug = slugify(name);

  if (!slug) {
    throw new Error("Campaign name must contain at least one letter or number.");
  }

  const paths = campaignPaths(slug, cwd);

  if (await exists(paths.dir)) {
    throw new Error(`Campaign already exists: ${slug}`);
  }

  await mkdir(paths.logs, { recursive: true });
  await mkdir(paths.out, { recursive: true });

  const now = nowIso();
  const config: CampaignConfig = {
    version: 1,
    name,
    slug,
    createdAt: now,
    fromName: "",
    replyTo: "",
    attachments: [],
    schedule: {
      maxPerHour: 100,
      maxPerDay: 250,
    },
  };
  const state: CampaignState = {
    version: 1,
    approved: false,
    approvedAt: null,
    approvedFingerprint: null,
    lastTest: null,
    paused: false,
    pauseReason: null,
    lastRunAt: null,
  };

  await writeFile(paths.recipients, "email,name,personal_name\n", "utf8");
  await writeFile(paths.subject, "Hello {{personal_name}}\n", "utf8");
  await writeFile(
    paths.body,
    ["Hi {{personal_name}},", "", "Nice to meet you.", "", "Best,", "{{name}}", ""].join("\n"),
    "utf8",
  );
  await writeJson(paths.config, config);
  await writeJson(paths.state, state);
  await writeFile(paths.events, "", "utf8");
  await writeFile(paths.sent, SENT_HEADER, "utf8");
  await writeFile(paths.failed, FAILED_HEADER, "utf8");
  await writeFile(paths.drafts, DRAFTS_HEADER, "utf8");

  await appendEvent(slug, { type: "campaign_created", name }, cwd);

  return { slug, dir: paths.dir };
}

export async function loadCampaign(slug: string, cwd = process.cwd()): Promise<Campaign> {
  const paths = campaignPaths(slug, cwd);
  const [config, state, subjectTemplate, bodyTemplate, recipientsCsv] = await Promise.all([
    readJson<CampaignConfig>(paths.config),
    readJson<CampaignState>(paths.state),
    readText(paths.subject),
    readText(paths.body),
    readText(paths.recipients),
  ]);

  return {
    rootDir: campaignRoot(cwd),
    dir: paths.dir,
    slug,
    config,
    state,
    subjectTemplate,
    bodyTemplate,
    recipients: parseCsv(recipientsCsv),
  };
}

async function readText(path: string) {
  return stripBom(await readFile(path, "utf8"));
}

export async function saveState(slug: string, state: CampaignState, cwd = process.cwd()) {
  await writeJson(campaignPaths(slug, cwd).state, state);
}

export async function readSent(slug: string, cwd = process.cwd()) {
  return parseSentCsv(await readFile(campaignPaths(slug, cwd).sent, "utf8"));
}

export async function readFailed(slug: string, cwd = process.cwd()) {
  return parseFailedCsv(await readFile(campaignPaths(slug, cwd).failed, "utf8"));
}

export async function readDrafts(slug: string, cwd = process.cwd()) {
  const paths = campaignPaths(slug, cwd);
  await ensureTextFile(paths.drafts, DRAFTS_HEADER);
  return parseDraftCsv(await readFile(paths.drafts, "utf8"));
}

export async function resetDrafts(slug: string, cwd = process.cwd()) {
  const paths = campaignPaths(slug, cwd);
  await ensureTextFile(paths.drafts, DRAFTS_HEADER);
  const backup = `${paths.drafts}.deleted-${nowIso().replace(/[:.]/g, "-")}`;
  await copyFile(paths.drafts, backup);
  await writeFile(paths.drafts, DRAFTS_HEADER, "utf8");
  return backup;
}

export async function readGlobalSent(cwd = process.cwd()) {
  const paths = globalLedgerPaths(cwd);
  await ensureTextFile(paths.sentEmails, GLOBAL_SENT_HEADER);
  return parseGlobalSent(await readFile(paths.sentEmails, "utf8"));
}

export async function appendSent(slug: string, record: SendRecord, cwd = process.cwd()) {
  await appendFile(
    campaignPaths(slug, cwd).sent,
    `${toCsvLine([
      record.rowId,
      record.rowNumber,
      record.email,
      record.at,
      record.messageId,
      record.subject,
    ])}\n`,
    "utf8",
  );
  await appendGlobalSent(slug, record, cwd);
}

export async function appendFailed(slug: string, record: FailedRecord, cwd = process.cwd()) {
  await appendFile(
    campaignPaths(slug, cwd).failed,
    `${toCsvLine([record.rowId, record.rowNumber, record.email, record.at, record.error])}\n`,
    "utf8",
  );
}

export async function appendDraft(slug: string, record: DraftRecord, cwd = process.cwd()) {
  const paths = campaignPaths(slug, cwd);
  await ensureTextFile(paths.drafts, DRAFTS_HEADER);
  await appendFile(
    paths.drafts,
    `${toCsvLine([
      record.rowId,
      record.rowNumber,
      record.email,
      record.at,
      record.draftId,
      record.subject,
    ])}\n`,
    "utf8",
  );
}

export async function appendEvent(
  slug: string,
  event: Record<string, unknown>,
  cwd = process.cwd(),
) {
  const paths = campaignPaths(slug, cwd);
  await mkdir(dirname(paths.events), { recursive: true });
  await appendFile(paths.events, `${JSON.stringify({ at: nowIso(), ...event })}\n`, "utf8");
}

export async function writeWorkerPid(slug: string, pid: number, cwd = process.cwd()) {
  await writeFile(campaignPaths(slug, cwd).workerPid, String(pid), "utf8");
}

async function writeJson(path: string, value: unknown) {
  await writeFile(path, `${JSON.stringify(value, null, 2)}\n`, "utf8");
}

async function readJson<T>(path: string) {
  return JSON.parse(await readFile(path, "utf8")) as T;
}

async function exists(path: string) {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

async function appendGlobalSent(slug: string, record: SendRecord, cwd: string) {
  const paths = globalLedgerPaths(cwd);
  await mkdir(paths.root, { recursive: true });
  await ensureTextFile(paths.sentEmails, GLOBAL_SENT_HEADER);
  await appendFile(
    paths.sentEmails,
    `${toTsvLine([
      record.email.trim().toLowerCase(),
      record.at,
      slug,
      record.rowId,
      record.rowNumber,
      record.messageId,
      record.subject,
    ])}\n`,
    "utf8",
  );
}

async function ensureTextFile(path: string, initialContent: string) {
  if (await exists(path)) {
    return;
  }

  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, initialContent, "utf8");
}

function toTsvLine(values: Array<string | number | null | undefined>) {
  return values
    .map((value) =>
      String(value ?? "")
        .replace(/\r?\n/g, " ")
        .replace(/\t/g, " ")
        .trim(),
    )
    .join("\t");
}

function parseGlobalSent(input: string): GlobalSendRecord[] {
  const rows = stripBom(input)
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => line.split("\t"));

  if (rows.length < 2) {
    return [];
  }

  const headers = rows[0];
  return rows.slice(1).map((row) => {
    const values: Record<string, string> = {};

    headers.forEach((header, index) => {
      values[header] = row[index] ?? "";
    });

    return {
      email: values.email ?? "",
      at: values.sent_at ?? "",
      campaign: values.campaign ?? "",
      rowId: values.row_id ?? "",
      rowNumber: Number(values.row_number ?? 0),
      messageId: values.message_id ?? "",
      subject: values.subject ?? "",
    };
  });
}
