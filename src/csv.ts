import { createHash } from "node:crypto";

import type { DraftRecord, FailedRecord, ParsedCsv, RecipientRow, SendRecord } from "./types.js";

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
export const REQUIRED_COLUMNS = ["email", "name", "personal_name"];

export function parseCsv(input: string): ParsedCsv {
  const rawRows = parseDelimited(stripBom(input), detectDelimiter(stripBom(input)))
    .map((row) => row.map((cell) => cell.trim()))
    .filter((row) => row.some((cell) => cell.length > 0));

  if (rawRows.length === 0) {
    return { columns: [], rows: [], issues: ["CSV is empty."] };
  }

  const columns = rawRows[0];
  const issues: string[] = [];
  const seenHeaders = new Set<string>();

  columns.forEach((column, index) => {
    if (!column) {
      issues.push(`Header ${index + 1} is blank.`);
      return;
    }

    const normalized = column.toLowerCase();
    if (seenHeaders.has(normalized)) {
      issues.push(`Header "${column}" is duplicated.`);
    }
    seenHeaders.add(normalized);
  });

  for (const required of REQUIRED_COLUMNS) {
    if (!columns.includes(required)) {
      issues.push(`Missing required column "${required}".`);
    }
  }

  const rows: RecipientRow[] = rawRows.slice(1).map((cells, index) => {
    const fields: Record<string, string> = {};

    columns.forEach((column, columnIndex) => {
      fields[column] = cells[columnIndex] ?? "";
    });

    const email = fields.email ?? "";
    return {
      rowNumber: index + 1,
      rowId: buildRowId(fields),
      email,
      fields,
    };
  });

  const emails = new Set<string>();
  for (const row of rows) {
    const email = row.email.trim().toLowerCase();

    for (const required of REQUIRED_COLUMNS) {
      if (!(row.fields[required] ?? "").trim()) {
        issues.push(`Row ${row.rowNumber} is missing "${required}".`);
      }
    }

    if (email && !EMAIL_PATTERN.test(email)) {
      issues.push(`Row ${row.rowNumber} has an invalid email: ${row.email}`);
    }

    if (email && emails.has(email)) {
      issues.push(`Row ${row.rowNumber} duplicates email ${row.email}.`);
    }
    emails.add(email);
  }

  return { columns, rows, issues };
}

export function stripBom(value: string) {
  return value.charCodeAt(0) === 0xfeff ? value.slice(1) : value;
}

export function invalidRowReasons(row: RecipientRow) {
  const reasons: string[] = [];

  for (const required of REQUIRED_COLUMNS) {
    if (!(row.fields[required] ?? "").trim()) {
      reasons.push(`Missing ${required}`);
    }
  }

  if (!EMAIL_PATTERN.test(row.email.trim())) {
    reasons.push(`Invalid email`);
  }

  return reasons;
}

export function toCsvLine(values: Array<string | number | null | undefined>) {
  return values
    .map((value) => {
      const text = String(value ?? "");
      if (/[",\t\r\n]/.test(text)) {
        return `"${text.replace(/"/g, '""')}"`;
      }
      return text;
    })
    .join(",");
}

export function parseSentCsv(input: string) {
  return parseOutputRows(input).map((row): SendRecord => ({
    rowId: row.row_id ?? "",
    rowNumber: Number(row.row_number ?? 0),
    email: row.email ?? "",
    at: row.sent_at ?? "",
    messageId: row.message_id ?? "",
    subject: row.subject ?? "",
  }));
}

export function parseFailedCsv(input: string) {
  return parseOutputRows(input).map((row): FailedRecord => ({
    rowId: row.row_id ?? "",
    rowNumber: Number(row.row_number ?? 0),
    email: row.email ?? "",
    at: row.failed_at ?? "",
    error: row.error ?? "",
  }));
}

export function parseDraftCsv(input: string) {
  return parseOutputRows(input).map((row): DraftRecord => ({
    rowId: row.row_id ?? "",
    rowNumber: Number(row.row_number ?? 0),
    email: row.email ?? "",
    at: row.drafted_at ?? "",
    draftId: row.draft_id ?? "",
    subject: row.subject ?? "",
  }));
}

export function parseOutputRows(input: string) {
  const text = stripBom(input);
  const rows = parseDelimited(text, detectDelimiter(text))
    .map((row) => row.map((cell) => cell.trim()))
    .filter((row) => row.some((cell) => cell.length > 0));

  if (rows.length < 2) {
    return [];
  }

  const headers = rows[0];
  return rows.slice(1).map((row) => {
    const output: Record<string, string> = {};
    headers.forEach((header, index) => {
      output[header] = row[index] ?? "";
    });
    return output;
  });
}

function detectDelimiter(input: string) {
  const firstLine = stripBom(input).split(/\r?\n/, 1)[0] ?? "";
  return firstLine.includes("\t") ? "\t" : ",";
}

function parseDelimited(input: string, delimiter: "," | "\t") {
  const rows: string[][] = [];
  let cell = "";
  let row: string[] = [];
  let inQuotes = false;

  for (let index = 0; index < input.length; index += 1) {
    const char = input[index];
    const next = input[index + 1];

    if (char === '"') {
      if (inQuotes && next === '"') {
        cell += '"';
        index += 1;
      } else {
        inQuotes = !inQuotes;
      }
      continue;
    }

    if (char === delimiter && !inQuotes) {
      row.push(cell);
      cell = "";
      continue;
    }

    if ((char === "\n" || char === "\r") && !inQuotes) {
      if (char === "\r" && next === "\n") {
        index += 1;
      }

      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
      continue;
    }

    cell += char;
  }

  if (cell.length > 0 || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }

  return rows;
}

function buildRowId(fields: Record<string, string>) {
  const canonical = Object.keys(fields)
    .sort()
    .map((key) => `${key}:${fields[key]}`)
    .join("\n");

  return createHash("sha256").update(canonical).digest("hex").slice(0, 16);
}
