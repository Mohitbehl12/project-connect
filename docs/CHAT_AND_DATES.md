# Chat and dates: stickers, search, video messages, video dates, reminders

Added in batch 2 of the upgrade plan (December 2026).

## Stickers
- 16 stickers in `src/lib/stickers.ts` (emoji + a short line). Sent with `POST /api/matches/:id/messages` and body `{ "sticker": "<key>" }`.
- Stored as a message of kind `STICKER` (encrypted like text). Not screened, because the text is fixed.
- Stickers count toward the "3 unanswered messages" limit, so they can't be used to spam.

## Search in a chat
- `GET /api/matches/:id/search?q=<at least 2 letters>`. Only the two people in the match can search. Rate limited.
- Messages are encrypted at rest, so the server decrypts the latest 3,000 text and sticker messages of that one chat and returns up to 50 matches. Nothing is indexed in plain text.

## Short video messages
- `POST /api/matches/:id/media` with `kind=video`, `ms=<length>` and `file`. Up to 30 seconds and 15 MB; MP4, MOV or WebM, checked by the file's bytes.
- Safety rules, because videos aren't checked automatically:
  - only members with a VERIFIED selfie can send them (`verification_required`);
  - the person receiving them can turn them off: `preferences.videoMessages` (`videos_off`);
  - media unlocks only after both people have written (as for photos and voice);
  - videos never autoplay; a tap opens the player, which has a Report button;
  - files are stored under `chatv/` and served as video with signed links valid for an hour; deleting the message deletes the file; files of ended chats are cleaned up as before.

## Video dates
- Date kind `VIDEO` ("A video date"). No venue is asked for and any typed place is ignored; the place is "Video call on Twofold".
- When a video date is confirmed and within an hour, a **Join** button in the app chat starts the existing video call.

## Date reminders
- `sendDateReminders()` in `src/lib/dates.ts`, run by the scheduled job `POST /api/cron/billing`.
- For confirmed dates: a reminder the day before (up to 26 hours ahead) and one about an hour before (within 90 minutes, with safety advice for in-person dates). Each is sent once (`date_plans.reminded_day_at`, `reminded_hour_at`); rescheduling resets them.

## Database
Migration `drizzle/0024_chat_and_dates.sql`: `preferences.video_messages` (default on), `date_plans.reminded_day_at`, `date_plans.reminded_hour_at`, index `dates_reminders`. Additive only.

## Privacy policy
The privacy draft (section 2) now mentions short videos and their safety rules. It is a draft that has not been reviewed by a lawyer.

## Tests
`tests/unit/chat-dates.test.ts`, and the "Batch 2" checks in the chat media section of `tests/e2e.ts`.
