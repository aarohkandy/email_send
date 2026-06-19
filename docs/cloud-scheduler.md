# Google Sheets Send Queue

Use this when the laptop should not be the scheduler.

This is not a Google Cloud project and it does not need billing. It is a Google
Sheet with a bound Apps Script, running under `aarohkandy@gmail.com`. Relay still
does the local authoring, validation, preview, test send, approval, and
preflight. Apps Script becomes the executor.

## Why This Exists

Windows Task Scheduler can fire close to the planned time only while the laptop
is awake, online, and able to reach Gmail SMTP. Apps Script runs on Google's
side, so the laptop can be closed, dead, or offline after the queue is loaded.

Timing is still minute-level, not second-level. For outreach, that is the right
tradeoff: reliable, paced, non-bursty sending matters more than hitting
`:27` exactly.

## Safety Model

The Sheet starts paused. Loaded rows are not approved. Nothing sends until all
three are true:

- the row has `approved=TRUE`
- `Relay Config!PAUSED` is `FALSE`
- the row is due and inside the safe send window

The trigger also:

- sends at most one email per run by default
- enforces `MAX_SENDS_PER_DAY`, default `10`
- pauses before Gmail quota is exhausted
- defers due rows outside the safe window, skipped weekends, or common US
  holidays instead of sending at bad times
- moves interrupted `sending` rows to `needs_review` and pauses
- pauses when recent bounce/delivery-failure mail is detected
- logs every run in `Relay Log`

## Create The Sheet Once

1. In `aarohkandy@gmail.com`, create a Google Sheet named `Relay Queue`.
2. In that Sheet, open **Extensions > Apps Script**.
3. Paste `apps-script/relay-cloud-scheduler/Code.gs` into `Code.gs`.
4. Paste `apps-script/relay-cloud-scheduler/appsscript.json` into the manifest.
5. Save.
6. Run `initializeRelaySheet` and approve permissions.
7. Confirm the Sheet now has:
   - `Relay Queue`
   - `Relay Config`
   - `Relay Log`

The Apps Script checks the effective Google user when available and refuses to
run under any account other than `aarohkandy@gmail.com`.

## Export A Queue Locally

For a single-day plan:

```powershell
npm.cmd run campaign:sheet-plan -- --campaign <slug> --count 10 --start-date 2026-05-22 --at 09:15 --every 12m
```

For the randomized professor outreach plan:

```powershell
npm.cmd run campaign:sheet-plan -- --campaign <slug> --count 50 --start-date 2026-05-22 --min-batch 3 --max-batch 5 --min-gap 8m --max-gap 25m --window-start 08:00 --window-end 17:00
```

For the higher-throughput non-Stanford professor queue:

```powershell
npm.cmd run campaign:sheet-fast-plan -- --preview
npm.cmd run campaign:sheet-fast-plan -- --drive-attachment-ids <google-drive-file-id>
```

`sheet-fast-plan` defaults to campaign
`research-professors-impact-practice-2026-05-18`, excludes `@stanford.edu`,
skips rows already sent/failed/global-sent, includes weekends, skips common US
holidays, and uses a three-week ramp of `45, 50, 55, then 50-60/day` with a
`60/day` Apps Script cap. It writes a Claude review packet beside the JSON queue.
If the campaign has local attachments, upload them to Google Drive and pass
their Drive file IDs before creating the real queue, or use complete Gmail
drafts and `--send-mode draft` so Apps Script sends the matching existing
drafts with their saved attachments.

With a Drive-hosted attachment:

```powershell
npm.cmd run campaign:sheet-plan -- --campaign <slug> --count 10 --start-date 2026-05-22 --at 09:15 --every 12m --drive-attachment-ids <google-drive-file-id>
```

This writes a JSON file under `cloud-queues/`. It does not send anything and it
does not create local scheduled jobs.

## Load And Approve

1. Upload the generated JSON file from `cloud-queues/` to Google Drive.
2. Copy the Drive file ID from the file URL.
3. In Apps Script, run:

```javascript
loadRelayQueueFromDriveFile("PASTE_FILE_ID_HERE")
```

4. Review the loaded rows in `Relay Queue`.
5. For the fast Sheet plan, paste the generated `.claude-review.md` packet into
   Claude and review the recommendation before resuming.
6. Cancel old local Windows jobs for the campaign:

```powershell
npm.cmd run campaign:schedule-cancel-campaign -- --campaign research-professors-impact-practice-2026-05-18 --yes
```

7. Run:

```javascript
approveRelayQueue()
```

8. Install the minute trigger:

```javascript
installRelayTrigger()
```

Optional daily summary email:

```javascript
installRelayDailySummaryTrigger()
```

9. When you are genuinely ready for real sends, run:

```javascript
resumeRelay()
```

To stop everything immediately, set `Relay Config!PAUSED` to `TRUE` from the
Google Sheets mobile app, or run:

```javascript
pauseRelay("Stopping sends")
```

To hold one row for manual review:

```javascript
holdRelayRow("campaign-slug:row-id", "Need to rewrite this one")
```

To retry a failed or reviewed row, first confirm Gmail did not already send it,
then run:

```javascript
retryRelayRow("campaign-slug:row-id")
```

Retrying resets that row to unapproved and pauses the queue so it must be
reviewed again.

## Statuses

- `pending`: approved or unapproved row waiting for its due time
- `deferred`: due row moved to the next safe window
- `sending`: row is currently being attempted
- `sent`: Apps Script sent the message
- `failed`: Apps Script hit a send error and paused the queue
- `needs_review`: trigger was interrupted mid-send; check Gmail Sent manually

## Daily Cap

Default `MAX_SENDS_PER_DAY` is `10`. Fast Sheet queues can raise this through
queue metadata; the current professor fast plan sets it to `60`, below the
personal Apps Script `100` recipients/day quota. For ordinary cold professor
outreach, keep it low:

- first 3 sending days: `3` to `5`
- after clean sends: `8` to `10`
- later cap: `15` to `20`

Change this in `Relay Config`, not in code.

## Ledger Sync

The Google Sheet becomes the source of truth for cloud-side sends. Before any
future local send or local schedule, export the `Relay Queue` sheet as CSV and
import the sent rows locally:

```powershell
npm.cmd run campaign:sheet-import-sent -- --input "C:\path\to\Relay Queue.csv"
```

For one campaign:

```powershell
npm.cmd run campaign:sheet-import-sent -- --input "C:\path\to\Relay Queue.csv" --campaign <slug>
```

Local preflight cannot see Sheet-only sends until this sync happens.

## Clear Or Remove

To clear the queue and remove the triggers:

```javascript
clearRelayQueue()
```

This does not delete local campaigns, local ledgers, spreadsheets, or templates.
