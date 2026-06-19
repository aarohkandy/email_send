import assert from "node:assert/strict";
import test from "node:test";

import {
  buildCloudQueue,
  buildFastSheetPlan,
  countMissingDraftsForRows,
  buildSingleDayPlan,
  interleaveRowsBySchool,
  parseCloudSheetQueueCsv,
  schoolDomain,
} from "../src/cloud-queue.js";
import type { Campaign, GlobalSendRecord, RecipientRow } from "../src/types.js";

test("buildCloudQueue renders recipients into queued cloud messages", () => {
  const campaign = fakeCampaign();
  const rows = campaign.recipients.rows;
  const planned = [
    { batchNumber: 1, sendNumber: 1, runAt: new Date("2026-05-22T22:00:00.000Z") },
  ];

  const queue = buildCloudQueue({
    campaign,
    rows,
    planned,
    fingerprint: "abc123",
    driveAttachmentIds: ["drive-file-id"],
    sendMode: "draft",
  });

  assert.equal(queue.version, 1);
  assert.equal(queue.campaign, "demo");
  assert.equal(queue.messages.length, 1);
  assert.equal(queue.messages[0].to, "prof@example.com");
  assert.equal(queue.messages[0].subject, "Hello Hart");
  assert.match(queue.messages[0].body, /work on ocean prediction/);
  assert.deepEqual(queue.messages[0].driveAttachmentIds, ["drive-file-id"]);
  assert.equal(queue.messages[0].sendMode, "draft");
});

test("buildSingleDayPlan creates fixed cloud send spacing from the requested start time", () => {
  const planned = buildSingleDayPlan({
    count: 3,
    startDate: "2026-05-22",
    at: "15:00",
    every: "10m",
    now: new Date(2026, 4, 21, 12, 0, 0),
  });

  assert.equal(planned.length, 3);
  assert.equal(planned[0].runAt.getHours(), 15);
  assert.equal(planned[0].runAt.getMinutes(), 0);
  assert.equal(planned[1].runAt.getTime() - planned[0].runAt.getTime(), 10 * 60 * 1000);
  assert.equal(planned[2].runAt.getTime() - planned[1].runAt.getTime(), 10 * 60 * 1000);
});

test("parseCloudSheetQueueCsv reads sent rows exported from the Apps Script sheet", () => {
  const rows = parseCloudSheetQueueCsv(
    [
      "id,campaign,rowId,rowNumber,to,subject,status,sentAt",
      "demo:row-1,demo,row-1,1,prof@example.com,Hello,sent,2026-05-22T16:00:00.000Z",
    ].join("\n"),
  );

  assert.equal(rows.length, 1);
  assert.equal(rows[0].campaign, "demo");
  assert.equal(rows[0].rowId, "row-1");
  assert.equal(rows[0].email, "prof@example.com");
  assert.equal(rows[0].status, "sent");
});

test("buildFastSheetPlan excludes Stanford and unsafe rows", () => {
  const campaign = fakeFastCampaign([
    row(1, "ada@mit.edu"),
    row(2, "grace@stanford.edu"),
    row(3, "sent@mit.edu"),
    row(4, "failed@mit.edu"),
    row(5, "global@mit.edu"),
    row(6, "ada@mit.edu"),
  ]);
  const result = buildFastSheetPlan({
    campaign,
    sent: [{ rowId: campaign.recipients.rows[2].rowId, rowNumber: 3, email: "sent@mit.edu", at: "", messageId: "", subject: "" }],
    failed: [{ rowId: campaign.recipients.rows[3].rowId, rowNumber: 4, email: "failed@mit.edu", at: "", error: "failed" }],
    globalSent: [globalSent("global@mit.edu")],
    fingerprint: "abc123",
    startDate: "2026-06-01",
  });

  assert.equal(result.selectedCount, 1);
  assert.equal(result.queue.messages[0].to, "ada@mit.edu");
  assert.equal(result.excludedCounts.excluded_domain, 1);
  assert.equal(result.excludedCounts.sent, 1);
  assert.equal(result.excludedCounts.failed, 1);
  assert.equal(result.excludedCounts.global_sent, 1);
  assert.equal(result.excludedCounts.duplicate, 1);
});

test("buildFastSheetPlan daily volume sequence totals selected recipients", () => {
  const campaign = fakeFastCampaign(Array.from({ length: 260 }, (_, index) => row(index + 1, `p${index}@mit.edu`)));
  const result = buildFastSheetPlan({
    campaign,
    sent: [],
    failed: [],
    globalSent: [],
    fingerprint: "abc123",
    startDate: "2026-06-01",
    count: 260,
  });

  assert.deepEqual(result.expectedDailyCounts.map((day) => day.count), [45, 50, 55, 55, 55]);
  assert.equal(result.expectedDailyCounts.reduce((total, day) => total + day.count, 0), 260);
  assert.equal(Math.max(...result.expectedDailyCounts.map((day) => day.count)), 55);
});

test("buildFastSheetPlan includes weekends", () => {
  const campaign = fakeFastCampaign(Array.from({ length: 200 }, (_, index) => row(index + 1, `p${index}@mit.edu`)));
  const result = buildFastSheetPlan({
    campaign,
    sent: [],
    failed: [],
    globalSent: [],
    fingerprint: "abc123",
    startDate: "2026-05-29",
    count: 200,
  });

  assert.deepEqual(result.expectedDailyCounts.map((day) => day.date), [
    "2026-05-29",
    "2026-05-30",
    "2026-05-31",
    "2026-06-01",
  ]);
  assert.deepEqual(result.expectedDailyCounts.map((day) => day.count), [45, 50, 55, 50]);
});

test("buildFastSheetPlan skips common US holidays", () => {
  const campaign = fakeFastCampaign(Array.from({ length: 150 }, (_, index) => row(index + 1, `p${index}@mit.edu`)));
  const result = buildFastSheetPlan({
    campaign,
    sent: [],
    failed: [],
    globalSent: [],
    fingerprint: "abc123",
    startDate: "2026-06-17",
    count: 150,
  });

  assert.deepEqual(result.expectedDailyCounts.map((day) => day.date), [
    "2026-06-17",
    "2026-06-18",
    "2026-06-20",
  ]);
  assert.deepEqual(result.expectedDailyCounts.map((day) => day.count), [45, 50, 55]);
});

test("buildFastSheetPlan rotates selected recipients across school domains", () => {
  const rows = [
    row(1, "first@mit.edu"),
    row(2, "second@mit.edu"),
    row(3, "third@eecs.berkeley.edu"),
    row(4, "fourth@berkeley.edu"),
    row(5, "fifth@caltech.edu"),
    row(6, "sixth@caltech.edu"),
  ];
  const campaign = fakeFastCampaign(rows);
  const result = buildFastSheetPlan({
    campaign,
    sent: [],
    failed: [],
    globalSent: [],
    fingerprint: "abc123",
    startDate: "2026-06-01",
    count: 6,
  });

  assert.deepEqual(
    result.selectedRows.map((entry) => entry.email),
    [
      "first@mit.edu",
      "third@eecs.berkeley.edu",
      "fifth@caltech.edu",
      "second@mit.edu",
      "fourth@berkeley.edu",
      "sixth@caltech.edu",
    ],
  );
  assert.deepEqual(result.queue.messages.map((message) => message.rowNumber), [1, 3, 5, 2, 4, 6]);
});

test("interleaveRowsBySchool treats edu subdomains as one school", () => {
  assert.equal(schoolDomain("prof@eecs.berkeley.edu"), "berkeley.edu");
  assert.equal(schoolDomain("prof@cs.cmu.edu"), "cmu.edu");
  assert.deepEqual(
    interleaveRowsBySchool([
      row(1, "a@eecs.berkeley.edu"),
      row(2, "b@berkeley.edu"),
      row(3, "c@mit.edu"),
      row(4, "d@mit.edu"),
    ]).map((entry) => entry.rowNumber),
    [1, 3, 2, 4],
  );
});

test("buildFastSheetPlan writes Apps Script metadata", () => {
  const campaign = fakeFastCampaign(Array.from({ length: 10 }, (_, index) => row(index + 1, `p${index}@mit.edu`)));
  const result = buildFastSheetPlan({
    campaign,
    sent: [],
    failed: [],
    globalSent: [],
    fingerprint: "abc123",
    startDate: "2026-06-01",
    count: 10,
  });

  assert.equal(result.queue.metadata?.profile, "sheet-fast-v2-weekend-three-week");
  assert.equal(result.queue.metadata?.dailyCap, 60);
  assert.equal(result.queue.metadata?.safeWindowStart, "09:00");
  assert.equal(result.queue.metadata?.safeWindowEnd, "16:30");
  assert.equal(result.queue.metadata?.skipWeekends, false);
  assert.equal(result.queue.metadata?.skipUsHolidays, true);
  assert.equal(result.queue.metadata?.planDays, 21);
  assert.deepEqual(result.queue.metadata?.excludedDomains, ["stanford.edu"]);
  assert.deepEqual(result.queue.metadata?.expectedDailyCounts, [{ date: "2026-06-01", count: 10 }]);
});

test("countMissingDraftsForRows reports selected rows without recorded drafts", () => {
  const rows = [row(1, "ada@mit.edu"), row(2, "grace@mit.edu")];
  const missing = countMissingDraftsForRows(rows, [
    {
      rowId: "row-1",
      rowNumber: 1,
      email: "ada@mit.edu",
      at: "2026-05-25T00:00:00.000Z",
      draftId: "123",
      subject: "Hello",
    },
  ]);

  assert.deepEqual(missing.map((entry) => entry.rowNumber), [2]);
});

test("buildFastSheetPlan refuses counts that cannot fit in the three-week cap", () => {
  const campaign = fakeFastCampaign(Array.from({ length: 1300 }, (_, index) => row(index + 1, `p${index}@mit.edu`)));

  assert.throws(
    () =>
      buildFastSheetPlan({
        campaign,
        sent: [],
        failed: [],
        globalSent: [],
        fingerprint: "abc123",
        startDate: "2026-05-31",
        count: 1300,
      }),
    /Cannot fit 1300 recipients/,
  );
});

function fakeCampaign(): Campaign {
  const row: RecipientRow = {
    rowNumber: 1,
    rowId: "row-1",
    email: "prof@example.com",
    fields: {
      email: "prof@example.com",
      name: "Aaroh",
      personal_name: "Hart",
      specific_work: "ocean prediction",
    },
  };

  return {
    rootDir: "",
    dir: "",
    slug: "demo",
    config: {
      version: 1,
      name: "Demo",
      slug: "demo",
      createdAt: "2026-05-21T00:00:00.000Z",
      fromName: "Aaroh",
      replyTo: "aarohkandy@gmail.com",
      attachments: [],
      schedule: {
        maxPerHour: 100,
        maxPerDay: 250,
      },
    },
    state: {
      version: 1,
      approved: true,
      approvedAt: "2026-05-21T00:00:00.000Z",
      approvedFingerprint: "abc123",
      lastTest: null,
      paused: false,
      pauseReason: null,
      lastRunAt: null,
    },
    subjectTemplate: "Hello {{personal_name}}",
    bodyTemplate: "I liked your work on {{specific_work}}.",
    recipients: {
      columns: ["email", "name", "personal_name", "specific_work"],
      rows: [row],
      issues: [],
    },
  };
}

function fakeFastCampaign(rows: RecipientRow[]): Campaign {
  return {
    ...fakeCampaign(),
    recipients: {
      columns: ["email", "name", "personal_name", "specific_work"],
      rows,
      issues: [],
    },
  };
}

function row(rowNumber: number, email: string): RecipientRow {
  return {
    rowNumber,
    rowId: `row-${rowNumber}`,
    email,
    fields: {
      email,
      name: "Aaroh",
      personal_name: `Professor ${rowNumber}`,
      specific_work: "robotics",
    },
  };
}

function globalSent(email: string): GlobalSendRecord {
  return {
    email,
    at: "2026-05-22T16:00:00.000Z",
    campaign: "old",
    rowId: "old-row",
    rowNumber: 1,
    messageId: "old-message",
    subject: "Old",
  };
}
