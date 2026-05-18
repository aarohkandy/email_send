import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { campaignPaths } from "../src/paths.js";
import { createCampaign, loadCampaign } from "../src/store.js";
import { fingerprintCampaign, validateCampaign } from "../src/validate.js";

test("creates campaign folder structure", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "relay-store-"));
  const created = await createCampaign("My Campaign", cwd);
  const paths = campaignPaths(created.slug, cwd);

  assert.equal(created.slug, "my-campaign");
  assert.match(await readFile(paths.recipients, "utf8"), /^email,name,personal_name/);
  assert.match(await readFile(paths.sent, "utf8"), /^row_id,row_number,email/);
  assert.match(await readFile(paths.failed, "utf8"), /^row_id,row_number,email/);
});

test("validation catches missing template variables", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "relay-validate-"));
  const created = await createCampaign("Bad Template", cwd);
  const paths = campaignPaths(created.slug, cwd);

  await writeFile(paths.recipients, "email,name,personal_name\nx@example.com,Xavier,X\n", "utf8");
  await writeFile(paths.subject, "Hello {{missing_column}}\n", "utf8");

  const campaign = await loadCampaign(created.slug, cwd);
  assert.deepEqual(validateCampaign(campaign), [
    'Template uses "{{missing_column}}" but recipients.csv has no "missing_column" column.',
  ]);
});

test("campaign fingerprint changes when recipient content changes", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "relay-fingerprint-"));
  const created = await createCampaign("Fingerprint Campaign", cwd);
  const paths = campaignPaths(created.slug, cwd);

  await writeFile(
    paths.recipients,
    "email,name,personal_name,specific_work\na@example.com,Aaroh,Aaroh,Robotics\n",
    "utf8",
  );
  const before = fingerprintCampaign(await loadCampaign(created.slug, cwd));

  await writeFile(
    paths.recipients,
    "email,name,personal_name,specific_work\na@example.com,Aaroh,Aaroh,Hydrogels\n",
    "utf8",
  );
  const after = fingerprintCampaign(await loadCampaign(created.slug, cwd));

  assert.notEqual(after, before);
});
