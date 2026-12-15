import { z } from "zod";
import { ok, parseBody, route } from "@/lib/http";
import { rateLimit } from "@/lib/ratelimit";
import { askQuestion, availability, loadPair, SUGGESTED_QUESTIONS } from "@/lib/aiCompat";

const Body = z.object({
  question: z.string().trim().min(2).max(300).optional(),
  preset: z.enum(SUGGESTED_QUESTIONS.map((q) => q.key) as [string, ...string[]]).optional(),
}).refine((b) => b.question || b.preset, { message: "Type a question." });

/** A follow-up question about the saved compatibility report. */
export const POST = route<{ userId: string }>(async ({ req, user, params }) => {
  await rateLimit(`compat-ask:${user.id}`, 20, 60_000);
  const b = await parseBody(req, Body);
  const pair = await loadPair(user, params.userId);
  const report = await askQuestion(user, pair, { question: b.question, preset: b.preset as never });
  return ok({ report, remainingToday: (await availability(user, pair)).remainingToday });
});
