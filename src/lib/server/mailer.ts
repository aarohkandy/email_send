import nodemailer from "nodemailer";

import { extractTokens, getRowIssues, renderTemplate } from "@/lib/mail-merge";
import type { GmailDraft, ProjectRecord, RecipientView } from "@/types/campaign";

type SmtpErrorShape = {
  code?: string;
  responseCode?: number;
  message?: string;
};

export function createTransport(gmailEmail: string, appPassword: string) {
  return nodemailer.createTransport({
    host: "smtp.gmail.com",
    port: 465,
    secure: true,
    auth: {
      user: gmailEmail,
      pass: appPassword,
    },
  });
}

export function buildFromAddress(fromName: string, gmailEmail: string) {
  const safeName = fromName.trim().replace(/"/g, "");
  return safeName ? `"${safeName}" <${gmailEmail}>` : gmailEmail;
}

export function classifySmtpError(error: unknown) {
  const smtpError = (error ?? {}) as SmtpErrorShape;
  const message = (smtpError.message ?? "SMTP failed").trim();
  const lowered = message.toLowerCase();
  const fatalCodes = new Set(["EAUTH", "ECONNECTION", "ETIMEDOUT", "ESOCKET", "EPROTOCOL", "EDNS"]);

  if (smtpError.code && fatalCodes.has(smtpError.code)) {
    return {
      fatal: true,
      message,
    };
  }

  if (
    smtpError.responseCode &&
    [550, 551, 552, 553, 554].includes(smtpError.responseCode) &&
    /(recipient|mailbox|user unknown|not found|invalid|rcpt)/i.test(lowered)
  ) {
    return {
      fatal: false,
      message,
    };
  }

  return {
    fatal: true,
    message,
  };
}

export async function verifyDraft(draft: GmailDraft) {
  const transport = createTransport(draft.gmailEmail, draft.appPassword);
  await transport.verify();
  return transport;
}

export async function sendRecipientEmail({
  draft,
  project,
  recipient,
}: {
  draft: GmailDraft;
  project: ProjectRecord;
  recipient: RecipientView;
}) {
  const tokens = extractTokens(project.subject, project.body);
  const issues = getRowIssues(recipient, tokens);

  if (issues.length > 0) {
    return {
      ok: false as const,
      fatal: false,
      message: issues.join(", "),
    };
  }

  const renderedSubject = renderTemplate(project.subject, recipient.fields);
  const renderedBody = renderTemplate(project.body, recipient.fields);
  const missing = [...renderedSubject.missing, ...renderedBody.missing];

  if (missing.length > 0) {
    return {
      ok: false as const,
      fatal: false,
      message: `Missing ${missing.join(", ")}`,
    };
  }

  const transport = createTransport(draft.gmailEmail, draft.appPassword);
  const info = await transport.sendMail({
    from: buildFromAddress(draft.fromName || project.from_name, draft.gmailEmail),
    to: recipient.email,
    replyTo: draft.replyTo.trim() || project.reply_to || undefined,
    subject: renderedSubject.rendered,
    text: renderedBody.rendered,
  });

  return {
    ok: true as const,
    messageId: info.messageId,
  };
}
