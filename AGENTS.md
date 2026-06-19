# Agent Notes

This repo is a local Gmail campaign sender. The CLI is the active interface.

The Windows scheduled checker is intentionally hidden. `RelayEmailScheduler`,
`RelayEmailSchedulerNext`, and all `RelayEmailJob_*` one-shot job tasks must
launch `scripts/run-due-jobs-hidden.vbs` with:

```text
wscript.exe //B //NoLogo "...\\scripts\\run-due-jobs-hidden.vbs"
```

Do not point the scheduled task directly at `powershell.exe`. Even with
`-WindowStyle Hidden`, direct PowerShell scheduled-task launches can briefly
flash a console window or steal focus. The VBS wrapper has no console and starts
`scripts/run-due-jobs.ps1` with `windowStyle=0`, `-WindowStyle Hidden`, and
`-NonInteractive`, preserving exit codes and logs. The scheduled task settings
should also have `Hidden=True`. Due campaign workers are spawned from
`src/sender.ts` with `windowsHide: true`; keep that option on any future Windows
background process. Scheduled tasks should set `WakeToRun=True` so Windows may
wake for the checker when wake timers are enabled. `RelayEmailScheduler` should
include both a once-per-minute trigger and an at-logon trigger.
`RelayEmailSchedulerNext` is a one-shot task armed for the exact next pending
job time, `RelayEmailJob_*` tasks are one-shot tasks armed for every pending
job's exact timestamp, and schedule/cancel/auto-reschedule paths should refresh
both sets of exact tasks.

Only interact with `aarohkandy@gmail.com` for Gmail account access in this repo.
Do not use any other Gmail account. The local CLI now
refuses to use any `GMAIL_USER` or `TEST_EMAIL` other than
`aarohkandy@gmail.com`. Practice sends go only to `aarohkandy@gmail.com`. Real
sends require validation, preview, practice send, approval, and explicit user
permission.
Practice sends must keep the `[TEST row X]` subject prefix from
`src/test-message.ts`; without it, Gmail can thread self-tests into the same
Inbox conversation as real outbound sends and make sent mail appear in Inbox.
Practice sends can be scheduled with `campaign:schedule-test`; those jobs still
send only to `aarohkandy@gmail.com` and do not update real sent ledgers.
Gmail drafts can be created with `campaign:draft`; this uses IMAP with the
local `aarohkandy@gmail.com` app password, appends messages to Gmail Drafts, and
does not send or update sent ledgers. It records local draft rows in
`out/drafts.csv` to avoid duplicate draft creation.
`campaign:status` includes `Drafted` and `Not sent or drafted`; use `Not sent
or drafted` to see whether more drafts still need to be created. Gmail can close
the IMAP socket after a successful draft run, so cleanup must tolerate
`ECONNRESET` during logout without treating already-recorded drafts as failed.
Scheduled practice sends must end as `completed` only after the test command
exits successfully; if SMTP fails, keep the job as `failed` so the user can see
why Gmail Sent did not change.
On 2026-05-18, local SMTP to Gmail failed before auth with `ENETUNREACH` on
ports 465 and 587. Do not use the Gmail connector in this project unless the
user explicitly confirms it is authenticated as `aarohkandy@gmail.com`. The
connector used for that practice run was authenticated as a different Gmail
account, which is forbidden for this project.
Professor outreach subject must be
`Lab Research + Stanford + High School Student`. Professor outreach
signatures should include `https://aarohkandy.github.io/` after
`akandy@stanford.edu`.
Use `campaign:draft-delete -- --campaign <slug> --yes` before regenerating
campaign drafts after template or recipient changes; it deletes only the Gmail
draft UIDs recorded in that campaign's `out/drafts.csv`, backs up that ledger,
resets it, and does not send.
Follow `docs/future-sending-plan.md` for professor outreach pacing. In short:
never burst-send, use randomized multi-minute gaps, ramp slowly, and stop on
bounces, Gmail warnings, throttling, or negative replies.
Use `campaign:schedule-plan` for this cadence. Always run it with `--preview`
first, then only save the schedule after the user approves the planned times.
If local Wi-Fi blocks SMTP or laptop timing reliability matters, use
`campaign:sheet-plan` and `apps-script/relay-cloud-scheduler/` to move the
due-send loop into a Google Sheet + Apps Script under `aarohkandy@gmail.com`.
This exports a queue only; it does not send until Aaroh loads it, reviews the
Sheet, runs `approveRelayQueue()`, installs the trigger, and runs
`resumeRelay()`.
For the current faster professor outreach run, use `campaign:sheet-fast-plan`
instead of Windows scheduling. It defaults to
`research-professors-impact-practice-2026-05-18`, excludes `@stanford.edu`,
includes weekends, skips common US holidays, and uses a three-week ramp of
`45, 50, 55, then 50-60/day` with a `60/day` Apps Script cap. It writes a
Claude review packet. When every selected row has a recorded Gmail draft, it can
export in `draft` send mode and send those existing drafts with their saved
attachments; otherwise real queue export with local campaign attachments
requires Google Drive attachment IDs. Cancel old pending Windows jobs with
`campaign:schedule-cancel-campaign -- --campaign <slug> --yes` before resuming
the Sheet queue.
Run `campaign:preflight` before any real send or saved schedule. Preflight
checks approval, validation, attachments, pending count, selected recipients,
rendered subjects, schedule windows, and the global sent ledger.
The exact next-run task should fire at the next pending timestamp; the
once-per-minute checker remains a fallback and runs due-job checks twice per
wake, about 30 seconds apart. If pending jobs are more than five minutes late,
Relay must roll the pending queue forward into the next safe weekday sending
window while preserving planned gaps; do not fail missed jobs or catch up in a
burst. Use `schedule:health` to inspect pending, due, overdue, failed, and next
safe-window state. The checker should leave due jobs pending until
`smtp.gmail.com:465` is reachable, because Wi-Fi can come back after Windows
wakes. Keep that hidden VBS/PowerShell path intact.

Project source files and dedupe ledgers are intentionally separate:

- Global sent ledger: `ledgers/global-sent-emails.tsv`
- `research/source-files/` and `research/ledgers/email-send-ledger.tsv`
- `roof-cleaning/source-files/` and `roof-cleaning/ledgers/email-send-ledger.tsv`
- `battlebots/` exists, but no downloaded files have been classified there yet.

Before creating or sending any campaign from a spreadsheet, check both
`ledgers/global-sent-emails.tsv` and the matching project ledger. Do not send an
address already listed in the global sent ledger. Do not send entries marked
`already_sent` or `duplicate_in_project`. Skip or manually research entries
marked `no_email_on_file`. Relay automatically appends successful real sends to
the global sent ledger through `appendSent()` and now refuses selected addresses
already present in that ledger before sending or scheduling. Project ledgers
still need to be updated after a real send. Do not append test sends. Do not mix
ledgers or source spreadsheets between projects.
