# Local Scheduler

Relay can schedule a campaign for the future without Codex staying open.

It uses Windows Task Scheduler. The installed task wakes once per minute, runs a
small checker script, checks immediately and again 30 seconds later, starts any
due campaign in the background, and exits. If no jobs are due, it stays quiet
and does not write a new log entry.

The task intentionally launches through `scripts/run-due-jobs-hidden.vbs` with
`wscript.exe //B //NoLogo`, not directly through `powershell.exe`. That wrapper
has no console window of its own and starts `scripts/run-due-jobs.ps1` with
`windowStyle=0`, `-WindowStyle Hidden`, and `-NonInteractive`, so the
once-per-minute check should not flash a terminal, steal focus, or pull the
mouse away from whatever Aaroh is doing. The scheduled task is also registered
with `Hidden=True`. If a due job starts a campaign worker, that worker is also
spawned with `windowsHide: true`.

## Install Once

```powershell
cd C:\Users\arvin\Downloads\email_things
npm.cmd run schedule:install
```

This creates a Windows scheduled task named:

```text
RelayEmailScheduler
```

It runs while the Windows user is logged in. It does not keep a big app open.
Its task action should look like this:

```text
wscript.exe //B //NoLogo "...\\scripts\\run-due-jobs-hidden.vbs"
```

## Schedule A Campaign

The campaign must already be:

- valid
- tested
- approved
- not paused
- clean in `campaign:preflight`

Example:

```powershell
npm.cmd run campaign:schedule -- --campaign mit-professor-outreach --count 100 --every 2m --at "2026-05-19 13:20"
```

This means:

- start on May 19, 2026 at 1:20 PM local time
- send 100 pending rows
- wait two minutes between each email
- run in the background

Use 24-hour local time:

```text
YYYY-MM-DD HH:mm
```

You can also use an explicit timezone:

```powershell
npm.cmd run campaign:schedule -- --campaign mit-professor-outreach --count 100 --every 2m --at "2026-05-19T13:20:00-07:00"
```

## Schedule A Slow Outreach Plan

For professor outreach, prefer the randomized plan command. It schedules one
email at a time, in daily batches of 10 to 15, with randomized 7 to 12 minute
gaps inside the local 8 AM to 5 PM window.

Preview first:

```powershell
npm.cmd run campaign:preflight -- --campaign mit-professor-outreach --count 50 --start-date 2026-05-19
npm.cmd run campaign:schedule-plan -- --campaign mit-professor-outreach --count 50 --start-date 2026-05-19 --preview
```

Save the schedule:

```powershell
npm.cmd run campaign:schedule-plan -- --campaign mit-professor-outreach --count 50 --start-date 2026-05-19
```

The preview and saved schedule match when the command arguments match. Relay
uses a plan seed for repeatable randomization; pass `--seed <text>` if you want
to choose the seed yourself.
Before saving jobs, `schedule` and `schedule-plan` run preflight checks for
validation, approval, pending count, attachments, and global duplicate sends.

## Schedule Practice Emails To Yourself

Practice jobs render real campaign rows but send only to
`aarohkandy@gmail.com` with the `[TEST row X]` subject prefix and original
recipient note.

```powershell
npm.cmd run campaign:schedule-test -- --campaign mit-professor-outreach --rows 1-10 --to aarohkandy@gmail.com --at "2026-05-19 09:00" --every 1m
```

The local CLI refuses any Gmail sender or practice recipient except
`aarohkandy@gmail.com`. Scheduled practice jobs do not append to
`out/sent.csv` or `ledgers/global-sent-emails.tsv`.
Unlike real campaign jobs, a scheduled practice job waits for the test command
to finish before it changes status. It becomes `completed` only after Gmail
accepts the test email, and it becomes `failed` if SMTP cannot connect or the
send command errors.
The due-job checker starts at most one due send per minute. Jobs missed by more
than a few minutes are failed instead of being caught up in a burst.

Defaults can be overridden:

```powershell
npm.cmd run campaign:schedule-plan -- --campaign mit-professor-outreach --count 30 --start-date 2026-05-19 --min-batch 10 --max-batch 15 --min-gap 7m --max-gap 12m --window-start 08:00 --window-end 17:00
```

## Check Scheduled Jobs

```powershell
npm.cmd run campaign:schedule-list
```

Job statuses:

- `pending`: waiting for the scheduled time
- `started`: the checker started the background sender
- `completed`: a scheduled practice send finished successfully
- `cancelled`: cancelled before it ran
- `failed`: the checker tried to start it and hit an error

## Cancel A Pending Job

```powershell
npm.cmd run campaign:schedule-cancel -- --id <job-id>
```

Only pending jobs can be cancelled. Once a job starts, pause the campaign
instead:

```powershell
npm.cmd run campaign:pause -- --campaign mit-professor-outreach --reason "Stop scheduled send"
```

## Logs

The scheduler queue is here:

```text
scheduler/jobs.json
```

Checker logs are here:

```text
scheduler/logs/checker.out.log
scheduler/logs/checker.err.log
scheduler/logs/events.jsonl
```

Campaign send logs are still under:

```text
campaigns/<slug>/logs/events.jsonl
campaigns/<slug>/out/sent.csv
campaigns/<slug>/out/failed.csv
```

## Remove The Scheduler

```powershell
npm.cmd run schedule:uninstall
```

This removes the Windows scheduled task. It does not delete campaigns or logs.
