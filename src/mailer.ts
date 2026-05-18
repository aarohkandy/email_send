import nodemailer from "nodemailer";

import type { ClassifiedMailError, Mailer } from "./types.js";

type SmtpErrorShape = {
  code?: string;
  command?: string;
  responseCode?: number;
  message?: string;
};

export function createGmailMailer(input: {
  user: string;
  appPassword: string;
}): Mailer {
  const transport = nodemailer.createTransport({
    host: "smtp.gmail.com",
    port: 465,
    secure: true,
    connectionTimeout: 15000,
    greetingTimeout: 15000,
    socketTimeout: 30000,
    auth: {
      user: input.user,
      pass: input.appPassword,
    },
  });

  return {
    async send(message) {
      const from = buildFromAddress(message.fromName, input.user);
      const info = await transport.sendMail({
        from,
        to: message.to,
        replyTo: message.replyTo.trim() || undefined,
        subject: message.subject,
        text: message.text,
        attachments: message.attachments?.map((path) => ({ path })),
      });

      return { messageId: info.messageId };
    },
  };
}

export function buildFromAddress(fromName: string, email: string) {
  const safeName = fromName.trim().replace(/"/g, "");
  return safeName ? `"${safeName}" <${email}>` : email;
}

export function classifyMailError(error: unknown): ClassifiedMailError {
  const smtpError = (error ?? {}) as SmtpErrorShape;
  const message = (smtpError.message ?? "SMTP failed").trim();
  const lowered = message.toLowerCase();

  if (
    smtpError.code &&
    ["EAUTH", "ECONNECTION", "ETIMEDOUT", "ESOCKET", "EPROTOCOL", "EDNS"].includes(
      smtpError.code,
    )
  ) {
    return { fatal: true, message };
  }

  if (
    smtpError.responseCode &&
    [421, 450, 451, 452, 454].includes(smtpError.responseCode)
  ) {
    return { fatal: true, message };
  }

  if (/(quota|limit|rate|throttl|defer|too many|suspicious|blocked|auth|credential)/i.test(lowered)) {
    return { fatal: true, message };
  }

  if (
    smtpError.responseCode &&
    [550, 551, 552, 553, 554].includes(smtpError.responseCode) &&
    /(recipient|mailbox|user unknown|not found|invalid|rcpt)/i.test(lowered)
  ) {
    return { fatal: false, message };
  }

  return { fatal: true, message };
}
