import { z } from "zod";
import { ok, parseBody, route } from "@/lib/http";
import { rateLimit } from "@/lib/ratelimit";
import { getConfig } from "@/lib/config";
import { llmEnabled } from "@/lib/llm";
import { ask, clearHistory, history, matchOptions, QUICK, remainingToday, TASKS } from "@/lib/assistant";

/** Cupid ✨, the AI dating assistant: the member's private conversation, their matches to tailor to, today's allowance. */
export const GET = route(async ({ user }) => {
  return ok({
    enabled: await getConfig("assistant.enabled"),
    aiWritten: llmEnabled(),
    premium: user.planCode !== "FREE" && !!user.planEndsAt && user.planEndsAt.getTime() > Date.now(),
    remainingToday: await remainingToday(user),
    quick: QUICK,
    matches: await matchOptions(user.id),
    turns: await history(user.id),
  });
});

const Body = z.object({
  task: z.enum(TASKS),
  matchId: z.string().max(64).optional(),
  profileId: z.string().max(64).optional(),
  text: z.string().trim().max(600).optional(),
});

export const POST = route(async ({ req, user }) => {
  await rateLimit(`assistant:${user.id}`, 20, 60_000);
  const b = await parseBody(req, Body);
  return ok(await ask(user, b));
});

/** Clears the whole conversation. */
export const DELETE = route(async ({ user }) => {
  await clearHistory(user.id);
  return ok({ cleared: true });
});
