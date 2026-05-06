import type {
  ParsedSpreadsheet,
  ProjectDraft,
  ProjectRecord,
  ProjectSummary,
  RecipientFields,
  RecipientView,
} from "@/types/campaign";

const TOKEN_PATTERN = /{{\s*([a-zA-Z0-9_.-]+)\s*}}/g;

export const FREE_PROJECT_LIMIT = 3;
export const FREE_EMAIL_LIMIT_PER_PROJECT = 50;
export const DEFAULT_COLUMNS = ["email", "name", "custom_line", "sender_name"];

export type ColumnSchema = {
  ordered: string[];
  active: string[];
  stale: string[];
};

export function buildProjectDraft(name = "Untitled project"): ProjectDraft {
  return {
    name,
    subject: "{{name}}",
    body: ["Hi {{name}},", "", "{{custom_line}}", "", "Best,", "{{sender_name}}"].join("\n"),
    columns: DEFAULT_COLUMNS,
    fromName: "",
    replyTo: "",
    minGapSeconds: 30,
  };
}

export function extractTokens(subject: string, body: string) {
  const tokens = new Set<string>();

  for (const content of [subject, body]) {
    for (const match of content.matchAll(TOKEN_PATTERN)) {
      tokens.add(match[1]);
    }
  }

  return [...tokens];
}

export function buildColumnSchema(
  subject: string,
  body: string,
  existingColumns: string[] = DEFAULT_COLUMNS,
): ColumnSchema {
  const active = extractTokens(subject, body).filter(
    (token, index, tokens) => token !== "email" && tokens.indexOf(token) === index,
  );
  const ordered: string[] = [];
  const seen = new Set<string>();

  function addColumn(column: string) {
    if (!column || seen.has(column)) {
      return;
    }

    ordered.push(column);
    seen.add(column);
  }

  addColumn("email");
  existingColumns.forEach(addColumn);
  active.forEach(addColumn);

  const activeSet = new Set<string>(["email", ...active]);

  return {
    ordered,
    active: ["email", ...active],
    stale: ordered.filter((column) => !activeSet.has(column)),
  };
}

export function buildFieldMap(columns: string[], source?: RecipientFields) {
  const fields: RecipientFields = {};

  columns.forEach((column) => {
    fields[column] = source?.[column] ?? "";
  });

  if (!("email" in fields)) {
    fields.email = source?.email ?? "";
  }

  return fields;
}

export function renderTemplate(template: string, fields: RecipientFields) {
  const missing = new Set<string>();
  const rendered = template.replace(TOKEN_PATTERN, (_, key: string) => {
    const value = fields[key];
    if (!value || value.trim().length === 0) {
      missing.add(key);
      return `{{${key}}}`;
    }

    return value;
  });

  return {
    rendered,
    missing: [...missing],
  };
}

export function isValidEmail(value: string) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim());
}

export function getRowIssues(row: RecipientView, tokens: string[]) {
  const issues: string[] = [];

  if (!row.email.trim()) {
    issues.push("Missing email");
  } else if (!isValidEmail(row.email)) {
    issues.push("Bad email");
  }

  for (const token of tokens) {
    const value = row.fields[token];
    if (!value || value.trim().length === 0) {
      issues.push(`Missing ${token}`);
    }
  }

  return issues;
}

function parseDelimited(input: string, delimiter: string) {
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

export function parseSpreadsheet(input: string): ParsedSpreadsheet {
  const trimmed = input.trim();

  if (!trimmed) {
    return {
      columns: [],
      rows: [],
      issues: ["Paste rows"],
    };
  }

  const firstLine = trimmed.split(/\r?\n/, 1)[0] ?? "";
  const delimiter = firstLine.includes("\t") ? "\t" : ",";
  const rawRows = parseDelimited(trimmed, delimiter)
    .map((row) => row.map((cell) => cell.trim()))
    .filter((row) => row.some((cell) => cell.length > 0));

  if (rawRows.length < 2) {
    return {
      columns: [],
      rows: [],
      issues: ["Need header + rows"],
    };
  }

  const columns = rawRows[0].map((value) => value.trim());
  const issues: string[] = [];
  const seen = new Set<string>();

  columns.forEach((column, index) => {
    if (!column) {
      issues.push(`Blank col ${index + 1}`);
      return;
    }

    const lowered = column.toLowerCase();
    if (seen.has(lowered)) {
      issues.push(`Duplicate ${column}`);
      return;
    }

    seen.add(lowered);
  });

  const emailColumn = columns.find((column) => column.toLowerCase() === "email");
  if (!emailColumn) {
    issues.push("Need email col");
  }

  const rows = rawRows.slice(1).map((cells) => {
    const fields: RecipientFields = {};

    columns.forEach((column, index) => {
      fields[column] = cells[index] ?? "";
    });

    return {
      email: emailColumn ? fields[emailColumn] ?? "" : "",
      fields,
    };
  });

  return {
    columns,
    rows,
    issues,
  };
}

export function normalizeFields(fields: unknown, columns: string[]) {
  const source =
    fields && typeof fields === "object" ? (fields as Record<string, unknown>) : {};
  const normalized: RecipientFields = {};

  for (const column of columns) {
    normalized[column] = typeof source[column] === "string" ? source[column] : "";
  }

  if (!("email" in normalized)) {
    normalized.email = typeof source.email === "string" ? source.email : "";
  }

  return normalized;
}

export function toRecipientView(
  row: {
    id: string;
    project_id: string;
    email: string;
    fields: unknown;
    status: RecipientView["status"];
    error: string | null;
    message_id: string | null;
    sent_at: string | null;
    created_at: string;
    updated_at: string;
  },
  columns: string[],
): RecipientView {
  return {
    ...row,
    fields: normalizeFields(row.fields, columns),
  };
}

export function sortRecipients(rows: RecipientView[]) {
  return [...rows].sort((left, right) => {
    if (left.status === "sent" && right.status !== "sent") {
      return -1;
    }

    if (left.status !== "sent" && right.status === "sent") {
      return 1;
    }

    if (left.status === "sent" && right.status === "sent") {
      return (
        new Date(right.sent_at ?? right.updated_at).getTime() -
        new Date(left.sent_at ?? left.updated_at).getTime()
      );
    }

    return new Date(left.created_at).getTime() - new Date(right.created_at).getTime();
  });
}

export function buildProjectSummary(project: ProjectRecord, recipients: RecipientView[]): ProjectSummary {
  const sent = recipients.filter((row) => row.status === "sent").length;
  const failed = recipients.filter((row) => row.status === "failed").length;
  const pending = recipients.filter((row) => row.status !== "sent").length;

  return {
    id: project.id,
    name: project.name,
    total: recipients.length,
    sent,
    pending,
    failed,
    updatedAt: project.updated_at,
  };
}

export function formatShortTime(value: string | null | undefined) {
  if (!value) {
    return "--";
  }

  return new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  }).format(new Date(value));
}
