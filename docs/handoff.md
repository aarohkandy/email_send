# Handoff For Another Chat

This repo is a local Gmail sender. Do not use Outlook, Supabase, Next.js, or a
browser app. The active interface is the CLI.

Work from:

```powershell
cd C:\Users\arvin\Downloads\email_things
```

## Golden Rule

Practice sends go only to Aaroh:

```text
aarohkandy@gmail.com
```

Only use `aarohkandy@gmail.com` for Gmail account access in this repo. Do not
touch any other Gmail account. The CLI refuses any
`GMAIL_USER` or `TEST_EMAIL` except `aarohkandy@gmail.com`.

Real sends happen only after:

1. campaign validates
2. preview looks right
3. practice email is sent to Aaroh
4. campaign is approved
5. Aaroh explicitly asks for real sending or future scheduling

## Campaign Files

Each campaign is:

```text
campaigns/<slug>/
```

Edit:

```text
recipients.csv
template.subject.txt
template.body.txt
config.json
```

Do not manually edit tracking files unless Aaroh explicitly asks to reset a
campaign:

```text
state.json
logs/events.jsonl
out/sent.csv
out/failed.csv
```

## Recipient CSV

Required:

```csv
email,name,personal_name
```

Useful extra column:

```csv
specific_work
```

Extra columns can be used in templates as `{{column_name}}`.

## Normal Workflow

```powershell
npm.cmd run campaign:validate -- --campaign <slug>
npm.cmd run campaign:preview -- --campaign <slug> --row 1
npm.cmd run campaign:test -- --campaign <slug> --row 1 --to aarohkandy@gmail.com
npm.cmd run campaign:schedule-test -- --campaign <slug> --rows 1-10 --to aarohkandy@gmail.com --at "2026-05-19 09:00" --every 1m
npm.cmd run campaign:approve -- --campaign <slug>
npm.cmd run campaign:preflight -- --campaign <slug> --count <n>
```

Practice sends intentionally use a `[TEST row X]` subject and include the
original recipient in the body. Keep this behavior. It prevents Gmail from
threading self-tests into the same Inbox conversation as later real outbound
sends.
Scheduled practice sends use the same behavior and do not mark rows as real
sent. They should show `completed` only after Gmail accepts the practice email,
or `failed` if SMTP cannot connect.

If local SMTP fails with `ENETUNREACH`, do not switch to the Gmail connector
unless Aaroh explicitly confirms the connector is authenticated as
`aarohkandy@gmail.com`. On 2026-05-18, connector practice copies came from a
different Gmail account; that account is forbidden for this project.

Start an immediate background run:

```powershell
npm.cmd run campaign:send -- --campaign <slug> --count 100 --every 2m --daemon
```

Schedule a future run:

```powershell
npm.cmd run campaign:schedule -- --campaign <slug> --count 100 --every 2m --at "2026-05-19 13:20"
```

Preferred no-cloud-project executor when the laptop should not be responsible:

```powershell
npm.cmd run campaign:sheet-plan -- --campaign <slug> --count 10 --start-date 2026-05-22 --at 09:15 --every 12m
```

Then load the JSON into the Google Sheet + Apps Script runner in
`docs/cloud-scheduler.md`. Apps Script starts paused and does not send until the
Sheet rows are approved and `resumeRelay()` is run under `aarohkandy@gmail.com`.

For professor outreach, prefer the slow randomized plan command and always
preflight and preview before saving:

```powershell
npm.cmd run campaign:preflight -- --campaign <slug> --count 50 --start-date 2026-05-19
npm.cmd run campaign:schedule-plan -- --campaign <slug> --count 50 --start-date 2026-05-19 --preview
npm.cmd run campaign:schedule-plan -- --campaign <slug> --count 50 --start-date 2026-05-19
```

## Local Scheduler

Install once:

```powershell
npm.cmd run schedule:install
```

The installed Windows tasks are named `RelayEmailScheduler`,
`RelayEmailSchedulerNext`, and `RelayEmailJob_<job id>`.
`RelayEmailJob_<job id>` is a one-shot task for each pending job's exact planned
timestamp; `RelayEmailSchedulerNext` is a one-shot task armed for the earliest
pending job time; `RelayEmailScheduler` wakes once per minute through
`scripts/run-due-jobs-hidden.vbs` as backup and also runs once at Windows logon.
The PowerShell runner checks once immediately and once again 30 seconds later.
All tasks use `wscript.exe` plus hidden, non-interactive PowerShell. Keep that
indirection in place; direct `powershell.exe` scheduled-task actions can briefly
flash a terminal and steal focus from the user. Task settings should have
`Hidden=True` and `WakeToRun=True`. Due campaign workers are spawned from Node
with `windowsHide: true`. The checker should leave due jobs pending if
`smtp.gmail.com:465` is not reachable yet after wake or reboot, and schedule,
cancel, and auto-reschedule paths should refresh both the next-run task and the
per-job tasks. The hidden runner uses a local lock file so overlapping exact
triggers do not start duplicate due-job checks.

Check scheduled jobs:

```powershell
npm.cmd run campaign:schedule-list
```

Health summary:

```powershell
npm.cmd run schedule:health
```

Manual due-job check:

```powershell
npm.cmd run schedule:run-due
```

Remove the Windows scheduled task:

```powershell
npm.cmd run schedule:uninstall
```

This removes `RelayEmailScheduler`, `RelayEmailSchedulerNext`, and all
`RelayEmailJob_*` tasks.

## Status And Logs

```powershell
npm.cmd run campaign:status -- --campaign <slug>
```

Read:

```text
ledgers/global-sent-emails.tsv
campaigns/<slug>/out/sent.csv
campaigns/<slug>/out/failed.csv
campaigns/<slug>/logs/events.jsonl
scheduler/jobs.json
```

## Safety Defaults

Relay enforces:

- `100/hour` max
- `250/day` max
- one recipient per email
- successful real sends append to `ledgers/global-sent-emails.tsv`
- already sent rows are not resent
- global sent ledger matches are blocked before sending or scheduling
- fatal Gmail errors pause the campaign
- scheduled jobs start the existing background sender and then exit
- the due-job checker starts at most one due job per pass and rolls stale
  missed jobs into safe weekday sending windows while preserving planned gaps
  instead of burning them or catching up in a burst
- the Windows checker stays quiet and hidden when no jobs are due, so idle disk
  use is tiny and no terminal should appear
