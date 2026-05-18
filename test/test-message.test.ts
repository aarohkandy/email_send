import assert from "node:assert/strict";
import test from "node:test";

import { buildTestMessage } from "../src/test-message.js";

test("test sends use a separate subject and body note", () => {
  const message = buildTestMessage({
    rowNumber: 3,
    originalTo: "prof@example.edu",
    subject: "Research internship inquiry",
    body: "Hello Professor Example,",
  });

  assert.equal(message.subject, "[TEST row 3] Research internship inquiry");
  assert.match(message.body, /^TEST SEND ONLY\nOriginal recipient: prof@example\.edu\n\n/);
  assert.match(message.body, /Hello Professor Example,/);
});
