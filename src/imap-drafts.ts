import { Buffer } from "node:buffer";
import { once } from "node:events";
import { connect, type TLSSocket } from "node:tls";

import MailComposer from "nodemailer/lib/mail-composer/index.js";

import { buildFromAddress, htmlFromPlainText } from "./mailer.js";

type LineWaiter = {
  resolve: (line: string) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
};

type ImapCredentials = {
  user: string;
  appPassword: string;
};

export type DraftMessage = {
  to: string;
  subject: string;
  text: string;
  fromName: string;
  replyTo: string;
  attachments?: string[];
};

export type GmailDraftResult = {
  draftId: string;
  mailbox: string;
};

export type GmailDraftDeleteResult = {
  requested: number;
  deleted: number;
  mailbox: string;
};

export async function createGmailDrafts(
  credentials: ImapCredentials,
  messages: DraftMessage[],
  onDraft?: (result: GmailDraftResult, index: number) => Promise<void>,
) {
  const client = await ImapClient.connect(credentials);

  try {
    const mailbox = await client.findDraftsMailbox();
    const results: GmailDraftResult[] = [];

    for (const message of messages) {
      const raw = await buildDraftMime(credentials.user, message);
      const response = await client.appendDraft(mailbox, raw);
      const result = {
        draftId: parseAppendUid(response) || `imap-append-${results.length + 1}`,
        mailbox,
      };
      results.push(result);
      await onDraft?.(result, results.length - 1);
    }

    return results;
  } finally {
    await client.logout();
  }
}

export async function deleteGmailDrafts(credentials: ImapCredentials, draftUids: string[]) {
  const uids = [...new Set(draftUids.map((uid) => uid.trim()).filter(Boolean))];
  const invalid = uids.filter((uid) => !/^\d+$/.test(uid));
  if (invalid.length > 0) {
    throw new Error(`Refusing to delete drafts with non-IMAP UID values: ${invalid.join(", ")}`);
  }

  if (uids.length === 0) {
    return {
      requested: 0,
      deleted: 0,
      mailbox: "",
    };
  }

  const client = await ImapClient.connect(credentials);
  try {
    const mailbox = await client.findDraftsMailbox();
    await client.selectMailbox(mailbox);
    const deleted = await client.deleteDraftUids(uids);
    return {
      requested: uids.length,
      deleted,
      mailbox,
    };
  } finally {
    await client.logout();
  }
}

export async function buildDraftMime(fromEmail: string, message: DraftMessage) {
  const composer = new MailComposer({
    from: buildFromAddress(message.fromName, fromEmail),
    to: message.to,
    replyTo: message.replyTo.trim() || undefined,
    subject: message.subject,
    text: message.text,
    html: htmlFromPlainText(message.text),
    headers: {
      "X-Unsent": "1",
    },
    attachments: message.attachments?.map((path) => ({ path })),
  });

  return composer.compile().build() as Promise<Buffer>;
}

class ImapClient {
  private socket: TLSSocket;
  private tagCounter = 1;
  private buffer = "";
  private lines: string[] = [];
  private waiters: LineWaiter[] = [];
  private socketError: Error | null = null;

  private constructor(socket: TLSSocket) {
    this.socket = socket;
    this.socket.setEncoding("utf8");
    this.socket.on("data", (chunk: string) => this.onData(chunk));
    this.socket.on("error", (error: Error) => this.onError(error));
  }

  static async connect(credentials: ImapCredentials) {
    const socket = connect({
      host: "imap.gmail.com",
      port: 993,
      servername: "imap.gmail.com",
    });

    await once(socket, "secureConnect");
    const client = new ImapClient(socket);
    const greeting = await client.readLine();
    if (!/^\* OK/i.test(greeting)) {
      throw new Error(`Unexpected IMAP greeting: ${greeting}`);
    }

    await client.command(`LOGIN ${quoteImap(credentials.user)} ${quoteImap(credentials.appPassword)}`);
    return client;
  }

  async findDraftsMailbox() {
    const lines = await this.command('LIST "" "*"');
    const draftLine = lines.find((line) => /\\Drafts\b/i.test(line));

    if (!draftLine) {
      return "[Gmail]/Drafts";
    }

    return parseMailboxName(draftLine) || "[Gmail]/Drafts";
  }

  async appendDraft(mailbox: string, raw: Buffer) {
    const tag = this.nextTag();
    this.socket.write(`${tag} APPEND ${quoteImap(mailbox)} (\\Draft) {${raw.length}}\r\n`);

    const continuation = await this.readLine();
    if (!continuation.startsWith("+")) {
      throw new Error(`IMAP APPEND rejected literal: ${continuation}`);
    }

    this.socket.write(raw);
    this.socket.write("\r\n");
    return this.readTagged(tag);
  }

  async selectMailbox(mailbox: string) {
    await this.command(`SELECT ${quoteImap(mailbox)}`);
  }

  async deleteDraftUids(uids: string[]) {
    const batches = chunk(uids, 100);
    let deleted = 0;

    for (const batch of batches) {
      await this.command(`UID STORE ${batch.join(",")} +FLAGS.SILENT (\\Deleted)`);
      deleted += batch.length;
    }

    await this.command("EXPUNGE");
    return deleted;
  }

  async logout() {
    if (this.socket.destroyed) {
      return;
    }

    try {
      await this.command("LOGOUT");
    } catch (error) {
      if (!isConnectionCloseError(error)) {
        throw error;
      }
    } finally {
      this.socket.end();
    }
  }

  private async command(command: string) {
    const tag = this.nextTag();
    this.socket.write(`${tag} ${command}\r\n`);
    return this.readTagged(tag);
  }

  private async readTagged(tag: string) {
    const lines: string[] = [];

    while (true) {
      const line = await this.readLine();
      lines.push(line);

      if (line.startsWith(`${tag} `)) {
        if (!new RegExp(`^${tag} OK`, "i").test(line)) {
          throw new Error(`IMAP command failed: ${line}`);
        }
        return lines;
      }
    }
  }

  private nextTag() {
    const tag = `A${String(this.tagCounter).padStart(4, "0")}`;
    this.tagCounter += 1;
    return tag;
  }

  private readLine(timeoutMs = 30000) {
    if (this.lines.length > 0) {
      return Promise.resolve(this.lines.shift() ?? "");
    }

    if (this.socketError) {
      return Promise.reject(this.socketError);
    }

    return new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiters = this.waiters.filter((waiter) => waiter.resolve !== done);
        reject(new Error("Timed out waiting for IMAP response."));
      }, timeoutMs);
      const done = (line: string) => {
        clearTimeout(timer);
        resolve(line);
      };
      this.waiters.push({ resolve: done, reject, timer });
    });
  }

  private onData(chunk: string) {
    this.buffer += chunk;

    while (true) {
      const index = this.buffer.indexOf("\r\n");
      if (index === -1) {
        return;
      }

      const line = this.buffer.slice(0, index);
      this.buffer = this.buffer.slice(index + 2);
      const waiter = this.waiters.shift();
      if (waiter) {
        clearTimeout(waiter.timer);
        waiter.resolve(line);
      } else {
        this.lines.push(line);
      }
    }
  }

  private onError(error: Error) {
    this.socketError = error;
    const waiters = this.waiters.splice(0);
    for (const waiter of waiters) {
      clearTimeout(waiter.timer);
      waiter.reject(error);
    }
  }
}

function quoteImap(value: string) {
  return `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

function parseMailboxName(line: string) {
  const quoted = [...line.matchAll(/"((?:\\"|[^"])*)"/g)].map((match) =>
    match[1].replace(/\\"/g, '"').replace(/\\\\/g, "\\"),
  );
  return quoted.at(-1) ?? "";
}

function parseAppendUid(lines: string[]) {
  const joined = lines.join("\n");
  const match = /\[APPENDUID\s+\d+\s+(\d+)]/i.exec(joined);
  return match?.[1] ?? "";
}

function isConnectionCloseError(error: unknown) {
  if (!(error instanceof Error)) {
    return false;
  }

  const code = (error as NodeJS.ErrnoException).code;
  return code === "ECONNRESET" || code === "EPIPE" || code === "ERR_STREAM_DESTROYED";
}

function chunk<T>(values: T[], size: number) {
  const output: T[][] = [];
  for (let index = 0; index < values.length; index += size) {
    output.push(values.slice(index, index + size));
  }
  return output;
}
