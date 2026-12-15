import { ok, route } from "@/lib/http";
import { getConfig } from "@/lib/config";
import { PERSONALITY_REASON, alignedTraits, compatibilityBreakdown } from "@/lib/matching";
import { availability, loadPair } from "@/lib/aiCompat";

/**
 * Per-factor compatibility with one person, for the breakdown screen.
 * Only for people the viewer could see in discovery, has a like from, or has matched with.
 * `ai` says whether the AI compatibility report ("Is he right for you?") can be offered for this profile.
 */
export const GET = route<{ userId: string }>(async ({ user, params }) => {
  const pair = await loadPair(user, params.userId);
  const weights = await getConfig("matching.weights");
  const b2 = compatibilityBreakdown(pair.me.person, pair.other.person, weights);
  const connect = alignedTraits(pair.me.person, pair.other.person, 3);
  // The personality line in "reasons" says the same as "connect" — keep the more specific one.
  const personalityLines = new Set(Object.values(PERSONALITY_REASON));
  const reasons = connect.length ? b2.reasons.filter((r) => !personalityLines.has(r)) : b2.reasons;
  const av = await availability(user, pair);
  return ok({ ...b2, reasons, connect, ai: { available: av.available, remainingToday: av.remainingToday, premium: av.premium } });
});
