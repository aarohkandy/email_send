import assert from "node:assert/strict";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { campaignPaths, globalLedgerPaths } from "../src/paths.js";
import { buildPreflightReport } from "../src/preflight.js";
import { createCampaign, loadCampaign, saveState } from "../src/store.js";
import { fingerprintCampaign } from "../src/validate.js";

test("preflight reports global duplicate recipients before scheduling", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "relay-preflight-"));
  const created = await createReadyCampaign(cwd);
  await approveCampaign(created.slug, cwd);
  await mkdir(globalLedgerPaths(cwd).root, { recursive: true });
  await writeFile(
    globalLedgerPaths(cwd).sentEmails,
    [
      "email\tsent_at\tcampaign\trow_id\trow_number\tmessage_id\tsubject",
      "b@example.com\t2026-05-16T05:32:11.168Z\tolder-campaign\told-row\t1\told-message\tOld subject",
      "",
    ].join("\n"),
    "utf8",
  );

  const report = await buildPreflightReport({
    slug: created.slug,
    count: 2,
    schedule: {
      startDate: "2026-05-19",
      minBatch: 1,
      maxBatch: 2,
      minGap: "7m",
      maxGap: "12m",
      windowStart: "08:00",
      windowEnd: "17:00",
      skipWeekends: true,
      skipUsHolidays: false,
      spreadEvenly: false,
      pinRows: false,
      rotateSchools: false,
      schoolCooldown: 5,
      seed: "test-seed",
    },
    cwd,
    now: new Date(2026, 4, 18, 12, 0, 0),
  });

  assert.equal(report.ok, false);
  assert.equal(report.globalConflicts.length, 1);
  assert.equal(report.globalConflicts[0].email, "b@example.com");
  assert.equal(report.planned.length, 2);
  assert.match(report.issues.join("\n"), /global sent ledger/);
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
