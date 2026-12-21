import { and, desc, eq, inArray, isNull } from "drizzle-orm";
import { db, schema } from "@/db";
import { openSafe } from "@/lib/crypto";
import { ApiError, ok, route } from "@/lib/http";
import { requireMatch } from "@/lib/matches";
import { rateLimit } from "@/lib/ratelimit";

/**
 * Search within one conversation. Messages are encrypted at rest, so they are decrypted here (for the two
 * people in the chat only) and matched in memory: the latest 3,000 text messages, newest results first.
 */
export const GET = route<{ id: string }>(async ({ req, user, params }) => {
  await rateLimit(`chat-search:${user.id}`, 60, 60_000);
  const { match } = await requireMatch(params.id, user.id, { allowEnded: true });
  const q = (new URL(req.url).searchParams.get("q") ?? "").trim().toLowerCase().slice(0, 60);
  if (q.length < 2) throw new ApiError(422, "Type at least 2 letters to search.", "validation");
  const rows = await db.select({ id: schema.messages.id, senderId: schema.messages.senderId, body: schema.messages.body, createdAt: schema.messages.createdAt })
    .from(schema.messages)
    .where(and(eq(schema.messages.matchId, match.id), inArray(schema.messages.kind, ["TEXT", "STICKER"]), isNull(schema.messages.deletedAt)))
    .orderBy(desc(schema.messages.createdAt)).limit(3000);
  const results = [];
  for (const r of rows) {
    const text = openSafe(r.body, match.id);
    if (!text.toLowerCase().includes(q)) continue;
    results.push({ id: r.id, mine: r.senderId === user.id, text, createdAt: r.createdAt });
    if (results.length >= 50) break;
  }
  return ok({ q, results });
}, { allowSuspended: true });
