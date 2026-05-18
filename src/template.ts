import { createHash } from "node:crypto";

const TOKEN_PATTERN = /{{\s*([a-zA-Z0-9_.-]+)\s*}}/g;

export function extractTokens(...templates: string[]) {
  const tokens = new Set<string>();

  for (const template of templates) {
    for (const match of template.matchAll(TOKEN_PATTERN)) {
      tokens.add(match[1]);
    }
  }

  return [...tokens];
}

export function validateTemplateTokens(columns: string[], ...templates: string[]) {
  const columnSet = new Set(columns);
  const issues: string[] = [];

  for (const token of extractTokens(...templates)) {
    if (!columnSet.has(token)) {
      issues.push(`Template uses "{{${token}}}" but recipients.csv has no "${token}" column.`);
    }
  }

  return issues;
}

export function renderTemplate(template: string, fields: Record<string, string>) {
  const missing = new Set<string>();
  const rendered = template.replace(TOKEN_PATTERN, (_, token: string) => {
    const value = fields[token];
    if (!value || value.trim().length === 0) {
      missing.add(token);
      return `{{${token}}}`;
    }

    return value;
  });

  return { rendered, missing: [...missing] };
}

export function campaignFingerprint(input: {
  columns: string[];
  rows: Array<Record<string, string>>;
  subjectTemplate: string;
  bodyTemplate: string;
}) {
  return createHash("sha256")
    .update(
      JSON.stringify({
        columns: input.columns,
        rows: input.rows,
        subjectTemplate: input.subjectTemplate,
        bodyTemplate: input.bodyTemplate,
      }),
    )
    .digest("hex");
}
