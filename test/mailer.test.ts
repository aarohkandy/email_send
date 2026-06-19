import assert from "node:assert/strict";
import test from "node:test";

import { htmlFromPlainText } from "../src/mailer.js";
import { buildDraftMime } from "../src/imap-drafts.js";

test("htmlFromPlainText turns bare URLs into clickable links", () => {
  const html = htmlFromPlainText(
    "Would you be open to a quick call this week? (https://cal.com/aaroh-kandhare-vem6pg/talk)",
  );

  assert.match(
    html,
    /<a href="https:\/\/cal\.com\/aaroh-kandhare-vem6pg\/talk"[^>]*>https:\/\/cal\.com\/aaroh-kandhare-vem6pg\/talk<\/a>/,
  );
  assert.match(html, /\?\s\(<a /);
});

test("buildDraftMime creates an unsent MIME message with an HTML link", async () => {
  const raw = await buildDraftMime("aarohkandy@gmail.com", {
    to: "prof@example.com",
    subject: "Hello",
    text: "Would you be open to a quick call this week? (https://cal.com/aaroh-kandhare-vem6pg/talk)",
    fromName: "Aaroh Kandhare",
    replyTo: "akandy@stanford.edu",
  });
  const mime = raw.toString("utf8");

  assert.match(mime, /X-Unsent: 1/i);
  assert.match(mime, /To: prof@example\.com/i);
  assert.match(mime, /text\/html/i);
  assert.match(mime, /https:\/\/cal\.com\/aaroh-kandhare-vem6pg\/talk/);
});
