import "server-only";
import { and, eq, gte, inArray, isNull, lte } from "drizzle-orm";
import { db, schema } from "@/db";
import { notify } from "./notify";
import { z } from "zod";
import { ApiError } from "./http";
import { DATE_KINDS, VIDEO_DATE_PLACE } from "./constants";
import { screenMessage } from "./moderation";

// Nudges people away from private locations for a first meeting.
export const PRIVATE_PLACE = /\b(my|your|our)\s+(place|home|house|flat|apartment|room|pg|hostel)\b|\bhotel room\b|\bhouse\s*(no|number)\b/i;

export const DateBody = z.object({
  kind: z.enum(Object.keys(DATE_KINDS) as [string, ...string[]]),
  place: z.string().trim().min(2).max(120).optional(), // not needed for a video date
  startsAt: z.string().datetime({ offset: true }),
  note: z.string().trim().max(200).optional(),
});

export function validatePlace(place: string) {
  if (PRIVATE_PLACE.test(place))
    throw new ApiError(422, "For a first meeting, pick a public place like a café, restaurant or park.", "private_place");
  const flags = screenMessage(place);
  if (flags.includes("CONTACT_INFO") || flags.includes("LINK")) throw new ApiError(422, "place: Enter just the venue name and area.", "validation");
}


/** Where a new date happens: a public venue, or the app itself for a video date. */
export function placeFor(kind: string, place: string | undefined) {
  if (kind === "VIDEO") return VIDEO_DATE_PLACE;
  if (!place) throw new ApiError(422, "place: Add a public place like a café, restaurant or park.", "validation");
  validatePlace(place);
  return place;
}

const fmt = (d: Date) => d.toLocaleString("en-IN", { weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit", timeZone: "Asia/Kolkata" });

/**
 * Reminders for confirmed dates, run with the scheduled jobs (every 30 minutes): one about a day before and one
 * about an hour before, to both people, each sent once. The hour-before one carries the safety reminder.
 */
export async function sendDateReminders(now = new Date()) {
  const soon = await db.select().from(schema.datePlans).where(and(eq(schema.datePlans.status, "CONFIRMED"), gte(schema.datePlans.startsAt, now), lte(schema.datePlans.startsAt, new Date(now.getTime() + 26 * 3600_000))));
  if (!soon.length) return { day: 0, hour: 0 };
  const matches = await db.select().from(schema.matches).where(inArray(schema.matches.id, [...new Set(soon.map((d) => d.matchId))]));
  let day = 0, hour = 0;
  for (const d of soon) {
    const m = matches.find((x) => x.id === d.matchId);
    if (!m || m.status !== "ACTIVE") continue;
    const left = d.startsAt.getTime() - now.getTime();
    const what = DATE_KINDS[d.kind as keyof typeof DATE_KINDS] ?? "Your date";
    const where = d.kind === "VIDEO" ? "a video call in the chat" : d.place;
    if (left <= 90 * 60_000 && !d.remindedHourAt) {
      const [row] = await db.update(schema.datePlans).set({ remindedHourAt: now }).where(and(eq(schema.datePlans.id, d.id), isNull(schema.datePlans.remindedHourAt))).returning({ id: schema.datePlans.id });
      if (!row) continue;
      const body = d.kind === "VIDEO" ? `${what} starts soon (${fmt(d.startsAt)}). Open the chat to start the video call.` : `${what} at ${where}, ${fmt(d.startsAt)}. Meet in public, tell a friend where you'll be, and start a safety check-in if you like.`;
      for (const uid of [m.userAId, m.userBId]) await notify(uid, "DATE", "Your date is in about an hour", body, `/matches/${m.id}`);
      hour++;
    } else if (left > 90 * 60_000 && left <= 26 * 3600_000 && !d.remindedDayAt) {
      const [row] = await db.update(schema.datePlans).set({ remindedDayAt: now }).where(and(eq(schema.datePlans.id, d.id), isNull(schema.datePlans.remindedDayAt))).returning({ id: schema.datePlans.id });
      if (!row) continue;
      for (const uid of [m.userAId, m.userBId]) await notify(uid, "DATE", "Your date is coming up", `${what} at ${where}, ${fmt(d.startsAt)}.`, `/matches/${m.id}`);
      day++;
    }
  }
  return { day, hour };
}
