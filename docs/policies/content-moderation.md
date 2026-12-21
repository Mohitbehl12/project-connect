# Content Moderation Policy (draft)

## Sources of work

1. Member reports. There are 14 categories, each with a case number (KN-R-YYYY-XXXXXX), and members can track status in Safety.
2. Automated screening: messages, profile text and photos.
3. Formal complaints to the Grievance Officer.
4. Requests from authorities.

## Priority and review targets

Targets are set in `REPORT_REVIEW_HOURS` (`src/lib/constants.ts`):

| Priority | Categories | Review within |
|---|---|---|
| Critical | Possible minor, threats, sexual misconduct, intimate-image abuse, impersonation, "I feel unsafe" | 2 hours |
| High | Harassment, scam, fraud | 24 hours |
| Medium | Unwanted contact, fake profile, inappropriate content | 3 days |
| Low | Spam, other | 7 days |

- **Staff view:** Admin → Reports shows "Due in / Overdue" on every open report.
- **Member view:** the reporter is told "as a priority" (critical) or "usually within …" (a target, not a guarantee).
- **Interim takedown (automatic):** a report of intimate-image abuse or impersonation immediately withholds the reported photo, voice or video message from both people (the file is kept as evidence) and restricts the reported profile (hidden from Discover, no new contact). If staff dismiss the report, both are undone automatically unless another open report of the same kind still applies. The IT Rules (r.2(1B), 2026) say removal done in compliance with them does not cost the platform its safe harbour.
- **Quality view:** Admin → Privacy & compliance → Moderation quality shows on-time rates and median hours.

Legal backstops in India (IT Rules 2021, as amended by the IT Amendment Rules 2026, in force 20 February 2026):
- Acknowledge grievances at once (we do it automatically) and resolve them within **7 days** (was 15) (r.3(2)(a)).
- Act on complaints about intimate images, nudity, morphed images or impersonation within **2 hours** (was 24) (r.3(2)(b)). The interim takedown above does this automatically.
- Act on other complaints about unlawful content within **36 hours** (was 72) (r.3(2)(a)).
- Remove content within **3 hours** of a court order or a reasoned notice from an authorised government officer (was 36) (r.3(1)(d)). **Needs owner:** someone reachable at all hours who can suspend the account or remove the content in Admin, and a monitored inbox for orders.
- Remind members of the rules, Privacy Policy and Terms, and the consequences of breaking them, at least **every 3 months** (was yearly) (r.3(1)(c)). Done automatically by the scheduled job (`src/lib/rulesReminder.ts`); each reminder is in the audit log.

## Who reviews

- Moderators (`reports.resolve`) decide reports.
- Moderators see reported messages only (`messages.view_reported`), never whole inboxes.
- Every view of private records is logged, and an unusual number of views alerts super admins.

## Evidence and legal holds

- Reported chats are kept for 365 days after the chat ends (`retention.reportedChatDays`).
- A legal hold (Admin → Privacy & compliance) stops purges and makes account deletion anonymise instead.
- Removed content is preserved for 180 days for investigation (IT Rules r.3(1)(g)) unless a hold extends it.

## Emergencies

- Twofold does not contact emergency services automatically.
- Members are told to call 112 (India), 911 (US) or 999 (UK) first.
- If a moderator sees a credible, imminent threat to life:
  - the case goes to the named safety lead;
  - the safety lead may disclose the minimum necessary data to police, as the Privacy Policy and Safety Policy describe;
  - each disclosure is recorded in the audit log with its legal basis.

## Child safety

- Confirmed minor → ban, hold, end all chats.
- Sexual content involving a minor, or an adult soliciting a minor:
  - preserve the evidence;
  - do not forward or copy the material;
  - report to the authorities — in India the police or cybercrime.gov.in (POCSO Act s.19–20; IT Act s.67B);
  - for US members, the NCMEC CyberTipline where US law applies.

**Needs owner:** the named person and written steps for this.

## Requests from authorities

- Verify the request is genuine and lawful (IT Rules r.3(1)(j): information within 72 hours of a lawful order).
- Disclose only what is asked.
- Record it in the audit log. Members are told unless the law forbids it.
