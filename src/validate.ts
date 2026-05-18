import { invalidRowReasons } from "./csv.js";
import { campaignFingerprint, renderTemplate, validateTemplateTokens } from "./template.js";
import type { Campaign, RecipientRow } from "./types.js";

export const PROFESSOR_OUTREACH_SUBJECT = "High School Student + Stanford + Startup/Research";
export const PERSONAL_WEBSITE_URL = "https://aarohkandy.github.io/";

export function validateCampaign(campaign: Campaign) {
  const issues = [...campaign.recipients.issues];

  issues.push(
    ...validateTemplateTokens(
      campaign.recipients.columns,
      campaign.subjectTemplate,
      campaign.bodyTemplate,
    ),
  );

  issues.push(...validateCampaignConventions(campaign));

  return issues;
}

export function fingerprintCampaign(campaign: Campaign) {
  return campaignFingerprint({
    columns: campaign.recipients.columns,
    rows: campaign.recipients.rows.map((row) => row.fields),
    subjectTemplate: campaign.subjectTemplate,
    bodyTemplate: campaign.bodyTemplate,
  });
}

export function renderRecipient(campaign: Campaign, row: RecipientRow) {
  const subject = renderTemplate(campaign.subjectTemplate.trim(), row.fields);
  const body = renderTemplate(campaign.bodyTemplate.trimEnd(), row.fields);
  const missing = [...subject.missing, ...body.missing];

  if (missing.length > 0) {
    throw new Error(`Row ${row.rowNumber} is missing template values: ${missing.join(", ")}`);
  }

  return {
    subject: subject.rendered,
    body: body.rendered,
  };
}

export function selectRow(campaign: Campaign, rowNumber: number) {
  const row = campaign.recipients.rows.find((entry) => entry.rowNumber === rowNumber);

  if (!row) {
    throw new Error(`Row ${rowNumber} does not exist in recipients.csv.`);
  }

  const invalidReasons = invalidRowReasons(row);
  if (invalidReasons.length > 0) {
    throw new Error(`Row ${rowNumber} is invalid: ${invalidReasons.join(", ")}`);
  }

  return row;
}

function validateCampaignConventions(campaign: Campaign) {
  if (!isProfessorOutreachCampaign(campaign)) {
    return [];
  }

  const issues: string[] = [];
  if (campaign.subjectTemplate.trim() !== PROFESSOR_OUTREACH_SUBJECT) {
    issues.push(
      `Professor outreach subject must be "${PROFESSOR_OUTREACH_SUBJECT}".`,
    );
  }
  if (!campaign.bodyTemplate.includes(PERSONAL_WEBSITE_URL)) {
    issues.push(`Professor outreach body must include ${PERSONAL_WEBSITE_URL}.`);
  }

  return issues;
}

function isProfessorOutreachCampaign(campaign: Campaign) {
  return /professor/i.test(`${campaign.slug} ${campaign.config.name}`);
}
