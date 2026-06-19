# Relay

Relay is a local Gmail campaign sender.

It does three things:

1. Stores each campaign as normal files under `campaigns/<slug>`.
2. Sends personalized Gmail messages from those files.
3. Can schedule a future campaign using a lightweight Windows scheduled task.

Start here:

- [docs/handoff.md](docs/handoff.md) for the exact workflow another chat should follow.
- [docs/operator.md](docs/operator.md) for all commands.
- [docs/scheduler.md](docs/scheduler.md) for future sends like Tuesday at 1:20 PM.
- [docs/cloud-scheduler.md](docs/cloud-scheduler.md) for the Google Sheets + Apps Script scheduler that does not need this computer online later.
- [docs/deliverability.md](docs/deliverability.md) for Gmail safety and inbox guidance.

## Setup

```powershell
npm.cmd install
copy .env.example .env.local
```

Fill in `.env.local`:

```env
GMAIL_USER=you@gmail.com
GMAIL_APP_PASSWORD=your-16-character-app-password
TEST_EMAIL=you@gmail.com
```

## Normal Send Flow

```powershell
npm.cmd run campaign:new -- --name "Example Campaign"
npm.cmd run campaign:validate -- --campaign example-campaign
npm.cmd run campaign:preview -- --campaign example-campaign --row 1
npm.cmd run campaign:test -- --campaign example-campaign --row 1 --to aarohkandy@gmail.com
npm.cmd run campaign:draft -- --campaign example-campaign --count 5
npm.cmd run campaign:schedule-test -- --campaign example-campaign --rows 1-10 --to aarohkandy@gmail.com --at "2026-05-19 09:00" --every 1m
npm.cmd run campaign:approve -- --campaign example-campaign
npm.cmd run campaign:preflight -- --campaign example-campaign --count 100
npm.cmd run campaign:send -- --campaign example-campaign --count 100 --every 2m --daemon
```

## Future Send Flow

For the most reliable no-cloud-project scheduling, use the Google Sheets queue:

```powershell
npm.cmd run campaign:sheet-plan -- --campaign example-campaign --count 10 --start-date 2026-05-22 --at 09:15 --every 12m
```

Then load the generated JSON into the Apps Script from
[docs/cloud-scheduler.md](docs/cloud-scheduler.md). The laptop can be offline
after the queue is loaded and resumed.

Install the local checker once:

```powershell
npm.cmd run schedule:install
```

Then schedule an approved campaign:

```powershell
npm.cmd run campaign:schedule -- --campaign example-campaign --count 100 --every 2m --at "2026-05-19 13:20"
```

The computer now arms a hidden one-shot Windows task for each pending job's
exact timestamp, plus a hidden next-job task and a once-per-minute heartbeat as
backups. All of them use the no-console Windows Script Host wrapper, so checks
should stay hidden and should not steal focus. The scheduled tasks are also
allowed to wake Windows for checks when wake timers are enabled.
If the checker catches missed pending jobs, Relay delays them into the next safe
weekday sending window while preserving the planned gaps.
It also runs once at Windows logon and waits for Gmail SMTP to be reachable
before starting due send workers.

Scheduler health:

```powershell
npm.cmd run schedule:health
```

For slower professor outreach, preview and then save a randomized plan:

```powershell
npm.cmd run campaign:preflight -- --campaign example-campaign --count 50 --start-date 2026-05-19
npm.cmd run campaign:schedule-plan -- --campaign example-campaign --count 50 --start-date 2026-05-19 --preview
npm.cmd run campaign:schedule-plan -- --campaign example-campaign --count 50 --start-date 2026-05-19
```

For the current faster non-Stanford professor list, use the Google Sheet queue:

```powershell
npm.cmd run campaign:sheet-fast-plan -- --preview
npm.cmd run campaign:sheet-fast-plan -- --drive-attachment-ids <google-drive-file-id>
```

It includes weekends, skips common US holidays, caps the Apps Script executor at
60/day, can use complete Gmail drafts with saved attachments instead of Drive
attachment IDs, and leaves the queue paused until the Sheet is reviewed,
approved, and resumed.

For slower local professor outreach, use the smart ramp plan. It creates one
one-email job per recipient, skips weekends and common US holidays, adds seconds
jitter, avoids neat minute/second marks, and ramps daily volume instead of
bursting:

```powershell
npm.cmd run campaign:schedule-smart-plan -- --campaign example-campaign --count 1220 --start-date 2026-05-25 --preview
npm.cmd run campaign:schedule-smart-plan -- --campaign example-campaign --count 1220 --start-date 2026-05-25
```

Preflight and the sender both check `ledgers/global-sent-emails.tsv`. If an
address was already sent in any campaign, Relay stops before sending or saving
new scheduled jobs.
