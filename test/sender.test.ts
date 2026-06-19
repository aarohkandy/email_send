import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";

import { campaignPaths, globalLedgerPaths } from "../src/paths.js";
import { runSend } from "../src/sender.js";
import { createCampaign, loadCampaign, readSent, saveState } from "../src/store.js";
import { fingerprintCampaign } from "../src/validate.js";
import type { Mailer } from "../src/types.js";

test("send refuses unapproved campaigns", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "relay-unapproved-"));
  const created = await createReadyCampaign(cwd);
  const mailer = mockMailer();

  await assert.rejects(
    () =>
      runSend(
        {
          slug: created.slug,
          count: 1,
          over: "1m",
          daemon: false,
          daemonWorker: false,
          dryRun: false,
          cwd,
        },
        mailer,
      ),
    /not approved/,
  );
});

test("send records successful rows and never needs a browser", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "relay-send-"));
  const created = await createReadyCampaign(cwd);
  await approveCampaign(created.slug, cwd);

  const result = await runSend(
    {
      slug: created.slug,
      count: 1,
      over: "1m",
      daemon: false,
      daemonWorker: false,
      dryRun: false,
      cwd,
    },
    mockMailer(),
  );

  const sent = await readSent(created.slug, cwd);
  const globalSent = await readFile(globalLedgerPaths(cwd).sentEmails, "utf8");
  assert.ok("sent" in result);
  assert.equal(result.sent, 1);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].email, "a@example.com");
  assert.match(globalSent, /^email\tsent_at\tcampaign\trow_id\trow_number\tmessage_id\tsubject/m);
  assert.match(globalSent, /a@example\.com/);
  assert.match(globalSent, /ready-campaign/);
});

test("send refuses recipients already present in the global sent ledger", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "relay-global-stop-"));
  const created = await createReadyCampaign(cwd);
  await approveCampaign(created.slug, cwd);
  await mkdir(globalLedgerPaths(cwd).root, { recursive: true });
  await writeFile(
    globalLedgerPaths(cwd).sentEmails,
    [
      "email\tsent_at\tcampaign\trow_id\trow_number\tmessage_id\tsubject",
      "a@example.com\t2026-05-16T05:32:11.168Z\tolder-campaign\told-row\t1\told-message\tOld subject",
      "",
    ].join("\n"),
    "utf8",
  );
  let sendCalls = 0;

  await assert.rejects(
    () =>
      runSend(
        {
          slug: created.slug,
          count: 1,
          over: "1m",
          daemon: false,
          daemonWorker: false,
          dryRun: false,
          cwd,
        },
        {
          async send() {
            sendCalls += 1;
            return { messageId: "should-not-send" };
          },
        },
      ),
    /Global duplicate safety stop/,
  );

  const sent = await readSent(created.slug, cwd);
  assert.equal(sendCalls, 0);
  assert.equal(sent.length, 0);
});

test("fatal mailer errors pause campaign", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "relay-fatal-"));
  const created = await createReadyCampaign(cwd);
  await approveCampaign(created.slug, cwd);

  await assert.rejects(
    () =>
      runSend(
        {
          slug: created.slug,
          count: 1,
          over: "1m",
          daemon: false,
          daemonWorker: false,
          dryRun: false,
          cwd,
        },
        {
        async send() {
          const error = new Error("Invalid login");
            Object.assign(error, { code: "EAUTH" });
            throw error;
          },
        },
      ),
    /Campaign paused/,
  );

  const campaign = await loadCampaign(created.slug, cwd);
  assert.equal(campaign.state.paused, true);
  assert.match(campaign.state.pauseReason ?? "", /Invalid login/);
});

test("daemon send starts a background worker and completes dry run", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "relay-daemon-"));
  const created = await createReadyCampaign(cwd);
  await approveCampaign(created.slug, cwd);

  const result = await runSend(
    {
      slug: created.slug,
      count: 1,
      over: "1m",
      daemon: true,
      daemonWorker: false,
      dryRun: true,
      cwd,
    },
    mockMailer(),
  );

  assert.ok("pid" in result);
  assert.ok(result.pid > 0);

  const events = await waitForEvent(created.slug, cwd, "send_dry_run_finished");
  assert.match(events, /daemon_started/);
});

test("daemon send refuses paused campaigns before spawning a worker", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "relay-daemon-paused-"));
  const created = await createReadyCampaign(cwd);
  await approveCampaign(created.slug, cwd);
  const campaign = await loadCampaign(created.slug, cwd);
  await saveState(created.slug, {
    ...campaign.state,
    paused: true,
    pauseReason: "SMTP auth failed",
  }, cwd);

  await assert.rejects(
    () =>
      runSend(
        {
          slug: created.slug,
          count: 1,
          over: "1m",
          daemon: true,
          daemonWorker: false,
          dryRun: true,
          cwd,
        },
        mockMailer(),
      ),
    /Campaign is paused: SMTP auth failed/,
  );
});

async function createReadyCampaign(cwd: string) {
  const created = await createCampaign("Ready Campaign", cwd);
  const paths = campaignPaths(created.slug, cwd);
  await writeFile(
    paths.recipients,
    "email,name,personal_name\na@example.com,Aaroh,Aaroh\nb@example.com,Bina,Bina\n",
    "utf8",
  );
  await writeFile(paths.subject, "Hello {{personal_name}}\n", "utf8");
  await writeFile(paths.body, "Hi {{personal_name}},\n\nBest,\n{{name}}\n", "utf8");
  return created;
}

async function approveCampaign(slug: string, cwd: string) {
  const campaign = await loadCampaign(slug, cwd);
  const fingerprint = fingerprintCampaign(campaign);
  await saveState(slug, {
    ...campaign.state,
    approved: true,
    approvedAt: new Date().toISOString(),
    approvedFingerprint: fingerprint,
    lastTest: {
      at: new Date().toISOString(),
      row: 1,
      to: "test@example.com",
      messageId: "test",
      fingerprint,
    },
  }, cwd);
}

function mockMailer(): Mailer {
  return {
    async send(input) {
      assert.deepEqual(input.attachments ?? [], []);
      return { messageId: "mock-message-id" };
    },
  };
}

async function waitForEvent(slug: string, cwd: string, eventType: string) {
  const eventsPath = campaignPaths(slug, cwd).events;

  for (let attempt = 0; attempt < 50; attempt += 1) {
    try {
      const events = await readFile(eventsPath, "utf8");
      if (events.includes(eventType)) {
        return events;
      }
    } catch {
      // The worker creates the event log asynchronously.
    }

    await delay(100);
  }

  throw new Error(`Timed out waiting for ${eventType}.`);
}
