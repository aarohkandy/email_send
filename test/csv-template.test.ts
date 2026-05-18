import assert from "node:assert/strict";
import test from "node:test";

import { invalidRowReasons, parseCsv } from "../src/csv.js";
import { renderTemplate, validateTemplateTokens } from "../src/template.js";

test("parses quoted CSV cells and reports invalid rows", () => {
  const parsed = parseCsv(
    [
      "email,name,personal_name,company",
      '"a@example.com","Aaroh, K","Aaroh","Stanford"',
      "bad-email,Someone,Sam,Example",
      ",No Email,Nora,Example",
      "",
    ].join("\n"),
  );

  assert.deepEqual(parsed.columns, ["email", "name", "personal_name", "company"]);
  assert.equal(parsed.rows.length, 3);
  assert.equal(parsed.rows[0].fields.name, "Aaroh, K");
  assert.deepEqual(invalidRowReasons(parsed.rows[1]), ["Invalid email"]);
  assert.deepEqual(invalidRowReasons(parsed.rows[2]), ["Missing email", "Invalid email"]);
});

test("validates and renders template variables", () => {
  const columns = ["email", "name", "personal_name", "company"];
  assert.deepEqual(validateTemplateTokens(columns, "Hi {{personal_name}} at {{company}}"), []);
  assert.deepEqual(validateTemplateTokens(columns, "Hi {{first_name}}"), [
    'Template uses "{{first_name}}" but recipients.csv has no "first_name" column.',
  ]);

  const rendered = renderTemplate("Hi {{personal_name}}, meet {{company}}.", {
    personal_name: "Aaroh",
    company: "Stanford",
  });

  assert.equal(rendered.rendered, "Hi Aaroh, meet Stanford.");
  assert.deepEqual(rendered.missing, []);
});

test("parses spreadsheet tab paste", () => {
  const parsed = parseCsv(
    [
      "email\tname\tpersonal_name\tspecific_work",
      "prof@example.com\tAaroh Kandhare\tProfessor\tRobotics Paper",
      "other@example.com\tAaroh Kandhare\tDr. Example\tVision System",
    ].join("\n"),
  );

  assert.deepEqual(parsed.issues, []);
  assert.deepEqual(parsed.columns, ["email", "name", "personal_name", "specific_work"]);
  assert.equal(parsed.rows[0].fields.specific_work, "Robotics Paper");
  assert.equal(parsed.rows[1].email, "other@example.com");
});
