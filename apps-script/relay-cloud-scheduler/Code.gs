const RELAY_ALLOWED_SENDER = "aarohkandy@gmail.com";
const RELAY_QUEUE_SHEET = "Relay Queue";
const RELAY_CONFIG_SHEET = "Relay Config";
const RELAY_LOG_SHEET = "Relay Log";
const RELAY_TRIGGER_FUNCTION = "runRelayQueue";
const RELAY_DAILY_SUMMARY_FUNCTION = "sendRelayDailySummary";

const RELAY_QUEUE_HEADERS = [
  "id",
  "campaign",
  "rowId",
  "rowNumber",
  "to",
  "subject",
  "body",
  "dueAt",
  "status",
  "approved",
  "fromName",
  "replyTo",
  "driveAttachmentIds",
  "sendMode",
  "createdAt",
  "sendingAt",
  "sentAt",
  "failedAt",
  "deferredUntil",
  "attempts",
  "lastAttemptAt",
  "error",
];

const RELAY_CONFIG_DEFAULTS = [
  ["PAUSED", "TRUE", "TRUE stops all sends. Keep TRUE until the loaded queue is reviewed."],
  ["PAUSE_REASON", "Waiting for explicit approval.", "Human-readable reason for the pause."],
  ["SAFE_WINDOW_START", "08:00", "Local send window start."],
  ["SAFE_WINDOW_END", "17:00", "Local send window end."],
  ["SKIP_WEEKENDS", "TRUE", "TRUE defers sends that fall on Saturday or Sunday."],
  ["SKIP_US_HOLIDAYS", "TRUE", "TRUE defers sends that fall on common US holidays."],
  ["MAX_SENDS_PER_RUN", "1", "One per minute keeps backlog from bursting."],
  ["MAX_SENDS_PER_DAY", "10", "Conservative default for cold outreach; raise slowly after clean days."],
  ["MIN_REMAINING_QUOTA", "5", "Pause before Gmail daily quota is exhausted."],
  ["STALE_SENDING_MINUTES", "20", "Interrupted sending rows move to needs_review after this many minutes."],
  ["PAUSE_ON_BOUNCE", "TRUE", "TRUE pauses the queue when recent bounce mail is detected."],
  ["BOUNCE_CHECK_MINUTES", "15", "How often to search Gmail for bounce messages."],
  ["LAST_BOUNCE_CHECK_AT", "", "Internal timestamp for bounce checks."],
  ["DAILY_SUMMARY_TO", RELAY_ALLOWED_SENDER, "Optional daily summary recipient."],
  ["QUEUE_PROFILE", "", "Loaded Relay queue profile."],
  ["QUEUE_GENERATED_AT", "", "When the loaded queue was generated."],
  ["QUEUE_SEND_MODE", "new", "Use new to compose messages, or draft to send matching Gmail drafts."],
  ["REQUIRE_DRAFT_ATTACHMENTS", "TRUE", "TRUE stops draft sends if the matching draft has no attachment."],
  ["EXCLUDED_DOMAINS", "", "Domains excluded by the local queue exporter."],
  ["EXPECTED_DAILY_COUNTS", "", "JSON daily send counts from the local queue exporter."],
];

function initializeRelaySheet() {
  const context = getRelayContext_();
  logRelay_(context, "initialized", { paused: getConfigValue_(context, "PAUSED") });
  return getRelayQueueSummary();
}

function installRelayTrigger() {
  const context = getRelayContext_();
  deleteRelayTrigger_(RELAY_TRIGGER_FUNCTION);
  ScriptApp.newTrigger(RELAY_TRIGGER_FUNCTION).timeBased().everyMinutes(1).create();
  logRelay_(context, "trigger_installed", { handler: RELAY_TRIGGER_FUNCTION });
  return getRelayQueueSummary();
}

function installRelayDailySummaryTrigger() {
  const context = getRelayContext_();
  deleteRelayTrigger_(RELAY_DAILY_SUMMARY_FUNCTION);
  ScriptApp.newTrigger(RELAY_DAILY_SUMMARY_FUNCTION).timeBased().atHour(17).everyDays(1).create();
  logRelay_(context, "daily_summary_trigger_installed", { handler: RELAY_DAILY_SUMMARY_FUNCTION });
  return getRelayQueueSummary();
}

function deleteRelayTriggers() {
  deleteRelayTrigger_(RELAY_TRIGGER_FUNCTION);
  deleteRelayTrigger_(RELAY_DAILY_SUMMARY_FUNCTION);
  const context = getRelayContext_();
  logRelay_(context, "triggers_deleted", {});
  return getRelayQueueSummary();
}

function loadRelayQueueFromDriveFile(fileId) {
  const text = DriveApp.getFileById(fileId).getBlob().getDataAsString("UTF-8");
  return loadRelayQueueFromJson(text);
}

function loadRelayQueueFromJson(jsonText) {
  const context = getRelayContext_();
  const queue = JSON.parse(jsonText);
  validateRelayQueue_(queue);

  const rows = getQueueRows_(context.queueSheet);
  const existingIds = new Set(rows.map((row) => String(row.record.id)));
  const now = nowIso_();
  const values = [];
  let skipped = 0;

  queue.messages.forEach((message) => {
    if (existingIds.has(String(message.id))) {
      skipped += 1;
      return;
    }
    existingIds.add(String(message.id));

    values.push(recordToValues_({
      id: message.id,
      campaign: message.campaign || queue.campaign || "",
      rowId: message.rowId || "",
      rowNumber: message.rowNumber || "",
      to: message.to,
      subject: message.subject,
      body: message.body,
      dueAt: message.dueAt,
      status: "pending",
      approved: "FALSE",
      fromName: message.fromName || "",
      replyTo: message.replyTo || "",
      driveAttachmentIds: JSON.stringify(message.driveAttachmentIds || []),
      sendMode: message.sendMode || (queue.metadata && queue.metadata.sendMode) || "new",
      createdAt: queue.createdAt || now,
      sendingAt: "",
      sentAt: "",
      failedAt: "",
      deferredUntil: "",
      attempts: 0,
      lastAttemptAt: "",
      error: "",
    }));
  });

  if (values.length > 0) {
    const startRow = context.queueSheet.getLastRow() + 1;
    context.queueSheet.getRange(startRow, 1, values.length, RELAY_QUEUE_HEADERS.length).setValues(values);
  }

  applyRelayQueueMetadata_(context, queue.metadata);
  setConfigValue_(context, "PAUSED", "TRUE");
  setConfigValue_(context, "PAUSE_REASON", "Loaded queue requires review, approveRelayQueue(), and resumeRelay().");
  logRelay_(context, "queue_loaded", {
    campaign: queue.campaign || "",
    loaded: values.length,
    skipped,
    approved: false,
    paused: true,
  });

  return getRelayQueueSummary();
}

function applyRelayQueueMetadata_(context, metadata) {
  if (!metadata) {
    return;
  }

  if (metadata.profile) {
    setConfigValue_(context, "QUEUE_PROFILE", metadata.profile);
  }
  if (metadata.generatedAt) {
    setConfigValue_(context, "QUEUE_GENERATED_AT", metadata.generatedAt);
  }
  if (metadata.dailyCap) {
    setConfigValue_(context, "MAX_SENDS_PER_DAY", String(metadata.dailyCap));
  }
  if (metadata.safeWindowStart) {
    setConfigValue_(context, "SAFE_WINDOW_START", metadata.safeWindowStart);
  }
  if (metadata.safeWindowEnd) {
    setConfigValue_(context, "SAFE_WINDOW_END", metadata.safeWindowEnd);
  }
  if (metadata.skipWeekends !== undefined) {
    setConfigValue_(context, "SKIP_WEEKENDS", metadata.skipWeekends ? "TRUE" : "FALSE");
  }
  if (metadata.skipUsHolidays !== undefined) {
    setConfigValue_(context, "SKIP_US_HOLIDAYS", metadata.skipUsHolidays ? "TRUE" : "FALSE");
  }
  if (metadata.sendMode) {
    setConfigValue_(context, "QUEUE_SEND_MODE", metadata.sendMode);
  }
  if (metadata.excludedDomains) {
    setConfigValue_(context, "EXCLUDED_DOMAINS", metadata.excludedDomains.join(","));
  }
  if (metadata.expectedDailyCounts) {
    setConfigValue_(context, "EXPECTED_DAILY_COUNTS", JSON.stringify(metadata.expectedDailyCounts));
  }
}

function approveRelayQueue(campaign) {
  const context = getRelayContext_();
  const rows = getQueueRows_(context.queueSheet);
  let approved = 0;

  rows.forEach((row) => {
    const record = row.record;
    if (campaign && record.campaign !== campaign) {
      return;
    }
    if (record.status === "sent" || record.status === "failed" || record.status === "needs_review") {
      return;
    }

    record.approved = "TRUE";
    updateQueueRow_(context.queueSheet, row.sheetRow, record);
    approved += 1;
  });

  logRelay_(context, "queue_approved", { campaign: campaign || "all", approved });
  return getRelayQueueSummary();
}

function pauseRelay(reason) {
  const context = getRelayContext_();
  pauseRelay_(context, reason || "Paused manually.");
  return getRelayQueueSummary();
}

function resumeRelay() {
  const context = getRelayContext_();
  const summary = getRelayQueueSummary();
  if (summary.approved === 0) {
    throw new Error("No approved rows. Review the Sheet and run approveRelayQueue() before resumeRelay().");
  }
  setConfigValue_(context, "PAUSED", "FALSE");
  setConfigValue_(context, "PAUSE_REASON", "");
  logRelay_(context, "resumed", {});
  return getRelayQueueSummary();
}

function holdRelayRow(id, reason) {
  const context = getRelayContext_();
  const rows = getQueueRows_(context.queueSheet);
  let held = 0;

  rows.forEach((row) => {
    const record = row.record;
    if (String(record.id) !== String(id)) {
      return;
    }
    if (record.status === "sent") {
      throw new Error("Cannot hold an already sent row: " + id);
    }

    record.status = "needs_review";
    record.error = reason || "Held manually.";
    updateQueueRow_(context.queueSheet, row.sheetRow, record);
    held += 1;
  });

  logRelay_(context, "row_held", { id, held, reason: reason || "Held manually." });
  return getRelayQueueSummary();
}

function retryRelayRow(id) {
  const context = getRelayContext_();
  const rows = getQueueRows_(context.queueSheet);
  let retried = 0;

  rows.forEach((row) => {
    const record = row.record;
    if (String(record.id) !== String(id)) {
      return;
    }
    if (record.status === "sent") {
      throw new Error("Cannot retry an already sent row: " + id);
    }

    record.status = "pending";
    record.approved = "FALSE";
    record.sendingAt = "";
    record.failedAt = "";
    record.deferredUntil = "";
    record.error = "Retry requested; review and approve this row again before resuming.";
    updateQueueRow_(context.queueSheet, row.sheetRow, record);
    retried += 1;
  });

  if (retried > 0) {
    pauseRelay_(context, "A row was reset for retry and must be reviewed/approved again.");
  }
  logRelay_(context, "row_retry_requested", { id, retried });
  return getRelayQueueSummary();
}

function clearRelayQueue() {
  const context = getRelayContext_();
  const lastRow = context.queueSheet.getLastRow();
  if (lastRow > 1) {
    context.queueSheet.getRange(2, 1, lastRow - 1, RELAY_QUEUE_HEADERS.length).clearContent();
  }
  setConfigValue_(context, "PAUSED", "TRUE");
  setConfigValue_(context, "PAUSE_REASON", "Queue cleared.");
  deleteRelayTriggers();
  logRelay_(context, "queue_cleared", {});
  return getRelayQueueSummary();
}

function getRelayQueueSummary() {
  const context = getRelayContext_();
  const rows = getQueueRows_(context.queueSheet);
  const counts = {
    loaded: true,
    total: rows.length,
    approved: 0,
    pending: 0,
    deferred: 0,
    sending: 0,
    sent: 0,
    failed: 0,
    needsReview: 0,
    paused: readBool_(getConfigValue_(context, "PAUSED"), true),
    pauseReason: getConfigValue_(context, "PAUSE_REASON"),
    remainingDailyQuota: MailApp.getRemainingDailyQuota(),
    maxSendsPerDay: readInt_(getConfigValue_(context, "MAX_SENDS_PER_DAY"), 10),
    sentToday: 0,
    nextDueAt: "",
  };

  const todayKey = localDateKey_(new Date());
  let nextDueMs = null;

  rows.forEach((row) => {
    const record = row.record;
    const status = String(record.status || "pending");
    if (boolValue_(record.approved)) {
      counts.approved += 1;
    }
    if (status === "pending") counts.pending += 1;
    else if (status === "deferred") counts.deferred += 1;
    else if (status === "sending") counts.sending += 1;
    else if (status === "sent") counts.sent += 1;
    else if (status === "failed") counts.failed += 1;
    else if (status === "needs_review") counts.needsReview += 1;

    if (status === "sent" && record.sentAt && localDateKey_(new Date(record.sentAt)) === todayKey) {
      counts.sentToday += 1;
    }

    if (boolValue_(record.approved) && (status === "pending" || status === "deferred")) {
      const dueMs = effectiveDueMs_(record);
      if (dueMs && (nextDueMs === null || dueMs < nextDueMs)) {
        nextDueMs = dueMs;
      }
    }
  });

  if (nextDueMs !== null) {
    counts.nextDueAt = new Date(nextDueMs).toISOString();
  }

  return counts;
}

function runRelayQueue() {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(5000)) {
    return;
  }

  const startedAt = new Date();
  let context = null;

  try {
    context = getRelayContext_();
    recoverStaleSendingRows_(context, startedAt);
    maybePauseForBounces_(context, startedAt);

    if (readBool_(getConfigValue_(context, "PAUSED"), true)) {
      logRelay_(context, "heartbeat_paused", {
        reason: getConfigValue_(context, "PAUSE_REASON"),
      });
      return getRelayQueueSummary();
    }

    const remainingQuota = MailApp.getRemainingDailyQuota();
    const minRemainingQuota = readInt_(getConfigValue_(context, "MIN_REMAINING_QUOTA"), 5);
    if (remainingQuota <= minRemainingQuota) {
      pauseRelay_(context, "Gmail remaining daily quota is at or below the configured safety buffer.");
      return getRelayQueueSummary();
    }

    const maxPerDay = readInt_(getConfigValue_(context, "MAX_SENDS_PER_DAY"), 10);
    const sentToday = countSentToday_(context);
    if (sentToday >= maxPerDay) {
      logRelay_(context, "daily_cap_reached", { sentToday, maxPerDay });
      return getRelayQueueSummary();
    }

    const maxPerRun = readInt_(getConfigValue_(context, "MAX_SENDS_PER_RUN"), 1);
    let sendsLeft = Math.max(0, Math.min(maxPerRun, maxPerDay - sentToday, remainingQuota - minRemainingQuota));
    if (sendsLeft <= 0) {
      logRelay_(context, "no_send_capacity", { remainingQuota, minRemainingQuota, sentToday, maxPerDay });
      return getRelayQueueSummary();
    }

    const rows = getQueueRows_(context.queueSheet)
      .filter((row) => isDueCandidate_(row.record, startedAt))
      .sort((left, right) => effectiveDueMs_(left.record) - effectiveDueMs_(right.record));

    if (rows.length === 0) {
      logRelay_(context, "heartbeat_no_due", {});
      return getRelayQueueSummary();
    }

    let sent = 0;
    let deferred = 0;
    for (const row of rows) {
      if (sendsLeft <= 0) {
        break;
      }

      const record = row.record;
      if (!isInsideSafeWindow_(startedAt)) {
        record.status = "deferred";
        record.deferredUntil = nextSafeWindowStart_(startedAt).toISOString();
        record.error = "";
        updateQueueRow_(context.queueSheet, row.sheetRow, record);
        deferred += 1;
        logRelay_(context, "row_deferred_outside_window", {
          id: record.id,
          to: record.to,
          deferredUntil: record.deferredUntil,
        });
        continue;
      }

      if (sendRelayRow_(context, row.sheetRow, record)) {
        sent += 1;
        sendsLeft -= 1;
      } else {
        break;
      }
    }

    logRelay_(context, "run_finished", { due: rows.length, sent, deferred });
    return getRelayQueueSummary();
  } catch (error) {
    if (context) {
      pauseRelay_(context, "Relay trigger error: " + errorMessage_(error));
      logRelay_(context, "run_failed", { error: errorMessage_(error) });
    }
    throw error;
  } finally {
    lock.releaseLock();
  }
}

function sendRelayDailySummary() {
  const context = getRelayContext_();
  const to = getConfigValue_(context, "DAILY_SUMMARY_TO");
  if (!to) {
    return getRelayQueueSummary();
  }

  const summary = getRelayQueueSummary();
  const body = [
    "Relay daily summary",
    "",
    "Paused: " + summary.paused,
    "Pause reason: " + (summary.pauseReason || "none"),
    "Total: " + summary.total,
    "Approved: " + summary.approved,
    "Pending: " + summary.pending,
    "Deferred: " + summary.deferred,
    "Sent: " + summary.sent,
    "Failed: " + summary.failed,
    "Needs review: " + summary.needsReview,
    "Sent today: " + summary.sentToday + " / " + summary.maxSendsPerDay,
    "Next due: " + (summary.nextDueAt || "none"),
  ].join("\n");

  GmailApp.sendEmail(to, "Relay daily summary", body, { name: "Relay" });
  logRelay_(context, "daily_summary_sent", { to });
  return summary;
}

function sendRelayRow_(context, sheetRow, record) {
  const now = nowIso_();
  record.status = "sending";
  record.sendingAt = now;
  record.lastAttemptAt = now;
  record.attempts = readInt_(record.attempts, 0) + 1;
  record.error = "";
  updateQueueRow_(context.queueSheet, sheetRow, record);
  SpreadsheetApp.flush();

  try {
    if (isDraftSendMode_(record)) {
      sendMatchingDraft_(record);
    } else {
      GmailApp.sendEmail(record.to, record.subject, record.body, buildRelaySendOptions_(record));
    }
    record.status = "sent";
    record.sentAt = nowIso_();
    record.error = "";
    updateQueueRow_(context.queueSheet, sheetRow, record);
    logRelay_(context, "row_sent", {
      id: record.id,
      campaign: record.campaign,
      rowNumber: record.rowNumber,
      to: record.to,
    });
    return true;
  } catch (error) {
    record.status = "failed";
    record.failedAt = nowIso_();
    record.error = errorMessage_(error);
    updateQueueRow_(context.queueSheet, sheetRow, record);
    pauseRelay_(context, "Send failed for " + record.to + ": " + record.error);
    logRelay_(context, "row_failed", {
      id: record.id,
      campaign: record.campaign,
      rowNumber: record.rowNumber,
      to: record.to,
      error: record.error,
    });
    return false;
  }
}

function isDraftSendMode_(record) {
  const mode = String(record.sendMode || getRelayConfigValueFast_("QUEUE_SEND_MODE", "new")).toLowerCase();
  return mode === "draft";
}

function sendMatchingDraft_(record) {
  const matches = GmailApp.getDrafts().filter((draft) => draftMatchesRelayRow_(draft, record));
  if (matches.length === 0) {
    throw new Error("No matching Gmail draft found for " + record.to + ".");
  }
  if (matches.length > 1) {
    throw new Error("Multiple matching Gmail drafts found for " + record.to + ".");
  }

  const draft = matches[0];
  const requireAttachment = readBool_(getRelayConfigValueFast_("REQUIRE_DRAFT_ATTACHMENTS", "TRUE"), true);
  if (requireAttachment && draft.getMessage().getAttachments().length === 0) {
    throw new Error("Matching Gmail draft for " + record.to + " has no attachment.");
  }

  draft.send();
}

function draftMatchesRelayRow_(draft, record) {
  const message = draft.getMessage();
  return (
    String(message.getSubject()) === String(record.subject) &&
    recipientListContains_(message.getTo(), record.to)
  );
}

function recipientListContains_(recipients, email) {
  const needle = normalizeEmail_(email);
  return String(recipients)
    .toLowerCase()
    .split(/[<>,;\s]+/)
    .map(normalizeEmail_)
    .some((part) => part === needle);
}

function recoverStaleSendingRows_(context, now) {
  const staleMinutes = readInt_(getConfigValue_(context, "STALE_SENDING_MINUTES"), 20);
  const cutoff = now.getTime() - staleMinutes * 60 * 1000;
  const rows = getQueueRows_(context.queueSheet);
  let stale = 0;

  rows.forEach((row) => {
    const record = row.record;
    if (record.status !== "sending") {
      return;
    }
    const sendingAtMs = parseDateMs_(record.sendingAt);
    if (!sendingAtMs || sendingAtMs > cutoff) {
      return;
    }

    record.status = "needs_review";
    record.error = "Previous send attempt was interrupted. Check Gmail Sent before retrying this row.";
    updateQueueRow_(context.queueSheet, row.sheetRow, record);
    stale += 1;
  });

  if (stale > 0) {
    pauseRelay_(context, stale + " interrupted send row(s) need manual review before Relay can continue.");
    logRelay_(context, "stale_sending_rows_need_review", { stale });
  }
}

function maybePauseForBounces_(context, now) {
  if (!readBool_(getConfigValue_(context, "PAUSE_ON_BOUNCE"), true)) {
    return;
  }

  const everyMinutes = readInt_(getConfigValue_(context, "BOUNCE_CHECK_MINUTES"), 15);
  const lastCheckedMs = parseDateMs_(getConfigValue_(context, "LAST_BOUNCE_CHECK_AT"));
  if (lastCheckedMs && now.getTime() - lastCheckedMs < everyMinutes * 60 * 1000) {
    return;
  }

  setConfigValue_(context, "LAST_BOUNCE_CHECK_AT", now.toISOString());
  const queries = [
    "newer_than:2d from:mailer-daemon",
    "newer_than:2d from:postmaster",
    "newer_than:2d subject:undelivered",
    'newer_than:2d subject:"Address not found"',
    'newer_than:2d subject:"Delivery Status Notification"',
  ];
  let matches = 0;
  queries.forEach((query) => {
    matches += GmailApp.search(query, 0, 5).length;
  });
  if (matches > 0) {
    pauseRelay_(context, "Recent bounce or delivery-failure email detected. Review Gmail before resuming.");
    logRelay_(context, "bounce_pause", { matches, queries });
  }
}

function isDueCandidate_(record, now) {
  const status = String(record.status || "pending");
  if (!boolValue_(record.approved)) {
    return false;
  }
  if (status !== "pending" && status !== "deferred") {
    return false;
  }

  const dueMs = effectiveDueMs_(record);
  return dueMs > 0 && dueMs <= now.getTime();
}

function effectiveDueMs_(record) {
  if (record.status === "deferred" && record.deferredUntil) {
    return parseDateMs_(record.deferredUntil);
  }
  return parseDateMs_(record.dueAt);
}

function buildRelaySendOptions_(record) {
  const options = {};
  if (record.fromName) {
    options.name = record.fromName;
  }
  if (record.replyTo) {
    options.replyTo = record.replyTo;
  }

  const attachmentIds = parseDriveAttachmentIds_(record.driveAttachmentIds);
  if (attachmentIds.length > 0) {
    options.attachments = attachmentIds.map((id) => DriveApp.getFileById(id).getBlob());
  }
  return options;
}

function countSentToday_(context) {
  const todayKey = localDateKey_(new Date());
  return getQueueRows_(context.queueSheet).filter((row) => {
    const sentAt = row.record.sentAt;
    return row.record.status === "sent" && sentAt && localDateKey_(new Date(sentAt)) === todayKey;
  }).length;
}

function pauseRelay_(context, reason) {
  setConfigValue_(context, "PAUSED", "TRUE");
  setConfigValue_(context, "PAUSE_REASON", reason || "Paused.");
  logRelay_(context, "paused", { reason: reason || "Paused." });
}

function validateRelayQueue_(queue) {
  if (!queue || queue.version !== 1 || !Array.isArray(queue.messages)) {
    throw new Error("Invalid Relay queue JSON.");
  }

  queue.messages.forEach((message, index) => {
    ["id", "to", "subject", "body", "dueAt"].forEach((key) => {
      if (!message[key]) {
        throw new Error("Message " + (index + 1) + " is missing " + key + ".");
      }
    });
    if (!parseDateMs_(message.dueAt)) {
      throw new Error("Message " + (index + 1) + " has invalid dueAt.");
    }
  });
}

function getRelayContext_() {
  assertRelayAccount_();
  const spreadsheet = SpreadsheetApp.getActiveSpreadsheet();
  if (!spreadsheet) {
    throw new Error("Open a Google Sheet, then create this Apps Script from Extensions > Apps Script.");
  }

  const queueSheet = ensureSheet_(spreadsheet, RELAY_QUEUE_SHEET, RELAY_QUEUE_HEADERS);
  const configSheet = ensureSheet_(spreadsheet, RELAY_CONFIG_SHEET, ["key", "value", "notes"]);
  const logSheet = ensureSheet_(spreadsheet, RELAY_LOG_SHEET, ["at", "event", "details"]);
  ensureConfigDefaults_(configSheet);

  return { spreadsheet, queueSheet, configSheet, logSheet };
}

function ensureSheet_(spreadsheet, name, headers) {
  let sheet = spreadsheet.getSheetByName(name);
  if (!sheet) {
    sheet = spreadsheet.insertSheet(name);
  }

  sheet.getRange(1, 1, 1, headers.length).setValues([headers]);
  sheet.setFrozenRows(1);
  return sheet;
}

function ensureConfigDefaults_(sheet) {
  const values = sheet.getLastRow() > 1
    ? sheet.getRange(2, 1, sheet.getLastRow() - 1, 3).getValues()
    : [];
  const existing = new Set(values.map((row) => String(row[0])));
  const missing = RELAY_CONFIG_DEFAULTS.filter((row) => !existing.has(row[0]));

  if (missing.length > 0) {
    sheet.getRange(sheet.getLastRow() + 1, 1, missing.length, 3).setValues(missing);
  }
}

function getConfigValue_(context, key) {
  const values = context.configSheet.getLastRow() > 1
    ? context.configSheet.getRange(2, 1, context.configSheet.getLastRow() - 1, 2).getValues()
    : [];

  for (let index = 0; index < values.length; index += 1) {
    if (String(values[index][0]) === key) {
      return cellToString_(values[index][1]);
    }
  }
  return "";
}

function setConfigValue_(context, key, value) {
  const lastRow = context.configSheet.getLastRow();
  const values = lastRow > 1
    ? context.configSheet.getRange(2, 1, lastRow - 1, 1).getValues()
    : [];

  for (let index = 0; index < values.length; index += 1) {
    if (String(values[index][0]) === key) {
      context.configSheet.getRange(index + 2, 2).setValue(value);
      return;
    }
  }

  context.configSheet.appendRow([key, value, ""]);
}

function getQueueRows_(sheet) {
  const lastRow = sheet.getLastRow();
  if (lastRow < 2) {
    return [];
  }

  return sheet
    .getRange(2, 1, lastRow - 1, RELAY_QUEUE_HEADERS.length)
    .getValues()
    .map((values, index) => ({
      sheetRow: index + 2,
      record: valuesToRecord_(values),
    }))
    .filter((row) => row.record.id);
}

function valuesToRecord_(values) {
  const record = {};
  RELAY_QUEUE_HEADERS.forEach((header, index) => {
    record[header] = values[index];
  });
  return record;
}

function recordToValues_(record) {
  return RELAY_QUEUE_HEADERS.map((header) => record[header] === undefined ? "" : record[header]);
}

function updateQueueRow_(sheet, sheetRow, record) {
  sheet.getRange(sheetRow, 1, 1, RELAY_QUEUE_HEADERS.length).setValues([recordToValues_(record)]);
}

function logRelay_(context, event, details) {
  context.logSheet.appendRow([nowIso_(), event, JSON.stringify(details || {})]);
}

function deleteRelayTrigger_(handler) {
  ScriptApp.getProjectTriggers().forEach((trigger) => {
    if (trigger.getHandlerFunction() === handler) {
      ScriptApp.deleteTrigger(trigger);
    }
  });
}

function assertRelayAccount_() {
  const email = Session.getEffectiveUser().getEmail();
  if (email && email.toLowerCase() !== RELAY_ALLOWED_SENDER) {
    throw new Error("This Relay script must run as " + RELAY_ALLOWED_SENDER + ", not " + email + ".");
  }
}

function isInsideSafeWindow_(date) {
  const start = parseClockMinutes_(getRelayConfigValueFast_("SAFE_WINDOW_START", "08:00"));
  const end = parseClockMinutes_(getRelayConfigValueFast_("SAFE_WINDOW_END", "17:00"));
  const minutes = parseClockMinutes_(Utilities.formatDate(date, Session.getScriptTimeZone(), "HH:mm"));
  return minutes >= start && minutes < end && isEligibleSendDay_(date);
}

function nextSafeWindowStart_(date) {
  const start = parseClockMinutes_(getRelayConfigValueFast_("SAFE_WINDOW_START", "08:00"));
  let candidate = atLocalClock_(date, start);
  if (candidate.getTime() <= date.getTime() || !isEligibleSendDay_(candidate)) {
    candidate = addLocalDays_(candidate, 1);
    candidate = atLocalClock_(candidate, start);
  }

  while (!isEligibleSendDay_(candidate)) {
    candidate = addLocalDays_(candidate, 1);
    candidate = atLocalClock_(candidate, start);
  }

  return candidate;
}

function isEligibleSendDay_(date) {
  const skipUsHolidays = readBool_(getRelayConfigValueFast_("SKIP_US_HOLIDAYS", "TRUE"), true);
  if (skipUsHolidays && isCommonUsHoliday_(date)) {
    return false;
  }

  const skipWeekends = readBool_(getRelayConfigValueFast_("SKIP_WEEKENDS", "TRUE"), true);
  if (!skipWeekends) {
    return true;
  }

  const day = date.getDay();
  return day !== 0 && day !== 6;
}

function isCommonUsHoliday_(date) {
  const month = date.getMonth();
  const day = date.getDate();
  const weekday = date.getDay();

  if (
    isObservedFixedHoliday_(date, 0, 1) ||
    isObservedFixedHoliday_(date, 5, 19) ||
    isObservedFixedHoliday_(date, 6, 4) ||
    isObservedFixedHoliday_(date, 11, 25)
  ) {
    return true;
  }
  if (month === 4 && weekday === 1 && day + 7 > 31) {
    return true;
  }
  if (month === 8 && weekday === 1 && day <= 7) {
    return true;
  }
  if (month === 10 && weekday === 4 && day >= 22 && day <= 28) {
    return true;
  }
  return false;
}

function isObservedFixedHoliday_(date, month, day) {
  if (date.getMonth() === month && date.getDate() === day) {
    return true;
  }

  const holiday = new Date(date.getFullYear(), month, day, 0, 0, 0, 0);
  if (holiday.getDay() === 6) {
    return sameLocalDate_(date, new Date(date.getFullYear(), month, day - 1, 0, 0, 0, 0));
  }
  if (holiday.getDay() === 0) {
    return sameLocalDate_(date, new Date(date.getFullYear(), month, day + 1, 0, 0, 0, 0));
  }
  return false;
}

function sameLocalDate_(left, right) {
  return (
    left.getFullYear() === right.getFullYear() &&
    left.getMonth() === right.getMonth() &&
    left.getDate() === right.getDate()
  );
}

function getRelayConfigValueFast_(key, fallback) {
  const spreadsheet = SpreadsheetApp.getActiveSpreadsheet();
  const sheet = spreadsheet && spreadsheet.getSheetByName(RELAY_CONFIG_SHEET);
  if (!sheet || sheet.getLastRow() < 2) {
    return fallback;
  }

  const values = sheet.getRange(2, 1, sheet.getLastRow() - 1, 2).getValues();
  for (let index = 0; index < values.length; index += 1) {
    if (String(values[index][0]) === key) {
      const value = cellToString_(values[index][1]);
      return value === "" ? fallback : value;
    }
  }
  return fallback;
}

function atLocalClock_(date, minutes) {
  const timeZone = Session.getScriptTimeZone();
  const year = Number(Utilities.formatDate(date, timeZone, "yyyy"));
  const month = Number(Utilities.formatDate(date, timeZone, "MM"));
  const day = Number(Utilities.formatDate(date, timeZone, "dd"));
  return new Date(year, month - 1, day, Math.floor(minutes / 60), minutes % 60, 0, 0);
}

function addLocalDays_(date, days) {
  const timeZone = Session.getScriptTimeZone();
  const year = Number(Utilities.formatDate(date, timeZone, "yyyy"));
  const month = Number(Utilities.formatDate(date, timeZone, "MM"));
  const day = Number(Utilities.formatDate(date, timeZone, "dd"));
  return new Date(year, month - 1, day + days, 0, 0, 0, 0);
}

function localDateKey_(date) {
  return Utilities.formatDate(date, Session.getScriptTimeZone(), "yyyy-MM-dd");
}

function parseClockMinutes_(value) {
  const parts = String(value || "00:00").split(":");
  return Number(parts[0] || 0) * 60 + Number(parts[1] || 0);
}

function parseDateMs_(value) {
  if (!value) {
    return 0;
  }
  if (Object.prototype.toString.call(value) === "[object Date]") {
    return value.getTime();
  }

  const parsed = Date.parse(String(value));
  return Number.isNaN(parsed) ? 0 : parsed;
}

function boolValue_(value) {
  return value === true || String(value).toUpperCase() === "TRUE" || String(value).toLowerCase() === "yes";
}

function normalizeEmail_(value) {
  return String(value || "").trim().toLowerCase();
}

function cellToString_(value) {
  return value === null || value === undefined ? "" : String(value);
}

function readBool_(value, fallback) {
  if (value === "" || value === null || value === undefined) {
    return fallback;
  }
  return boolValue_(value);
}

function readInt_(value, fallback) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? Math.floor(parsed) : fallback;
}

function parseDriveAttachmentIds_(value) {
  if (!value) {
    return [];
  }

  try {
    const parsed = JSON.parse(String(value));
    if (Array.isArray(parsed)) {
      return parsed.map(String).filter(Boolean);
    }
  } catch (error) {
    // Fall through to comma-separated parsing.
  }

  return String(value)
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean);
}

function errorMessage_(error) {
  return error && error.message ? error.message : String(error);
}

function nowIso_() {
  return new Date().toISOString();
}
