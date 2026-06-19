# Future Sending Plan

This plan is for professor research outreach. Do not use it for roof-cleaning,
battlebots, drones, or any other project without re-checking the project ledger
and message template.

## Source Of Truth

Before sending any batch, check:

1. `ledgers/global-sent-emails.tsv`
2. `research/ledgers/email-send-ledger.tsv`
3. `research/review/next-50-professor-draft-review.tsv`

Do not send to addresses already in the global sent ledger. Do not send rows
marked `already_sent` or `duplicate_in_project`. Do not send rows where
`include` is `no`.

## Current Professor Template Rules

Subject:

```text
Lab Research + Stanford + High School Student
```

Signature must include:

```text
Aaroh Kandhare
akandy@stanford.edu
https://aarohkandy.github.io/
```

Keep messages plain text, short, specific, and honest. Avoid fake urgency,
misleading reply-style subjects, heavy formatting, excessive links, emojis,
em dashes, and generic AI-sounding phrasing.

## Safest Schedule

Never send a burst such as 50 emails in one minute. Do not schedule a future
burst either. Send at a steady, human-looking pace.

Recommended ramp:

- Next sending day: 10 to 15 emails total.
- Wait at least 24 hours and check Gmail for bounces, warnings, and replies.
- If clean, next 2 sending days: 15 to 20 emails per day.
- If still clean, following days: 20 to 30 emails per day.
- Treat 50 emails per day as a later ceiling, only after several clean days.

Relay has a scheduler command for this cadence. Preview before saving jobs:

```powershell
npm.cmd run campaign:preflight -- --campaign <slug> --count 50 --start-date 2026-05-19
npm.cmd run campaign:schedule-plan -- --campaign <slug> --count 50 --start-date 2026-05-19 --preview
```

Create the future schedule only after reviewing the preview:

```powershell
npm.cmd run campaign:schedule-plan -- --campaign <slug> --count 50 --start-date 2026-05-19
```

For the full professor list, use the smart ramp planner:

```powershell
npm.cmd run campaign:schedule-smart-plan -- --campaign <slug> --count <pending> --start-date 2026-05-25 --preview
npm.cmd run campaign:schedule-smart-plan -- --campaign <slug> --count <pending> --start-date 2026-05-25
```

For the current higher-throughput non-Stanford plan, use the Google Sheet
executor instead of Windows:

```powershell
npm.cmd run campaign:sheet-fast-plan -- --preview
npm.cmd run campaign:sheet-fast-plan -- --drive-attachment-ids <google-drive-file-id>
```

This excludes `@stanford.edu`, uses Apps Script under `aarohkandy@gmail.com`,
includes weekends, skips common US holidays, uses a three-week ramp of
`45, 50, 55, then 50-60/day` with a `60/day` Apps Script cap, and writes a
Claude review packet beside the JSON queue. Before resuming the Sheet trigger,
cancel old local Windows jobs:

```powershell
npm.cmd run campaign:schedule-cancel-campaign -- --campaign research-professors-impact-practice-2026-05-18 --yes
```

Smart plan behavior:

- skips weekends and common US holidays unless explicitly overridden
- ramps daily volume from 15 to 40 emails per eligible weekday
- schedules one one-email job per recipient
- adds seconds jitter and avoids neat minute/second marks such as `10:05:30`
- uses a deterministic seed so preview and saved jobs match
- relies on the hidden Windows checker to wake and start due jobs

If the computer is off or blocked long enough for jobs to miss their send
window by more than five minutes, Relay rolls the pending queue forward into
the next safe weekday sending window while preserving the planned gaps. It
starts at most one job per checker pass, so missed jobs are delayed instead of
burned or caught up in a burst.

The same command arguments produce the same randomized plan because Relay uses a
plan seed. To get a different randomized layout, pass a different `--seed`.
Use the same `--seed` for preview and final scheduling if you choose one.

Defaults:

- `--min-batch 10`
- `--max-batch 15`
- `--min-gap 7m`
- `--max-gap 12m`
- `--window-start 08:00`
- `--window-end 17:00`
- weekends skipped unless `--include-weekends` is passed
- optional `--seed <text>` for repeatable randomization

The command creates one scheduled one-email job per recipient. The hidden
Windows checker starts each due job in the background.
Both `campaign:schedule-plan` and the actual sender refuse selected recipients
that already appear in `ledgers/global-sent-emails.tsv`.

Spacing:

- Randomize each gap.
- Use 7 to 12 minutes between emails for normal batches.
- Use 5 to 10 minutes only after the account has had several clean sending days.
- Spread the batch over multiple hours.

Time window:

- Prefer weekday daytime.
- For US academic outreach, use roughly 9:00 AM to 3:30 PM recipient-local time.
- Avoid late-night, early-morning, or identical minute marks.

Stop conditions:

- Any Gmail quota, throttle, suspicious-activity, auth, or deferral warning.
- Any spike in bounces.
- Any recipient asks not to be contacted.
- Multiple negative replies.
- Any reason to suspect the list or template is wrong.

If any stop condition happens, pause at least 24 hours, reduce the next batch,
and clean the source list before continuing.

## Monitoring

After each batch:

- Check `campaigns/<slug>/out/failed.csv`.
- Check Gmail for bounces and warnings.
- Update `research/ledgers/email-send-ledger.tsv` for successful real sends.
- Confirm `ledgers/global-sent-emails.tsv` contains every successful real send.
- Keep `aarohkandy@gmail.com` test sends out of sent ledgers.

## Source Guidance

Google says to avoid bursts, start with low sending volume, increase volume
slowly, and monitor spam rate, reputation, server responses, bounces, and
deferrals. Google also says Gmail personal accounts are limited to 500 sent
messages per day, but that limit is not a safe outreach target.
For the Google Sheet executor under a personal `gmail.com` account, Apps Script
lists `100` email recipients per day, so the fast professor plan caps at `60`
per day and leaves room for normal mail, summaries, and quota drift.
When every selected row has a recorded Gmail draft, the fast Sheet queue can use
`sendMode=draft`; Apps Script then sends the matching existing Gmail draft, which
preserves the resume attachment already saved in the draft.

Useful references:

- Gmail sending limits: https://support.google.com/mail/answer/22839
- Google sender guidelines: https://support.google.com/a/answer/81126
- Google sender guidelines FAQ: https://support.google.com/a/answer/14229414
- Apps Script quotas: https://developers.google.com/apps-script/guides/services/quotas
- Gmail Postmaster Tools: https://support.google.com/mail/answer/14668346
- Twilio SendGrid IP warmup: https://www.twilio.com/docs/sendgrid/ui/sending-email/warming-up-an-ip-address
- Postmark delivery troubleshooting: https://postmarkapp.com/support/article/troubleshooting-email-delivery-issues
