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
npm.cmd run campaign:schedule-test -- --campaign example-campaign --rows 1-10 --to aarohkandy@gmail.com --at "2026-05-19 09:00" --every 1m
npm.cmd run campaign:approve -- --campaign example-campaign
npm.cmd run campaign:preflight -- --campaign example-campaign --count 100
npm.cmd run campaign:send -- --campaign example-campaign --count 100 --every 2m --daemon
```

## Future Send Flow

Install the local checker once:

```powershell
npm.cmd run schedule:install
```

Then schedule an approved campaign:

```powershell
npm.cmd run campaign:schedule -- --campaign example-campaign --count 100 --every 2m --at "2026-05-19 13:20"
```

The computer checks about every 30 seconds and starts due jobs in the background.
The installed checker uses a hidden, no-console Windows Script Host wrapper, so
the minute check should stay hidden and should not steal focus.

For slower professor outreach, preview and then save a randomized plan:

```powershell
npm.cmd run campaign:preflight -- --campaign example-campaign --count 50 --start-date 2026-05-19
npm.cmd run campaign:schedule-plan -- --campaign example-campaign --count 50 --start-date 2026-05-19 --preview
npm.cmd run campaign:schedule-plan -- --campaign example-campaign --count 50 --start-date 2026-05-19
```

Preflight and the sender both check `ledgers/global-sent-emails.tsv`. If an
address was already sent in any campaign, Relay stops before sending or saving
new scheduled jobs.
