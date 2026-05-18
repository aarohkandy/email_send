# Project Folders

Keep source lists and sent ledgers separated by project.

## Global Sent Ledger

- File: `ledgers/global-sent-emails.tsv`
- Purpose: cross-project record of every email address that has received a real
  send from Relay.
- Rule: check this before any campaign, even when the project-specific ledger
  says `not_sent`.
- Automation: Relay appends successful real sends to this file automatically
  from `src/store.ts`. Test sends are not recorded here.
- Enforcement: Relay blocks selected recipients already present in this file
  before a real send or saved schedule.

## Research

- Source files: `research/source-files/`
- Dedupe ledger: `research/ledgers/email-send-ledger.tsv`
- Current source: `engineering_professors_master.xlsx`
- Notes: professor/teacher outreach. Five MIT professor emails are already
  marked `already_sent` from the existing `professor-outreach-test` campaign.
  Ten more MIT professor emails were sent in `research-professors-batch-2` on
  2026-05-18 UTC and are marked `already_sent`.
- Future professor outreach should use the subject
  `High School Student + Stanford + Startup/Research` and include
  `https://aarohkandy.github.io/` at the end of the signature.
- Run `campaign:preflight` before sending or scheduling to verify selected
  recipients, rendered subjects, global duplicates, and schedule timing.
- On 2026-05-17, a newly downloaded `engineering_professors_master.xlsx` and two
  older `engineering_professors_50` downloads were checked against the research
  ledger. They contained no new unique emails, so they were archived under
  `research/source-files/duplicate-downloads/` and no ledger rows were added.
- Future professor sending cadence is documented in
  `docs/future-sending-plan.md`. Do not burst-send; use slow randomized spacing
  and ramp volume gradually.

## Roof Cleaning

- Source files: `roof-cleaning/source-files/`
- Dedupe ledger: `roof-cleaning/ledgers/email-send-ledger.tsv`
- Current sources:
  - `eastside_hoa_contacts.xlsx`
  - `roof_cleaning_companies_wa.xlsx`
  - `home_improvement_companies_wa.xlsx`
  - `apartments_multiunit_property_management_wa.xlsx`
- Notes: keep separate from research and battlebots. Rows marked
  `no_email_on_file` need manual lookup before sending.

## Battlebots

- Folder: `battlebots/`
- Current sources: none classified yet.

## Ledger Rules

Before using a spreadsheet for outreach, check the project ledger first.
Also check `ledgers/global-sent-emails.tsv` so an address is not repeated across
projects.

- `already_sent`: do not send again.
- `duplicate_in_project`: do not send this duplicate row.
- `not_sent`: available candidate, still validate before sending.
- `no_email_on_file`: skip unless a usable email is found and the ledger is
  updated.

After any real send, update that row to `already_sent` and fill `sent_at` plus
`campaign_or_reason`.
