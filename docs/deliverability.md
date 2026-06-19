# Gmail Deliverability Checklist

Relay can send and pace messages, but it cannot guarantee inbox placement. Gmail
uses recipient feedback, invalid-address/bounce behavior, sender history,
content, and authentication signals.

## Defaults Relay Enforces

- One recipient per email.
- Test send required before campaign approval.
- Campaign approval is invalidated after template or recipient CSV content changes.
- Max `100/hour`.
- Max `250/day`, below Gmail's published personal-account `500/day` limit.
- Campaign pauses on Gmail auth, quota, throttling, deferral, or connection errors.
- Invalid rows are skipped into `out/failed.csv`.
- Already-sent rows are never sent again unless reset manually.

## Before Sending

- Use a list of people where the message is personally relevant.
- Verify recipient emails before adding them to `recipients.csv`.
- Preview multiple rows, especially rows with unusual names or custom fields.
- Send a test to yourself and inspect subject, body, signature, and attachment.
- Keep the sender identity consistent: same Gmail account, same name, same reply-to.
- Avoid misleading subject lines or pretending the message is something it is not.

## Message Content

- Keep it plain text and specific.
- Use `{{specific_work}}` or similar per-person context so each email is actually
  relevant.
- Avoid URL shorteners, excessive links, all-caps claims, and salesy punctuation.
- If the message is commercial or broad outreach, include a simple opt-out line.
- Attach only necessary files. A resume PDF is fine for a small personal-outreach
  campaign, but avoid large or suspicious attachments.

## Sending Volume

- For a personal Gmail account, start small even though Gmail publishes a 500/day
  limit.
- Recommended first professor-outreach day: 10-15 messages.
- Normal ceiling in Relay: 250/day and 100/hour.
- Current fast Sheet professor plan ceiling: 60/day through Apps Script, below
  the personal Apps Script 100-recipient/day quota.
- If any quota, throttle, or suspicious-activity error appears, stop for at least
  24 hours and reduce the next run.

## After Sending

- Watch for bounces in Gmail.
- Remove bounced or wrong addresses before continuing.
- Do not keep sending to people who ask not to be contacted.
- If many messages go unanswered or bounce, pause and improve the list before
  sending more.

## References

- Gmail Help: [Limits for sending and getting mail](https://support.google.com/mail/answer/22839)
- Google Workspace Admin Help: [Email sender guidelines](https://support.google.com/mail/answer/81126)
- Gmail Help: [Postmaster Tools dashboards](https://support.google.com/mail/answer/14668346)
