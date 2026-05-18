import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

export type GmailEnv = {
  user: string;
  appPassword: string;
  testEmail: string;
};

export const ALLOWED_GMAIL_USER = "aarohkandy@gmail.com";

export function loadEnvFiles(cwd = process.cwd()) {
  loadEnvFile(resolve(cwd, ".env"));
  loadEnvFile(resolve(cwd, ".env.local"));
}

export function readGmailEnv(): GmailEnv {
  const user = process.env.GMAIL_USER?.trim() ?? "";
  const appPassword = (process.env.GMAIL_APP_PASSWORD ?? "").replace(/\s+/g, "");
  const testEmail = process.env.TEST_EMAIL?.trim() ?? "";

  if (!user) {
    throw new Error("Missing GMAIL_USER in .env.local.");
  }
  if (user.toLowerCase() !== ALLOWED_GMAIL_USER) {
    throw new Error(`Refusing to use Gmail account ${user}. Only ${ALLOWED_GMAIL_USER} is allowed.`);
  }
  if (!appPassword) {
    throw new Error("Missing GMAIL_APP_PASSWORD in .env.local.");
  }
  if (testEmail && testEmail.toLowerCase() !== ALLOWED_GMAIL_USER) {
    throw new Error(`Refusing to use TEST_EMAIL ${testEmail}. Only ${ALLOWED_GMAIL_USER} is allowed.`);
  }

  return { user, appPassword, testEmail };
}

function loadEnvFile(path: string) {
  if (!existsSync(path)) {
    return;
  }

  const content = readFileSync(path, "utf8");

  for (const line of content.split(/\r?\n/)) {
    const trimmed = line.trim();

    if (!trimmed || trimmed.startsWith("#")) {
      continue;
    }

    const separator = trimmed.indexOf("=");
    if (separator === -1) {
      continue;
    }

    const key = trimmed.slice(0, separator).trim();
    let value = trimmed.slice(separator + 1).trim();

    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }

    if (!process.env[key]) {
      process.env[key] = value;
    }
  }
}
