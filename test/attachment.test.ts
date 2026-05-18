import assert from "node:assert/strict";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { campaignPaths } from "../src/paths.js";
import { createCampaign } from "../src/store.js";

test("new campaign config includes attachment list", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "relay-attachment-"));
  const created = await createCampaign("Attachment Campaign", cwd);
  const config = JSON.parse(await readFile(campaignPaths(created.slug, cwd).config, "utf8"));

  assert.deepEqual(config.attachments, []);
});
