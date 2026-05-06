import type { Database } from "@/lib/supabase/database.types";

export type PlanTier = Database["public"]["Tables"]["profiles"]["Row"]["plan"];
export type ProjectRecord = Database["public"]["Tables"]["projects"]["Row"];
export type RecipientRecord = Database["public"]["Tables"]["project_recipients"]["Row"];
export type RecipientStatus = RecipientRecord["status"];
export type RecipientFields = Record<string, string>;

export type RecipientView = Omit<RecipientRecord, "fields"> & {
  fields: RecipientFields;
};

export type ProjectSummary = {
  id: string;
  name: string;
  total: number;
  sent: number;
  pending: number;
  failed: number;
  updatedAt: string;
};

export type ProjectWorkspaceData = {
  plan: PlanTier;
  userId: string;
  userEmail: string;
  project: ProjectRecord;
  recipients: RecipientView[];
};

export type ParsedSpreadsheet = {
  columns: string[];
  rows: Array<{
    email: string;
    fields: RecipientFields;
  }>;
  issues: string[];
};

export type ProjectDraft = {
  name: string;
  subject: string;
  body: string;
  columns: string[];
  fromName: string;
  replyTo: string;
  minGapSeconds: number;
};

export type GmailDraft = {
  gmailEmail: string;
  appPassword: string;
  fromName: string;
  replyTo: string;
};

export type SendTestResponse = {
  ok: boolean;
  fatal: boolean;
  message: string;
};

export type SendStepResponse = {
  ok: boolean;
  fatal: boolean;
  recipientId: string;
  message: string;
  messageId?: string;
  sentAt?: string;
};
