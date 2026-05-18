import assert from "node:assert/strict";
import test from "node:test";

import { resolveSendDuration } from "../src/send-options.js";

test("--every converts a fixed gap into total send duration", () => {
  assert.equal(resolveSendDuration({ count: 100, every: "2m", over: "" }), "200m");
  assert.equal(resolveSendDuration({ count: 5, every: "120s", over: "" }), "10m");
});

test("send duration flags are mutually exclusive", () => {
  assert.throws(
    () => resolveSendDuration({ count: 100, every: "", over: "" }),
    /Missing --over or --every/,
  );
  assert.throws(
    () => resolveSendDuration({ count: 100, every: "2m", over: "60m" }),
    /either --over or --every/,
  );
});

