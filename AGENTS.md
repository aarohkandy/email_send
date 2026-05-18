# Agent Notes

This repo is a local Gmail campaign sender. The CLI is the active interface.

The Windows scheduled checker is intentionally hidden. `RelayEmailScheduler`
must launch `scripts/run-due-jobs-hidden.vbs` with:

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
background process.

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
Scheduled practice sends must end as `completed` only after the test command
exits successfully; if SMTP fails, keep the job as `failed` so the user can see
why Gmail Sent did not change.
On 2026-05-18, local SMTP to Gmail failed before auth with `ENETUNREACH` on
ports 465 and 587. Do not use the Gmail connector in this project unless the
user explicitly confirms it is authenticated as `aarohkandy@gmail.com`. The
connector used for that practice run was authenticated as a different Gmail
account, which is forbidden for this project.
Professor outreach subject must be
`High School Student + Stanford + Startup/Research`. Professor outreach
signatures should include `https://aarohkandy.github.io/` after
`akandy@stanford.edu`.
Follow `docs/future-sending-plan.md` for professor outreach pacing. In short:
never burst-send, use randomized multi-minute gaps, ramp slowly, and stop on
bounces, Gmail warnings, throttling, or negative replies.
Use `campaign:schedule-plan` for this cadence. Always run it with `--preview`
first, then only save the schedule after the user approves the planned times.
Run `campaign:preflight` before any real send or saved schedule. Preflight
checks approval, validation, attachments, pending count, selected recipients,
rendered subjects, schedule windows, and the global sent ledger.
The Windows checker wakes once per minute but runs due-job checks twice per
wake, about 30 seconds apart. Keep that hidden VBS/PowerShell path intact.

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
