# AI compatibility report: "Is he right for you?"

A woman looking at a man's profile can tap **Check our compatibility ❤️** and get a private report. The report covers:

- a score out of 100 with a colour-coded breakdown;
- why he could be right for her, and what they have in common;
- areas to clarify;
- communication and long-term potential;
- questions to ask him;
- a final recommendation.

She can also ask follow-up questions.

## Who sees it

- **Audience.** By default, only women viewing men (owner's decision, 15 Dec 2026). To widen it, go to **Admin → Settings → AI compatibility report → Everyone, about anyone**. The wording adapts to she/they.
- **Viewer only.** The report is private to the member who asked. The other person is never told.
- **Opt-out.** Any member can turn off **Privacy → Allow AI compatibility reports about me**. Then:
  - no new reports can be made about them;
  - existing reports about them are deleted.
- **Same rules as the profile.** A report is only possible for a profile the member can already open: someone in For you, someone who liked them, or a match. Blocks hide everything.

## What it uses

| Used | Never used |
| --- | --- |
| The asking member's own profile | Contact details, email, phone |
| The other profile **as the member can already see it** (the public card) | Photos, exact location, date of birth |
| The matching engine's score and the five-area breakdown | Raw personality answers of the other person, messages |
| Personality traits both lean the same way on | Anything about religion, caste, race, ethnicity, health |

**The score is always the matching engine's score** (`compatibilityBreakdown` in `src/lib/matching.ts`). The AI only explains it in words.

## How the words are written

- **No `ANTHROPIC_API_KEY` set:**
  - a rule-based report is built from the same facts (`rulesReport` in `src/lib/aiCompat.ts`);
  - the five suggested questions get rule-based answers;
  - typed questions are switched off.
- **`ANTHROPIC_API_KEY` set:**
  - the Claude API writes the report and answers typed questions;
  - the model is `claude-haiku-5-5` by default; `ANTHROPIC_MODEL` changes it;
  - answers come back as structured JSON and are checked;
  - any line that mentions a sensitive attribute, or claims to detect lies or cheating, is dropped;
  - if the AI service fails or is slow, the rule-based report is used instead.
- **Questions that are always declined:** questions about caste, religion, race, cheating, lying or disorders get a polite refusal, whether or not the key is set. They don't use up an allowance.

## Allowance

- Free plan: **3 AI uses a day**. A report, a refresh or an AI-answered question each count as one.
- Any paid plan: unlimited, with a fair-use cap of 60 a day.
- Up to 10 follow-up questions per report.

All of these are in Admin → Settings. With **Women free forever** on, women in India are on a paid plan, so the feature is effectively unlimited for them.

## Storage and deletion

- Report text and questions are sealed with the field-encryption keys (`compatibility_reports` and `compatibility_questions`). `ai_usage` counts uses.
- Members can delete a report from the report screen.
- Reports are included in the member's data export, and deleted with the account, whether they made them or are the subject.
- The privacy policy (section 4) and the service-providers page describe the feature. Anthropic appears there only while the key is set.

## Turning on the AI-written version

1. Create a key at https://console.anthropic.com. Pay-as-you-go: a report costs roughly ₹1–3 with the default model.
2. Add it to the server's environment (Railway or Render) as `ANTHROPIC_API_KEY`. The server restarts with it.
3. Before a public launch, have the privacy lawyer review section 4 of the privacy policy, and sign Anthropic's data processing terms.

## Files

- `src/lib/aiCompat.ts`: rules, access check, allowance, prompts, storage.
- `src/lib/llm.ts`: Claude API client.
- `src/app/api/compatibility/[userId]/report` and `/ask`: the API.
- App: `mobile/src/components/AiCompat.tsx`, `mobile/src/app/compatibility/[id].tsx` and the button in `mobile/src/app/profile/[id].tsx`.
- Website: `src/components/AiCompat.tsx`, `src/app/compatibility/[id]/page.tsx` and the button in `ProfileView`.
- Tests: `tests/unit/ai-compat.test.ts`, and the "AI compatibility report" section of `tests/e2e.ts`.
