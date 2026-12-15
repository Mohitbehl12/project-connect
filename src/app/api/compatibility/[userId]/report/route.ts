import { ok, route } from "@/lib/http";
import { rateLimit } from "@/lib/ratelimit";
import { availability, createReport, deleteReport, DISCLAIMER, getReport, loadPair, pronounsFor, SUGGESTED_QUESTIONS, withPronouns } from "@/lib/aiCompat";

/**
 * The AI compatibility report about one profile ("Is he right for you?"), private to the member asking.
 * GET: whether it's available, today's allowance, and the saved report if there is one.
 * POST: make (or remake) the report. DELETE: delete it and its follow-up questions.
 */
export const GET = route<{ userId: string }>(async ({ user, params }) => {
  const pair = await loadPair(user, params.userId);
  const av = await availability(user, pair);
  const p = pronounsFor(pair.other.row.profile.gender);
  // A saved report stops opening if the other member turned reports off (it is deleted then).
  let report = av.reason === "opted_out" ? null : await getReport(user.id, params.userId);
  if (av.reason === "opted_out") await deleteReport(user.id, params.userId);
  if (!av.available && av.reason !== "opted_out") report = null;
  return ok({
    ...av,
    title: `Is ${p.he} right for you?`.replace("Is they", "Are they"),
    firstName: pair.other.row.profile.firstName,
    disclaimer: DISCLAIMER,
    suggested: SUGGESTED_QUESTIONS.map((q) => ({ key: q.key, text: withPronouns(q.text, p).replace(/^Is they\b/, "Are they") })),
    report,
  });
});

export const POST = route<{ userId: string }>(async ({ user, params }) => {
  await rateLimit(`compat-ai:${user.id}`, 10, 60_000);
  const pair = await loadPair(user, params.userId);
  const report = await createReport(user, pair);
  return ok({ report, remainingToday: (await availability(user, pair)).remainingToday });
});

export const DELETE = route<{ userId: string }>(async ({ user, params }) => {
  await deleteReport(user.id, params.userId);
  return ok({ deleted: true });
});

