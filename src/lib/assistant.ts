import "server-only";
import { and, count, desc, eq, gte, inArray, ne, or } from "drizzle-orm";
import { z } from "zod";
import { db, schema } from "@/db";
import type { User } from "@/db/schema";
import { ApiError } from "./http-error";
import { getConfig } from "./config";
import { openSafe, seal } from "./crypto";
import { bios, dateIdeas, openers, replies, type Idea } from "./cupid";
import { conversationStarters } from "./starters";
import { screenMessage } from "./moderation";
import { requireMatch } from "./matches";
import { loadPerson, publicCard } from "./people";
import { compatibilityBreakdown, eligibility } from "./matching";
import { INTENTS, INTERESTS } from "./constants";
import { isSensitiveQuestion, loadPair, scrub } from "./aiCompat";
import { LlmError, llmEnabled, llmJson } from "./llm";

/*
 * Cupid ✨, the AI dating assistant. It only suggests: nothing is ever sent, liked or changed for the member.
 * Every suggestion can be copied or put in a chat box to edit first.
 *
 * - Without ANTHROPIC_API_KEY (or once today's AI allowance is used) it answers from rules, using the same
 *   profile details as the Cupid helper in chat. With the key, the Claude API writes the answers.
 * - It sees: the member's own profile; for a chosen match, that person's public card and, for "what should
 *   I reply", only their LAST message; for "does this profile fit", the public card of a profile the member can
 *   already open; anything the member types. Never contact details, photos, locations or other chats.
 * - It never writes explicit content, pressure tactics, manipulation or anything that ignores a "no"; it never
 *   infers religion, caste, race or health, and never claims to know what the other person feels or intends.
 * - The conversation is private, sealed at rest, deletable, and part of the data export.
 */

export const TASKS = ["opener", "reply", "topics", "first_date", "date_ideas", "profile", "respectful", "fit", "ask"] as const;
export type Task = (typeof TASKS)[number];
export const NEEDS_MATCH: Task[] = ["opener", "reply", "topics", "date_ideas"];

export const QUICK: { task: Task; label: string; needs?: "match" | "profile" | "text" }[] = [
  { task: "opener", label: "How should I start a conversation?", needs: "match" },
  { task: "reply", label: "What should I reply?", needs: "match" },
  { task: "profile", label: "How can I make my profile better?" },
  { task: "first_date", label: "What should I ask on a first date?" },
  { task: "topics", label: "Suggest conversation topics", needs: "match" },
  { task: "date_ideas", label: "Suggest date ideas", needs: "match" },
  { task: "respectful", label: "Help me say this respectfully", needs: "text" },
];

export type Turn = { id: string; role: "USER" | "ASSISTANT"; text: string; ideas?: Idea[]; matchId?: string; source?: "AI" | "RULES"; createdAt: string };

// ---------------------------------------------------------------- people (public details only)

type P = { firstName: string; interests: string[]; city: string; prompts: { q: string; a: string }[]; drinking?: string | null; intent?: string; bio?: string; profession?: string | null; education?: string | null };

async function myDetails(userId: string): Promise<P & { photos: number; languages: number; completeness: number; verified: boolean }> {
  const [p, prefs, u, ph] = await Promise.all([
    db.query.profiles.findFirst({ where: eq(schema.profiles.userId, userId) }),
    db.query.preferences.findFirst({ where: eq(schema.preferences.userId, userId), columns: { showCity: true } }),
    db.query.users.findFirst({ where: eq(schema.users.id, userId), columns: { selfieStatus: true } }),
    db.select({ n: count() }).from(schema.photos).where(and(eq(schema.photos.userId, userId), eq(schema.photos.status, "LIVE"))),
  ]);
  let prompts: { q: string; a: string }[] = [];
  try { prompts = JSON.parse(p?.prompts ?? "[]"); } catch { /* ignore */ }
  return {
    firstName: p?.firstName ?? "", interests: (p?.interests ?? "").split(",").filter(Boolean), city: prefs?.showCity === false ? "" : p?.city ?? "",
    prompts, drinking: p?.drinking, intent: p?.intent, bio: p?.bio ?? "", profession: p?.profession, education: p?.education,
    photos: ph[0]?.n ?? 0, languages: (p?.languages ?? "").split(",").filter(Boolean).length, completeness: p?.completeness ?? 0, verified: u?.selfieStatus === "VERIFIED",
  };
}

/** The other person exactly as the member sees them (the public card), in the shape the rules expect. */
async function theirDetails(viewerId: string, otherId: string): Promise<P> {
  const [me, other] = await Promise.all([loadPerson(viewerId), loadPerson(otherId)]);
  if (!me || !other) throw new ApiError(404, "This profile isn't available.", "not_found");
  const card = publicCard(me.person, other.row, { matched: true });
  return { firstName: card.firstName, interests: card.interestKeys, city: other.row.prefs?.showCity === false ? "" : other.row.profile.city, prompts: card.prompts,
    drinking: other.row.profile.drinking, intent: other.row.profile.intent, bio: card.bio, profession: card.profession, education: card.education };
}

const pub = (p: P) => ({ firstName: p.firstName, intent: p.intent ? INTENTS[p.intent as keyof typeof INTENTS] ?? p.intent : undefined, interests: p.interests.map((k) => INTERESTS[k] ?? k), bio: p.bio, profession: p.profession, education: p.education, prompts: p.prompts });

// ---------------------------------------------------------------- rule-based answers

const FIRST_DATE_QUESTIONS = [
  "What does a really good weekend look like for you?",
  "What's something you're looking forward to this year?",
  "Who in your life do you admire most, and why?",
  "What made you smile this week?",
  "What's a small thing that instantly makes your day better?",
  "Where would you go if you had a free week and no plans?",
  "What are you hoping to find here?",
];

export function profileTips(me: Awaited<ReturnType<typeof myDetails>>): string[] {
  const tips: string[] = [];
  if (me.photos < 3) tips.push(`Add ${3 - me.photos} more photo${me.photos === 2 ? "" : "s"}: profiles with 3 or more get noticed far more. One clear face photo, one doing something you love.`);
  if (!me.verified) tips.push("Verify with a quick selfie: a verified badge builds trust and some members only connect with verified profiles.");
  if ((me.bio ?? "").trim().length < 60) tips.push("Write a bio of 2–3 sentences: something you love, something you're looking for, and an easy question to answer.");
  if (me.prompts.length < 3) tips.push(`Answer ${3 - me.prompts.length} more prompt${me.prompts.length === 2 ? "" : "s"}: they give people an easy way to start talking.`);
  if (me.interests.length < 5) tips.push("Pick at least 5 interests: shared interests are one of the biggest parts of your match score.");
  if (!me.profession && !me.education) tips.push("Add your work or studies: it gives people more to ask about.");
  if (!me.languages) tips.push("Add the languages you speak.");
  if (!tips.length) tips.push("Your profile is in great shape. Refresh a prompt now and then so it feels current.");
  return tips;
}

export function respectfulRules(text: string): { reply: string; ideas: Idea[] } {
  const flags = screenMessage(text);
  const shouty = text.length > 8 && text === text.toUpperCase() && /[A-Z]/.test(text);
  const softened = text.replace(/!{2,}/g, "!").replace(/\?{2,}/g, "?").replace(/\byou (must|have to|need to)\b/gi, "would you like to").replace(/\bwhy didn'?t you\b/gi, "I was wondering if you'd");
  const ideas: Idea[] = [];
  if (shouty) ideas.push({ text: softened.charAt(0).toUpperCase() + softened.slice(1).toLowerCase(), why: "Same words, without capitals that can read as shouting" });
  else if (softened !== text) ideas.push({ text: softened, why: "Gentler wording" });
  ideas.push({ text: `Hey, no pressure at all, but ${softened.charAt(0).toLowerCase()}${softened.slice(1)}`, why: "Leaves room for them to say no" });
  if (flags.some((f) => ["ABUSE", "THREAT"].includes(f))) return { reply: "This message may come across as hurtful. Take a moment: say what you feel without blaming, and it's always okay to step away from a conversation.", ideas: [{ text: "I don't think we're a good fit, and that's okay. Take care!", why: "Kind and clear way to end it" }] };
  if (flags.some((f) => ["CONTACT_INFO", "LINK", "OFF_PLATFORM", "FINANCIAL_INFO"].includes(f))) return { reply: "For your safety, keep contact details, links and money out of early chats. Stay on Twofold until you've met in person and feel comfortable.", ideas };
  return { reply: "This reads friendly and clear. Here are a couple of options if you'd like it softer:", ideas };
}

async function rulesAnswer(task: Task, ctx: Ctx): Promise<{ reply: string; ideas: Idea[] }> {
  const them = ctx.them, me = ctx.me;
  switch (task) {
    case "opener": return { reply: `Here are some ways to start with ${them!.firstName}. Pick one and make it yours:`, ideas: openers(me, them!) };
    case "reply": return { reply: ctx.lastFromThem ? `A few ways to reply to ${them!.firstName}'s last message:` : `${them!.firstName} hasn't written yet, so here are some openers:`, ideas: replies(ctx.lastFromThem, them!) };
    case "topics": return { reply: `Things you and ${them!.firstName} could talk about:`, ideas: conversationStarters(me, them!).map((s) => ({ text: s.text, why: s.tip })).slice(0, 5) };
    case "date_ideas": return { reply: `Date ideas for you and ${them!.firstName}. Meet somewhere public for a first date, and tell a friend where you'll be.`, ideas: dateIdeas(me, them!) };
    case "first_date": {
      const shared = them ? me.interests.filter((k) => them.interests.includes(k)) : [];
      const extra = shared.slice(0, 2).map((k) => ({ text: `What got you into ${INTERESTS[k]?.toLowerCase() ?? k}?`, why: "You both like it" }));
      return { reply: "Good first-date questions are open, light and easy to answer. A few to keep in your pocket:", ideas: [...extra, ...FIRST_DATE_QUESTIONS.map((q) => ({ text: q, why: "Open and easy to answer" }))].slice(0, 6) };
    }
    case "profile": {
      const tips = profileTips(ctx.meFull);
      return { reply: `Your profile is ${ctx.meFull.completeness}% complete. What would help most:\n\n${tips.map((t) => `• ${t}`).join("\n")}\n\nSome bio ideas to start from:`, ideas: bios(me) };
    }
    case "respectful": return respectfulRules(ctx.text ?? "");
    case "fit": return { reply: ctx.fit!, ideas: [] };
    case "ask": {
      const q = (ctx.text ?? "").toLowerCase();
      const route: Task | null = /(start|open|first message|say hi|break the ice|icebreaker)/.test(q) ? "opener"
        : /(reply|respond|answer (him|her|them))/.test(q) ? "reply"
        : /(profile|bio|photo)/.test(q) ? "profile"
        : /(first date|ask on a date|date question)/.test(q) ? "first_date"
        : /(date idea|where should we|plan a date)/.test(q) ? "date_ideas"
        : /(topic|talk about)/.test(q) ? "topics"
        : null;
      if (route && (!NEEDS_MATCH.includes(route) || them)) return rulesAnswer(route, ctx);
      if (route) return { reply: "Choose a match above and ask again, and I'll tailor it to them.", ideas: [] };
      return { reply: "I can help you start a conversation, reply to a message, improve your profile, plan a date or find good first-date questions. Pick one of the suggestions below, or choose a match first so I can tailor my ideas.", ideas: [] };
    }
  }
}

// ---------------------------------------------------------------- AI answers

const SYSTEM = `You are Cupid, Twofold's friendly dating assistant. You help one member with their own dating: starting and replying to conversations, their profile, first dates and date ideas.
Rules you must always follow:
- You only suggest. The member edits and sends things themselves. Keep each suggestion short enough to send as a chat message (under 200 characters) unless it is a bio.
- Be warm, respectful and genuine. Never suggest manipulation, pressure, negging, pickup tactics, jealousy games, explicit or sexual content, or anything that ignores a "no".
- Never ask for or suggest sharing phone numbers, social handles, addresses, links or money in early chats. For meeting, suggest a public place and telling a friend.
- Never mention, infer or judge religion, caste, race, ethnicity, skin colour, health, disability or similar, even if hinted at.
- Never claim to know what the other person feels, thinks or intends, and never call anyone a liar, cheater or scammer.
- Use only the facts given. If you need something you don't have, say so briefly.
- Simple, friendly English. Short sentences.`;

const AnswerSchema = z.object({ reply: z.string().min(1).max(1500), ideas: z.array(z.object({ text: z.string().min(2).max(600), why: z.string().max(140).default("") })).max(6) });

async function aiAnswer(task: Task, label: string, ctx: Ctx, history: Turn[]) {
  const facts = {
    task, request: label, you: pub(ctx.me), them: ctx.them ? pub(ctx.them) : null,
    theirLastMessage: task === "reply" ? ctx.lastFromThem : undefined,
    yourDraft: task === "respectful" ? ctx.text : undefined,
    profileStats: task === "profile" ? { completeness: ctx.meFull.completeness, photos: ctx.meFull.photos, verified: ctx.meFull.verified, prompts: ctx.meFull.prompts.length, interests: ctx.meFull.interests.length } : undefined,
    fitSummary: task === "fit" ? ctx.fit : undefined,
  };
  const raw = await llmJson<unknown>({
    system: SYSTEM,
    user: `Earlier in this conversation:\n${history.slice(-6).map((t) => `${t.role === "USER" ? "Member" : "Cupid"}: ${t.text}`).join("\n") || "nothing yet"}\n\nFacts (JSON):\n${JSON.stringify(facts)}\n\nThe member asks: ${ctx.text && task === "ask" ? ctx.text : label}\n\nAnswer in "reply" (2-5 sentences). Put ready-to-use messages, questions, bios or ideas in "ideas" (0-5), each with a short "why".`,
    tool: { name: "cupid_answer", description: "Return the answer.", schema: { type: "object", properties: { reply: { type: "string" }, ideas: { type: "array", items: { type: "object", properties: { text: { type: "string" }, why: { type: "string" } }, required: ["text"] } } }, required: ["reply", "ideas"] } },
    maxTokens: 900,
  });
  const r = AnswerSchema.parse(raw);
  const bad = new Set(["SCAM", "OFF_PLATFORM", "LINK", "RISKY_LINK", "ABUSE", "THREAT", "FINANCIAL_INFO", "CONTACT_INFO", "MINOR"]);
  const ideas = r.ideas.filter((i) => scrub([i.text]).length && !screenMessage(i.text).some((f) => bad.has(f)));
  if (!scrub([r.reply]).length) throw new LlmError("unusable reply");
  return { reply: r.reply, ideas };
}

// ---------------------------------------------------------------- the conversation

type Ctx = { me: P; meFull: Awaited<ReturnType<typeof myDetails>>; them?: P; lastFromThem: string | null; text?: string; fit?: string };

const aad = (userId: string) => `assistant:${userId}`;
const isPaid = (u: Pick<User, "planCode" | "planEndsAt">) => u.planCode !== "FREE" && !!u.planEndsAt && u.planEndsAt.getTime() > Date.now();
const startOfUtcDay = () => { const d = new Date(); d.setUTCHours(0, 0, 0, 0); return d; };

export async function remainingToday(user: User) {
  const limit = isPaid(user) ? await getConfig("assistant.premiumDaily") : await getConfig("assistant.freeDaily");
  const [{ n }] = await db.select({ n: count() }).from(schema.aiUsage).where(and(eq(schema.aiUsage.userId, user.id), eq(schema.aiUsage.kind, "ASSISTANT"), gte(schema.aiUsage.createdAt, startOfUtcDay())));
  return Math.max(0, limit - n);
}

export async function history(userId: string, limit = 40): Promise<Turn[]> {
  const rows = await db.select().from(schema.assistantMessages).where(eq(schema.assistantMessages.userId, userId)).orderBy(desc(schema.assistantMessages.createdAt)).limit(limit);
  return rows.reverse().map((r) => ({ id: r.id, role: r.role as Turn["role"], createdAt: r.createdAt.toISOString(), ...(JSON.parse(openSafe(r.content, aad(userId)) || "{}") as Omit<Turn, "id" | "role" | "createdAt">) }));
}

export async function matchOptions(userId: string) {
  const ms = await db.select({ id: schema.matches.id, a: schema.matches.userAId, b: schema.matches.userBId }).from(schema.matches)
    .where(and(eq(schema.matches.status, "ACTIVE"), or(eq(schema.matches.userAId, userId), eq(schema.matches.userBId, userId)))).orderBy(desc(schema.matches.createdAt)).limit(50);
  const ids = ms.map((m) => (m.a === userId ? m.b : m.a));
  const names = ids.length ? await db.select({ id: schema.profiles.userId, name: schema.profiles.firstName }).from(schema.profiles).where(inArray(schema.profiles.userId, ids)) : [];
  return ms.map((m) => ({ id: m.id, name: names.find((n) => n.id === (m.a === userId ? m.b : m.a))?.name ?? "Your match" }));
}

export async function ask(user: User, input: { task: Task; matchId?: string; profileId?: string; text?: string }) {
  if (!(await getConfig("assistant.enabled"))) throw new ApiError(403, "Cupid is switched off right now.", "off");
  const task = input.task;
  const text = input.text?.trim().slice(0, 600);
  if ((task === "respectful" || task === "ask") && !text) throw new ApiError(422, task === "respectful" ? "Type the message you'd like help with." : "Type a question.", "empty");
  if (task === "ask" && isSensitiveQuestion(text!)) return save(user, input, text!, { reply: "I can't help with that. I never draw conclusions about religion, caste, race or health, and no one can tell whether someone is honest or faithful from an app. Getting to know them over time, and meeting in public, is the best way.", ideas: [] }, "RULES");

  const meFull = await myDetails(user.id);
  const ctx: Ctx = { me: meFull, meFull, lastFromThem: null, text };
  let matchName: string | undefined;
  if (input.matchId) {
    const { match, otherId } = await requireMatch(input.matchId, user.id);
    ctx.them = await theirDetails(user.id, otherId);
    matchName = ctx.them.firstName;
    if (task === "reply") {
      const last = await db.query.messages.findFirst({ where: and(eq(schema.messages.matchId, match.id), ne(schema.messages.senderId, user.id), eq(schema.messages.kind, "TEXT")), orderBy: desc(schema.messages.createdAt) });
      ctx.lastFromThem = last && !last.deletedAt ? openSafe(last.body, match.id) : null;
    }
  } else if (NEEDS_MATCH.includes(task)) throw new ApiError(422, "Choose a match first, so I can tailor this to them.", "needs_match");
  if (task === "fit") {
    if (!input.profileId) throw new ApiError(422, "Open a profile to check it against your preferences.", "needs_profile");
    const pair = await loadPair(user, input.profileId);
    ctx.them = await theirDetails(user.id, input.profileId);
    matchName = ctx.them.firstName;
    const b = compatibilityBreakdown(pair.me.person, pair.other.person, await getConfig("matching.weights"));
    const why = eligibility(pair.me.person, pair.other.person);
    const goals = b.bars.find((x) => x.key === "goals")?.value ?? 0;
    ctx.fit = `${why ? `${ctx.them.firstName} is outside one of your essentials: ${why}.` : `${ctx.them.firstName} fits your essentials (who you want to meet, age and distance).`} Your compatibility is ${b.overall}/100, with relationship goals at ${goals}%.${b.reasons.length ? ` What lines up: ${b.reasons.slice(0, 3).join("; ").toLowerCase()}.` : ""} It's an estimate from your profiles; for the full picture, open "Check our compatibility" on their profile.`;
  }

  const label = text && (task === "ask" || task === "respectful") ? text : QUICK.find((q) => q.task === task)?.label ?? task;
  let source: "AI" | "RULES" = "RULES", note = "";
  let ans: { reply: string; ideas: Idea[] };
  if (llmEnabled() && (await remainingToday(user)) > 0) {
    try {
      ans = await aiAnswer(task, label, ctx, await history(user.id, 12));
      source = "AI";
      await db.insert(schema.aiUsage).values({ userId: user.id, kind: "ASSISTANT" });
    } catch (e) { console.warn("[assistant] fell back to rules:", (e as Error).message); ans = await rulesAnswer(task, ctx); }
  } else {
    if (llmEnabled()) note = isPaid(user) ? "\n\n(You've used today's AI answers, so these are quick ideas instead.)" : "\n\n(You've used today's free AI answers, so these are quick ideas instead. Premium has unlimited AI answers.)";
    ans = await rulesAnswer(task, ctx);
  }
  return save(user, { ...input, matchName }, label, { reply: ans.reply + note, ideas: ans.ideas }, source);
}

async function save(user: User, input: { task: Task; matchId?: string; matchName?: string }, label: string, ans: { reply: string; ideas: Idea[] }, source: "AI" | "RULES") {
  const userText = input.matchName && NEEDS_MATCH.includes(input.task) ? `${label} (${input.matchName})` : input.task === "fit" && input.matchName ? `Does ${input.matchName}'s profile match my preferences?` : label;
  const now = Date.now();
  await db.insert(schema.assistantMessages).values([
    { userId: user.id, role: "USER", content: seal(JSON.stringify({ text: userText, matchId: input.matchId }), aad(user.id)), createdAt: new Date(now) },
    { userId: user.id, role: "ASSISTANT", content: seal(JSON.stringify({ text: ans.reply, ideas: ans.ideas, matchId: input.matchId, source }), aad(user.id)), createdAt: new Date(now + 1) },
  ]);
  return { turns: (await history(user.id, 2)), remainingToday: await remainingToday(user) };
}

export async function clearHistory(userId: string) {
  await db.delete(schema.assistantMessages).where(eq(schema.assistantMessages.userId, userId));
}

/** For the data export. */
export async function historyForExport(userId: string) {
  return (await history(userId, 10_000)).map(({ role, text, ideas, createdAt }) => ({ role, text, ideas, createdAt }));
}
