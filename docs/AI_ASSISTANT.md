# Cupid ✨, the AI dating assistant

A tab in the app and a page on the website (`/assistant`) where a member can ask for dating help.

**What it helps with**

| Quick action | Needs a match | What comes back |
| --- | --- | --- |
| How should I start a conversation? | Yes | 3–5 openers based on both profiles |
| What should I reply? | Yes | Reply ideas for that match's **last** message |
| How can I make my profile better? | No | Concrete tips (photos, selfie check, bio, prompts, interests) plus bio ideas |
| What should I ask on a first date? | No (better with one) | Open, easy questions, tailored to shared interests |
| Suggest conversation topics | Yes | Topics from shared interests and their prompts |
| Suggest date ideas | Yes | Ideas from interests, always "meet somewhere public" |
| Help me say this respectfully | No (uses the typed text) | Gentler versions; warns about sharing contact details early or hurtful wording |
| Does this profile match my preferences? | A profile | From the "Ask Cupid" link on a profile: essentials check plus the compatibility score |
| Typed questions | Optional | Answered by AI when the key is set; otherwise routed to the matching action |

**Rules**

- **Suggestions only.** Every idea can be copied or opened in the chat box to edit. Nothing is sent, liked or changed for the member.
- **What Cupid sees:**
  - the member's own profile;
  - for a chosen match, that person's public card and, only for "what should I reply", their last message;
  - for a profile check, a profile the member can already open.
- **What it never sees:** contact details, photos, locations or other chats.
- **What the AI must never do:** manipulation, pressure, explicit content, pickup tactics, or anything that ignores a "no". It never infers religion, caste, race or health, and never claims to know what the other person feels or calls anyone a liar or scammer.
- **Checks on AI output:** answers are validated JSON. Ideas containing contact details, links, money requests, abuse or sensitive attributes are dropped. Questions about caste, religion or cheating get a polite refusal.
- **Privacy:** the conversation is private, sealed at rest (`assistant_messages`), included in the data export, and cleared by the member or with the account.

**Rules or AI**

- Without `ANTHROPIC_API_KEY`, every answer is rule-based and unlimited.
- With the key:
  - AI-written answers count against a daily allowance: 10 on the free plan, and a fair-use cap of 100 on paid plans (Admin → Settings → Cupid);
  - once the allowance is used, answers fall back to rules, with a note.
- The compatibility report has its own separate allowance.

**Files:** `src/lib/assistant.ts`, `src/app/api/assistant/route.ts`, `mobile/src/app/(tabs)/cupid.tsx`, `src/app/assistant/page.tsx`. Tests: `tests/unit/assistant.test.ts` and the "Cupid" section of `tests/e2e.ts`.

## Today's 5 and Recently active

- **Today's 5** (`mode=picks`): the five most compatible people the member hasn't acted on yet, by compatibility alone, with no activity or boost lift. It's a mode chip on the app's Home and the website's For you.
- **Recently active** (`active=1|3|7|30` days): a filter in the app's search. Members who hide their activity ("Show when I'm active" off) are never filtered out by it, so the filter can't reveal their activity.
