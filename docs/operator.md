# Relay Operator Guide

This is the full command guide. Use PowerShell from the repo folder:

```powershell
cd C:\Users\arvin\Downloads\email_things
```

## 1. Files You Edit

Each campaign lives in:

```text
campaigns/<campaign-slug>/
```

Edit these:

```text
recipients.csv
template.subject.txt
template.body.txt
config.json
```

Do not normally edit these:

```text
state.json
logs/events.jsonl
out/sent.csv
out/failed.csv
```

Those are tracking files.

## 2. Create A Campaign

```powershell
npm.cmd run campaign:new -- --name "MIT Professor Outreach"
```

This creates a slug like `mit-professor-outreach`.

## 3. Add Recipients

Paste rows into `recipients.csv`.

Required columns:

```csv
email,name,personal_name
```

Extra columns are allowed. Example:

```csv
email,name,personal_name,specific_work
prof@example.edu,Jane Smith,Professor Smith,soft robotics locomotion
```

Use extra columns in the template like this:

```text
I came across {{specific_work}}.
```

Spreadsheet tab-paste and normal comma CSV both work.

## 4. Edit The Template

Subject:

```text
template.subject.txt
```

Body:

```text
template.body.txt
```

Variables use double braces:

```text
Hello {{personal_name}},
```

## 5. Attach A Resume

In `config.json`, set:

```json
"attachments": [
  "C:\\Users\\arvin\\Downloads\\Aaroh_Kandhare_Resume.pdf"
]
```

## 6. Validate And Preview

```powershell
npm.cmd run campaign:validate -- --campaign mit-professor-outreach
npm.cmd run campaign:preview -- --campaign mit-professor-outreach --row 1
```

Validation catches:

- missing required columns
- invalid emails
- duplicate emails
- template variables missing from the CSV

## 7. Send A Practice Email To Yourself

```powershell
npm.cmd run campaign:test -- --campaign mit-professor-outreach --row 1 --to aarohkandy@gmail.com
```

Important:

- This renders row 1.
- It sends only to the `--to` address.
- The test email subject is prefixed like `[TEST row 1]` and the body names the
  original recipient. This keeps Gmail from grouping the self-test into the same
  Inbox conversation as later real sends.
- It does not mark the row as sent.
- It resets approval, so approve again after the final test.

To test five rows to yourself:

```powershell
foreach ($row in 1..5) {
  npm.cmd run campaign:test -- --campaign mit-professor-outreach --row $row --to aarohkandy@gmail.com
  Start-Sleep -Seconds 3
}
```

To schedule practice emails to yourself without keeping Codex open:

```powershell
npm.cmd run campaign:schedule-test -- --campaign mit-professor-outreach --rows 1-10 --to aarohkandy@gmail.com --at "2026-05-19 09:00" --every 1m
```

Scheduled practice jobs still use the local Gmail account from `.env.local` and
the CLI refuses any account or test recipient except `aarohkandy@gmail.com`.
They do not mark rows as real sent. They show `completed` only after Gmail
accepts the test email; if SMTP times out or cannot connect, they show `failed`
and Gmail Sent will not change.

## 8. Approve

```powershell
npm.cmd run campaign:approve -- --campaign mit-professor-outreach
```

## Create Gmail Drafts Without Sending

Use this when you want Gmail drafts for the remaining pending recipients:

```powershell
npm.cmd run campaign:draft -- --campaign mit-professor-outreach
```

To limit the number:

```powershell
npm.cmd run campaign:draft -- --campaign mit-professor-outreach --count 5
```

Draft creation uses Gmail IMAP with `.env.local`, writes messages into Gmail's
Drafts mailbox, and does not send or update sent ledgers. Relay records created
drafts in `campaigns/<slug>/out/drafts.csv` so rerunning the command skips rows
that already have drafts.

Approval is required before any real send. If the template or recipient CSV
content changes, approve again after another test.

## 9. Preflight

Run preflight before any live send or future schedule:

```powershell
npm.cmd run campaign:preflight -- --campaign mit-professor-outreach --count 50
```

For a randomized future plan, include the start date:

```powershell
npm.cmd run campaign:preflight -- --campaign mit-professor-outreach --count 50 --start-date 2026-05-19
```

Preflight checks approval, paused state, validation, attachments, pending row
count, the global sent ledger, the first selected recipients, rendered subjects,
and schedule batch sizes/times when `--start-date` is passed. A `STOP` result
means nothing should be sent or scheduled.

## 10. Send Now In The Background

One email every two minutes:

```powershell
npm.cmd run campaign:send -- --campaign mit-professor-outreach --count 100 --every 2m --daemon
```

Or use total time:

```powershell
npm.cmd run campaign:send -- --campaign mit-professor-outreach --count 100 --over 200m --daemon
```

Relay enforces:

- max `100/hour`
- max `250/day`
- one recipient per email
- successful real sends append to `ledgers/global-sent-emails.tsv`
- no resend of rows already in `out/sent.csv`
- no send to addresses already in `ledgers/global-sent-emails.tsv`

## 11. Schedule For Later

Preferred when the laptop should not be responsible for timing:

```powershell
npm.cmd run campaign:sheet-plan -- --campaign mit-professor-outreach --count 10 --start-date 2026-05-22 --at 09:15 --every 12m
```

Then load the generated JSON into the Google Sheet + Apps Script runner in
`docs/cloud-scheduler.md`. That runner sends from `aarohkandy@gmail.com`,
starts paused, requires row approval, and keeps working when this computer is
offline.

Install the local Windows checker once:

```powershell
npm.cmd run schedule:install
```

Relay installs a hidden one-shot task for the exact next pending job and a
hidden once-per-minute heartbeat as backup. Both run through `wscript.exe` and
`scripts/run-due-jobs-hidden.vbs`, so checks should stay hidden and should not
steal focus. The tasks also use `WakeToRun=True`, so Windows may wake for the
checker when wake timers are enabled, and the heartbeat runs once at Windows
logon for reboot/dead-battery recovery. If due jobs exist but Gmail SMTP is not
reachable yet after wake, the checker leaves them pending and tries again on the
next pass.

Schedule an approved campaign:

```powershell
npm.cmd run campaign:schedule -- --campaign mit-professor-outreach --count 100 --every 2m --at "2026-05-19 13:20"
```

Use local 24-hour time for `--at`.

List scheduled jobs:

```powershell
npm.cmd run campaign:schedule-list
```

Check scheduler health:

```powershell
npm.cmd run schedule:health
```

For the safer professor cadence, preview a randomized multi-day plan first:

```powershell
npm.cmd run campaign:schedule-plan -- --campaign mit-professor-outreach --count 50 --start-date 2026-05-19 --preview
```

If the preview looks good:

```powershell
npm.cmd run campaign:schedule-plan -- --campaign mit-professor-outreach --count 50 --start-date 2026-05-19
```

The plan command defaults to batches of 10 to 15, 7 to 12 minute randomized
gaps, and an 8 AM to 5 PM local sending window.
Preview and save use the same randomized times when the command arguments match.
Pass `--seed <text>` to choose or change the random plan.
The schedule commands run the same preflight duplicate checks before saving jobs.
Every schedule, cancel, and due-job run refreshes the exact next-run task from
the current queue.
If the computer misses scheduled one-email jobs by more than a few minutes,
Relay rolls the pending queue forward into the next safe weekday sending window
while preserving planned gaps. Missed jobs are delayed instead of burned or
caught up in a burst.

For the large professor list, use the smart ramp command:

```powershell
npm.cmd run campaign:schedule-smart-plan -- --campaign mit-professor-outreach --count 1220 --start-date 2026-05-25 --preview
npm.cmd run campaign:schedule-smart-plan -- --campaign mit-professor-outreach --count 1220 --start-date 2026-05-25
```

It schedules one one-email job per recipient, skips weekends and common US
holidays, ramps daily volume, adds seconds jitter, avoids neat timestamp marks,
and uses the same hidden Windows checker.

Cancel a pending job:

```powershell
npm.cmd run campaign:schedule-cancel -- --id <job-id>
```

## 12. Check Status

```powershell
npm.cmd run campaign:status -- --campaign mit-professor-outreach
```

Progress files:

```text
ledgers/global-sent-emails.tsv
campaigns/<slug>/out/sent.csv
campaigns/<slug>/out/failed.csv
campaigns/<slug>/logs/events.jsonl
```

Scheduler files:

```text
scheduler/jobs.json
scheduler/logs/checker.out.log
scheduler/logs/checker.err.log
```

## 13. Pause Or Resume

Pause:

```powershell
npm.cmd run campaign:pause -- --campaign mit-professor-outreach --reason "Checking replies"
```

Resume:

```powershell
npm.cmd run campaign:resume -- --campaign mit-professor-outreach
```

Relay also pauses automatically on Gmail auth errors, quota errors, throttling,
or repeated connection failures.
