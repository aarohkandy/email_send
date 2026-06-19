export type CampaignConfig = {
  version: 1;
  name: string;
  slug: string;
  createdAt: string;
  fromName: string;
  replyTo: string;
  attachments: string[];
  schedule: {
    maxPerHour: number;
    maxPerDay: number;
  };
};

export type CampaignState = {
  version: 1;
  approved: boolean;
  approvedAt: string | null;
  approvedFingerprint: string | null;
  lastTest: {
    at: string;
    row: number;
    to: string;
    messageId: string;
    fingerprint: string;
  } | null;
  paused: boolean;
  pauseReason: string | null;
  lastRunAt: string | null;
};

export type RecipientRow = {
  rowNumber: number;
  rowId: string;
  email: string;
  fields: Record<string, string>;
};

export type ParsedCsv = {
  columns: string[];
  rows: RecipientRow[];
  issues: string[];
};

export type Campaign = {
  rootDir: string;
  dir: string;
  slug: string;
  config: CampaignConfig;
  state: CampaignState;
  subjectTemplate: string;
  bodyTemplate: string;
  recipients: ParsedCsv;
};

export type SendRecord = {
  rowId: string;
  rowNumber: number;
  email: string;
  at: string;
  messageId: string;
  subject: string;
};

export type GlobalSendRecord = {
  email: string;
  at: string;
  campaign: string;
  rowId: string;
  rowNumber: number;
  messageId: string;
  subject: string;
};

export type FailedRecord = {
  rowId: string;
  rowNumber: number;
  email: string;
  at: string;
  error: string;
};

export type DraftRecord = {
  rowId: string;
  rowNumber: number;
  email: string;
  at: string;
  draftId: string;
  subject: string;
};

export type SendResult = {
  messageId: string;
};

export type Mailer = {
  send(input: {
    to: string;
    subject: string;
    text: string;
    html?: string;
    fromName: string;
    replyTo: string;
    attachments?: string[];
  }): Promise<SendResult>;
};

export type ClassifiedMailError = {
  fatal: boolean;
  message: string;
};
