import assert from "node:assert/strict";
import test from "node:test";

import { rotateRowsBySchool, schoolDomain } from "../src/recipient-order.js";
import type { RecipientRow } from "../src/types.js";

test("schoolDomain normalizes edu subdomains to the university domain", () => {
  assert.equal(schoolDomain("prof@eecs.berkeley.edu"), "berkeley.edu");
  assert.equal(schoolDomain("prof@cs.cmu.edu"), "cmu.edu");
  assert.equal(schoolDomain("person@lab.example.org"), "example.org");
});

test("rotateRowsBySchool avoids adjacent repeats and honors cooldown when possible", () => {
  const rows = [
    ...Array.from({ length: 8 }, (_, index) => row(index + 1, `b${index}@eecs.berkeley.edu`)),
    ...Array.from({ length: 8 }, (_, index) => row(index + 20, `m${index}@mit.edu`)),
    ...Array.from({ length: 8 }, (_, index) => row(index + 40, `c${index}@caltech.edu`)),
    ...Array.from({ length: 8 }, (_, index) => row(index + 60, `p${index}@princeton.edu`)),
    ...Array.from({ length: 8 }, (_, index) => row(index + 80, `h${index}@seas.harvard.edu`)),
    ...Array.from({ length: 8 }, (_, index) => row(index + 100, `g${index}@gatech.edu`)),
  ];

  const rotated = rotateRowsBySchool({
    rows,
    seed: "rotation-test",
    cooldown: 5,
  });
  const domains = rotated.map((entry) => schoolDomain(entry.email));

  assert.equal(rotated.length, rows.length);
  assert.equal(new Set(rotated.map((entry) => entry.rowNumber)).size, rows.length);

  for (let index = 1; index < domains.length; index += 1) {
    assert.notEqual(domains[index], domains[index - 1]);
  }
  for (let index = 0; index < domains.length; index += 1) {
    for (let recent = Math.max(0, index - 5); recent < index; recent += 1) {
      assert.notEqual(domains[index], domains[recent]);
    }
  }
});

function row(rowNumber: number, email: string): RecipientRow {
  return {
    rowNumber,
    rowId: `row-${rowNumber}`,
    email,
    fields: { personal_name: `Person ${rowNumber}` },
  };
}
