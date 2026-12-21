# Privacy, safety and legal readiness

_Last updated: 21 December 2026_

This maps each section of the "Legal, privacy & safety-first requirements" brief to what Twofold does, where it is in the code, and what is still needed. **Nothing here means Twofold is "legally compliant" or "secure".** A qualified lawyer must review the legal documents, consent wording and country rules, and an independent firm must test security, before real members join. The app never makes those claims. Admin → Launch readiness tracks the sign-offs.

Status key: **Built** = working and covered by tests · **Partly** = works, with the gap stated · **Needs you** = needs a person, account or contract.

| # | Requirement | Status | How Twofold does it |
|---|---|---|---|
| 1 | Eligibility | Built | Date of birth at sign-up (under 18 refused) plus an "I'm 18+" box. A per-country minimum age is checked when the city/country is saved. Japan is set to "selfie check before liking". Bios, prompts and chat messages are screened for someone saying they are under 18 ("I'm 16", "class 11", Hindi phrasing), which opens a critical report for a person. Two independent signals (two members, or a member plus screening) hide the account for review. We collect no ID documents. See docs/policies/age-verification.md. |
| 2 | Consent | Built | `consents` table, append-only: what, when, version, source and IP. Terms, privacy, age and safety rules are recorded at sign-up. Marketing is optional and never pre-ticked. Camera, microphone, notifications and calls are recorded when the phone asks. Members see and change consents in Privacy Center › Your consents. |
| 3 | Terms of Service | Partly | Full draft in `legal/terms.md` covering all listed topics. Needs lawyer review per launch country. |
| 4 | Privacy Policy | Partly | Full draft in `legal/privacy.md`. The service-provider list and retention table are filled from live settings. Needs lawyer review. |
| 5 | Sensitive data | Built | No GPS and no ID documents. Selfie deleted after the decision. Photos have location data removed. Messages and 2-step secrets are encrypted at rest (AES-256-GCM). Argon2id passwords. TLS. The clothing feature and its body measurements were removed (migration 0012). |
| 6 | Location privacy | Built | City-only location, stored at about 1 km precision. Distances are bucketed ("Within 5 km", "Within 10 km", nearest 10 km). Members can hide distance or city. Coordinates never appear in any API (E2E checks discovery, /me and export). |
| 7 | Profile privacy | Built | Show in Discover, Incognito, who can like me, who can see my profile (everyone / verified), who sees all photos (everyone / matches), call requests (matches / nobody), blocked list, my reports, pause profile. |
| 8 | Consent-based calling | Built | Request → accept/decline → call. Never auto-connects. Phone numbers are never shared. TURN relay only. Rate limits, cooldown after a decline, and a stop after 3 declines. Block and report on the call screen. |
| 9 | Messaging safety | Built | Screening for scams, threats/sextortion, requests for codes/PINs/bank/ID details, off-platform pushes, contact details and abuse. Shortener, raw-IP, punycode and app-file links are refused. Mass messaging is slowed. A message limit stops one person sending many in a row without a reply. Kindness check. Report, block, mute, delete my messages in a chat, unmatch. Serious flags open a report for human review. |
| 10 | Anti-fraud | Built | Risk signals: shared device, sign-up burst, mass messaging, repeated reports, call-request spam, new-device logins after failures, many devices in a week, payments, referrals. Signals add up to a score, not a verdict. HIGH and not verified → **restricted** (no new contact, hidden) until verified or reviewed. Nothing is banned automatically. Appeals. |
| 11 | Fake profiles / impersonation | Built | Impersonation report category. A new photo that matches a photo on another account (difference hash, not a face template) opens a fake-profile report for a person and adds a risk signal; the upload is never refused for it. Selfie check (pose + face match + staff decision), with the app explaining what "verified" does and doesn't mean. Password reset and sign-out of all devices. |
| 12 | Reporting | Built | 14 categories, including intimate-image abuse (with cybercrime.gov.in / 1930 and StopNCII guidance). Case number (KN-R-YYYY-XXXXXX). Review targets by priority (critical 2 h, high 24 h, medium 3 days, low 7 days). Intimate-image and impersonation reports hide the reported media and profile at once (interim takedown): staff see "Due in / Overdue", reporters see "usually within …". Priority queue. |
| 13 | Safety escalation | Partly | Critical categories go first. Legal holds preserve evidence. The Safety Policy explains lawful disclosure without promising confidentiality. **Needs you:** a named person and process for law-enforcement requests and emergencies (see below). |
| 14 | Blocking | Built | Blocks both ways for discovery, likes, messages, calls and call requests. The blocked person is not told. Accounts created on the same app install as someone you blocked are hidden from you too. |
| 15 | Account deletion | Built | Immediate. Before deleting, the app shows what is kept and for how long (live retention table). If the account was reported or is on legal hold, it is anonymised instead of hard-deleted, so evidence survives until its period ends. |
| 16 | Data retention | Built | 17 categories, each configurable in Admin → Settings. A daily job deletes or minimises data and skips accounts on legal hold. The schedule is public (`/api/privacy/retention`, Privacy Policy). |
| 17 | Security | Partly | HTTPS/HSTS, CSP, CSRF origin check, Argon2id, optional 2-step for members, rotating refresh tokens, RBAC, field encryption with key rotation, rate limits, input validation (Zod), React output encoding, uploads re-encoded, secrets only on the server, backups, audit log. **Not yet:** malware scanning of uploads (images are re-encoded, which removes most payloads; voice notes are checked by magic bytes only), error monitoring (Sentry), a formal incident-response plan. |
| 18 | Admin security | Built | 2-step verification **required** for staff, plus a lock after 30 minutes idle that needs a fresh code. Least-privilege roles. Every view of private records is logged, and an unusually high number alerts super admins. Approval workflows: legal publishing (four-eyes), refunds (two-person rule), and appeals decided by someone other than the original decider. |
| 19 | Audit logging | Built | Hash-chained (each row includes the previous row's hash). Admin → Privacy & compliance verifies the chain. Covers sign-in, account, password, profile privacy, consent, reports, blocks, suspensions, deletion, admin access, payments and security. It is tamper-*evident*, not tamper-proof: copy the latest hash off the server regularly for stronger proof. |
| 20 | Payment safety | Partly | Razorpay (cards never touch Twofold). Checkout shows price, currency, period, renewal, taxes and terms. Renewal reminders. Easy cancellation. **Needs you:** Razorpay keys and a test-mode rehearsal. |
| 21 | Women free / men ₹100 | Built (needs legal review) | Pricing is shown on the sign-up screen before an account exists. The men's 15-day trial needs no card and is never charged automatically. **A lawyer must confirm gender-based pricing is lawful** in each country (it is unlawful in some, e.g. the EU). It is limited to India by configuration. |
| 22 | User-generated content | Built | Terms give the rights licence and the uploader's warranty. A notice sits at photo upload. Photos are screened. Report and remove. |
| 23 | Child safety | Built | Age gate, underage report → hidden after 2 reporters, zero-tolerance policy in the Guidelines and Terms. **Needs you:** a process to report CSAM to the authorities (India: NCRB portal; US: NCMEC). |
| 24 | Third-party inventory | Built | `src/lib/vendors.ts`: data shared, purpose, location, security, retention, whether active (from live settings), DPA status per provider. Public page `/legal/service-providers`. |
| 25 | AI safety | Partly | No protected characteristics are used or inferred. Automated decisions are logged with plain reasons, members can see and appeal them, and serious enforcement is decided by a person. Compatibility is labelled as an estimate. Admin → Privacy & compliance → Moderation quality shows per-rule false positives, appeal overturns and review times (90 days). **Not yet:** a formal bias test of the matching weights on real data. |
| 26 | Legal versioning | Built | Versions with status, effective date, "what changed", material vs minor change (only material asks members to accept again), and a lawyer-review record. The public page shows "Draft for review" until a review is recorded. |
| 27 | Compliance architecture | Built | `src/lib/compliance.ts` with per-country rules (open/closed, minimum age, age check, privacy law, complaint deadlines, cooling-off, tax display, data-transfer note, lawyer review). Overrides live in configuration (Admin → Privacy & compliance), not code. |
| 28 | Legal review checkpoint | Built (tracking) | Admin → Launch readiness: 15 legal items with who/when, plus automatic checks (test codes, mock payments, sample users, unreviewed documents, contacts, DPAs, staff 2-step, backups, TURN, audit chain…). |
| 29 | Security testing | Partly | `npm run test:security`: 56 attack-style checks, passing with staff 2-step switched on. They cover authentication on all 120+ API routes, member access to staff routes, cross-account access to chats/media/calls/Cupid, token forgery (edited payload, alg:none), mass assignment and role escalation, SQL/script injection, fake and oversized uploads, media path traversal, CSRF, security headers, account enumeration, password guessing and data leakage. Fixes from this round: uploads now check membership and size before reading the body; vulnerable postcss and sprintf-js versions were overridden. Remaining: a moderate advisory in sprintf-js under TensorFlow's command-line parser, which is never given user input and has no fixed release. Also: 80 unit tests and 739 end-to-end checks. **Needs you:** an independent penetration test (tracked as 16 sign-off items). |
| 30 | Release gate | Built (tracking) | Security / Privacy / Safety / Legal / Abuse-testing sign-off items on Launch readiness. |

## What only you can do before launch

1. **Lawyer:**
   - Review the 7 documents in Admin → Legal, then record the review.
   - Confirm the country rules and the gender pricing.
   - Fill in the company name, address, Grievance Officer and courts city (Admin → Settings → Contacts).
2. **Contracts:** sign data processing agreements with every active provider (Render, Razorpay, Cloudflare, email/SMS), then mark them in Admin → Privacy & compliance.
3. **Security:** commission an independent penetration test, and sign the items off.
4. **People and process:**
   - Name who handles urgent safety reports and law-enforcement requests, and how fast.
   - Set up CSAM reporting to the authorities.
   - Write a breach response plan (India's DPDP Act and GDPR have notification duties).
5. **Clean-up:** remove the sample people and turn off test settings (Launch readiness lists them).

## Technical notes

- **Staff 2-step.** Production always requires it. `ADMIN_MFA_OPTIONAL=true` exists only for local automated tests; Launch readiness flags it. A locked-out admin can recover with `ADMIN_RESET_PASSWORD` (see docs/DEPLOYMENT.md), which also clears their 2-step.
- **Legal drafts.** On start-up, `scripts/legal-drafts.ts` replaces any placeholder legal text with the drafts in `legal/*.md` (as a new published version). It never overwrites text edited in Admin → Legal.
- **Legal holds.** Admin → Privacy & compliance. Retention skips held accounts. Deleting a held account anonymises it instead of removing it.
- **Two-server set-ups.** The audit chain uses a unique sequence with retry, so it stays linear across servers. This was tested with 60 concurrent writes on two servers.

## Internal policies and plans

Drafts of the operating policies (age verification, anti-harassment, anti-fraud, content moderation, suspension and appeals, data retention, grievance, AI governance, incident response, data breach response, disaster recovery) are in [docs/policies](policies/README.md). They describe what the code does today and list the gaps. They are not published to members and need a lawyer's review.

## Round 2 (4 November 2026)

- **Nominee (DPDP Act s.14):** members name someone to act on their data if they can't (Settings, app Privacy Center); encrypted, in the data download, removed on deletion.
- **Sign-in history kept 365 days** by default (DPDP Rules r.8(3)).
- **Grievance replies name the escalation route:** Data Protection Board, Grievance Appellate Committee, National Consumer Helpline.
- **Global Privacy Control:** a browser's `Sec-GPC: 1` turns personalised ads off until the member chooses.
- **Slow-burn romance-scam warning:** money talk after a week and 30+ messages without a planned date.
- **New staff roles:** Compliance (legal, complaints, holds, audit) and Technical (engineering, security events), each least-privilege; legal holds have their own permission.
- **Weekly Dependabot pull requests;** labelled screening test set with precision/recall per rule.

## Round 3 (21 December 2026): security and legal check

**India's IT Rules, as amended in 2026 (in force 20 February 2026).** The app used the old deadlines. It now uses the new ones:

| Rule | Old | New | What Twofold does |
|---|---|---|---|
| r.3(2)(b): intimate images, nudity, morphed images, impersonation | 24 hours | 2 hours | A report hides the reported media and profile at once. A person reviews it with a 2-hour target. Dismissing the report undoes the hiding. Complaints in this category are due in 2 hours. |
| r.3(2)(a): other complaints about unlawful content | 72 hours | 36 hours | Content and safety complaints are due in 36 hours. Harassment reports have a 24-hour target. |
| r.3(2)(a): resolving complaints | 15 days | 7 days | Other complaints are due in 7 days, and the Privacy Policy shows 7 days. |
| r.3(1)(d): court or government takedown order | 36 hours | 3 hours | **Needs you:** someone reachable at all hours, and a monitored inbox for orders. |
| r.3(1)(c): remind members of the rules and the consequences | Yearly | Every 3 months | The scheduled job sends an in-app reminder every 90 days. Each reminder is recorded in the audit log. |

The deadlines are in Country rules (Admin → Privacy & compliance), so a lawyer can change them without code.

**Security fixes:**
- **Faked IP addresses.** The visitor's IP was read from the first `X-Forwarded-For` entry, which visitors can set themselves. That let an attacker get around per-IP limits on sign-up, sign-in, codes, complaints and appeals, and put false IPs in the logs. The server now uses the header the host itself sets: `X-Real-IP` on Railway, Cloudflare's `True-Client-IP` on Render, or `TRUSTED_IP_HEADER` if set (for example `cf-connecting-ip` behind your own Cloudflare).
- **Dependencies.** Next.js 15.5.31, ws 8.23.4 and semver 7.8.6 fix new advisories (one high). In the app, `npm audit fix` cleared 11 of 21 advisories, including the critical one in a build tool. The other 10 need the next Expo SDK; they are in build tools or have little effect inside the app.
- **Test payments next to live keys.** If real Razorpay keys (`rzp_live_…`) are set, test payments are refused even when `ENABLE_MOCK_PAYMENTS` was left on.
- **Closed accounts.** Signing in to a closed account now gives the same answer as a wrong password, so it doesn't reveal that the account existed.

**Known and accepted:**
- Sign-up still says when an email is already registered, as most dating apps do. With the IP fix, checking emails in bulk is limited to 10 an hour per real address.
- Anyone can lock an account for a while with 5 wrong passwords. This is the usual trade-off against password guessing.
