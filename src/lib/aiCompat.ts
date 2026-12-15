import "server-only";
import { and, count, eq, gte, inArray, or } from "drizzle-orm";
import { z } from "zod";
import { db, schema } from "@/db";
import type { User } from "@/db/schema";
import { ApiError } from "./http-error";
import { getConfig } from "./config";
import { open, seal } from "./crypto";
import { alignedTraits, compatibilityBreakdown, eligibility } from "./matching";
import { isBlockedBetween, loadPerson, publicCard } from "./people";
import { orderedPair } from "./matches";
import { INTENTS, INTERESTS, LANGUAGES, LIFESTYLE, type LifestyleKey } from "./constants";
import { LlmError, llmEnabled, llmJson, llmModel } from "./llm";

/*
 * "Is he right for you?" — an AI compatibility report about one profile, for the member looking at it.
 *
 * Ground rules (also in docs/AI_COMPATIBILITY.md):
 * - The score is the matching engine's score, never the AI's. The AI only explains it in words.
 * - Only what the viewer can already see on the other profile is used (the same public card as Discover),
 *   plus the viewer's own profile and the compatibility breakdown. Never contact details, location
 *   coordinates, raw personality answers, photos, messages or anything private about the other person.
 * - Never conclusions from religion, caste, race, ethnicity, health or similar; no lie, cheating or
 *   disorder detection; no certain predictions. Labelled as an estimate.
 * - Reports are private to the viewer, sealed (encrypted) at rest, and deletable. A member can turn off
 *   reports about themselves (Privacy settings); then none can be made and existing ones stop opening.
 */

export const DISCLAIMER = "An indicative estimate from both profiles, not a scientific prediction. Only the two of you can know if it works.";

export const SUGGESTED_QUESTIONS = [
  { key: "serious", text: "Is he suitable for a serious relationship?" },
  { key: "goals", text: "Do we have similar life goals?" },
  { key: "differences", text: "What differences should I be careful about?" },
  { key: "longterm", text: "Could we have a long-term relationship?" },
  { key: "before_meeting", text: "What questions should I ask him before meeting?" },
] as const;
export type PresetKey = (typeof SUGGESTED_QUESTIONS)[number]["key"];

type Level = "good" | "discuss" | "different";
export type ReportBar = { key: string; label: string; value: number; level: Level };
export type ReportContent = {
  headline: string;
  band: string;
  bars: ReportBar[];
  why: string[];
  common: string[];
  clarify: { text: string; level: Exclude<Level, "good"> }[];
  communication: string;
  longTerm: string;
  questions: string[];
  recommendation: string;
};

// ---------------------------------------------------------------- pure helpers (unit tested)

export function band(score: number): { label: string; level: Level } {
  if (score >= 90) return { label: "Excellent potential match", level: "good" };
  if (score >= 75) return { label: "Strong compatibility", level: "good" };
  if (score >= 60) return { label: "Moderate compatibility", level: "discuss" };
  if (score >= 40) return { label: "Some differences to explore", level: "discuss" };
  return { label: "Significant compatibility gaps", level: "different" };
}
export const levelOf = (v: number): Level => (v >= 70 ? "good" : v >= 45 ? "discuss" : "different");

export type Pronouns = { he: string; him: string; his: string; He: string };
export function pronounsFor(gender: string): Pronouns {
  if (gender === "MAN") return { he: "he", him: "him", his: "his", He: "He" };
  if (gender === "WOMAN") return { he: "she", him: "her", his: "her", He: "She" };
  return { he: "they", him: "them", his: "their", He: "They" };
}
/** Swap "he/him/his" in a fixed English sentence for the subject's pronouns (only used for the preset questions). */
export const withPronouns = (text: string, p: Pronouns) =>
  text.replace(/\bhe\b/g, p.he).replace(/\bHe\b/g, p.He).replace(/\bhim\b/g, p.him).replace(/\bhis\b/g, p.his);

/** Who may ask about whom. Admin setting compat.ai.audience. */
export function audienceAllows(audience: "WOMEN_VIEWING_MEN" | "EVERYONE", viewerGender: string, subjectGender: string) {
  return audience === "EVERYONE" || (viewerGender === "WOMAN" && subjectGender === "MAN");
}

const SENSITIVE = /\b(caste|castes|religio\w*|hindu|muslim|islam\w*|christian\w*|sikh\w*|jain(?!\s+food)\w*|buddhis\w*|jewish|race|racial|ethnic\w*|skin (?:colou?r|tone)|fair[- ]skinned|dark[- ]skinned|disorder|narcissis\w*|psychopath\w*|sociopath\w*|cheat\w*|unfaithful|liar|lying|dishonest\w*|bipolar|autis\w*|depress\w*|mental illness|horoscope|kundli|gotra)\b/i;
/** Drops any AI sentence that touches a sensitive attribute or claims to detect lies/cheating/disorders. */
export function scrub<T extends string>(lines: T[]): T[] {
  return lines.filter((l) => !SENSITIVE.test(l));
}
export const isSensitiveQuestion = (q: string) => SENSITIVE.test(q);

/** A question about the other person that the report must decline (religion/caste/etc., lie or cheating detection). */
export function declineText(p: Pronouns) {
  return `I can't help with that. Twofold never draws conclusions from religion, caste, race, health or similar, and no app can tell whether someone is honest or faithful. The best way to learn that is to get to know ${p.him} over time, in public and at your own pace.`;
}

// ---------------------------------------------------------------- data access

const startOfUtcDay = () => { const d = new Date(); d.setUTCHours(0, 0, 0, 0); return d; };
const isPaid = (u: Pick<User, "planCode" | "planEndsAt">) => u.planCode !== "FREE" && !!u.planEndsAt && u.planEndsAt.getTime() > Date.now();

/** Loads both people and applies the same visibility rules as the profile and compatibility routes. */
export async function loadPair(user: User, otherId: string) {
  const notFound = new ApiError(404, "This profile isn't available.", "not_found");
  if (otherId === user.id || (await isBlockedBetween(user.id, otherId))) throw notFound;
  const [me, other] = await Promise.all([loadPerson(user.id), loadPerson(otherId)]);
  if (!me || !other) throw notFound;
  const u = other.row.user, pr = other.row.prefs;
  if (u.status !== "ACTIVE" || u.role !== "USER" || u.onboardingStep < 3 || u.deactivatedAt) throw notFound;
  const [a, b] = orderedPair(user.id, otherId);
  const matched = await db.query.matches.findFirst({ where: and(eq(schema.matches.userAId, a), eq(schema.matches.userBId, b)) });
  const likedMe = await db.query.likes.findFirst({ where: and(eq(schema.likes.fromId, otherId), eq(schema.likes.toId, user.id), inArray(schema.likes.kind, ["LIKE", "PRIORITY", "SPARK"])) });
  if (!matched && !likedMe) {
    const hidden = u.restrictedAt || pr?.discoverable === false || pr?.incognito
      || (pr?.profileVisibility === "VERIFIED" && user.selfieStatus !== "VERIFIED") || (pr?.likesFrom === "VERIFIED" && user.selfieStatus !== "VERIFIED");
    if (hidden || eligibility(me.person, other.person) !== null) throw notFound;
  }
  return { me, other, matched: !!matched };
}
type Pair = Awaited<ReturnType<typeof loadPair>>;

export type Availability = { available: boolean; reason: string | null; remainingToday: number | null; premium: boolean; aiWritten: boolean };

/** Whether this viewer may ask for a report about this person right now (and how many uses are left today). */
export async function availability(user: User, pair: Pair): Promise<Availability> {
  const premium = isPaid(user);
  const base = { premium, aiWritten: llmEnabled(), remainingToday: null as number | null };
  if (!(await getConfig("compat.ai.enabled"))) return { ...base, available: false, reason: "off" };
  const audience = await getConfig("compat.ai.audience");
  if (!audienceAllows(audience, pair.me.row.profile.gender, pair.other.row.profile.gender)) return { ...base, available: false, reason: "audience" };
  if (pair.other.row.prefs?.aiCompatibility === false) return { ...base, available: false, reason: "opted_out" };
  const remaining = await remainingToday(user);
  return { ...base, available: true, reason: null, remainingToday: remaining };
}

export async function remainingToday(user: User) {
  const limit = isPaid(user) ? await getConfig("compat.ai.premiumDaily") : await getConfig("compat.ai.freeDaily");
  const [{ n }] = await db.select({ n: count() }).from(schema.aiUsage).where(and(eq(schema.aiUsage.userId, user.id), inArray(schema.aiUsage.kind, ["COMPAT_REPORT", "COMPAT_QUESTION"]), gte(schema.aiUsage.createdAt, startOfUtcDay())));
  return Math.max(0, limit - n);
}

async function spend(user: User, kind: "COMPAT_REPORT" | "COMPAT_QUESTION") {
  if ((await remainingToday(user)) <= 0)
    throw new ApiError(429, isPaid(user)
      ? "You've used today's compatibility reports. They refresh at midnight UTC."
      : "You've used today's 3 free compatibility checks. They refresh at midnight UTC, or upgrade to Premium for unlimited checks.", "daily_limit");
  await db.insert(schema.aiUsage).values({ userId: user.id, kind });
}

// ---------------------------------------------------------------- context (only what the viewer may see)

const csv = (s: string | null | undefined) => (s ? s.split(",").filter(Boolean) : []);
const lifestyleOf = (p: Record<string, unknown>) =>
  (Object.keys(LIFESTYLE) as LifestyleKey[]).map((k) => ({ k, v: p[k] as string | null })).filter((x) => x.v);

export function buildContext(pair: Pair, weights: Parameters<typeof compatibilityBreakdown>[2]) {
  const { me, other } = pair;
  const breakdown = compatibilityBreakdown(me.person, other.person, weights);
  const card = publicCard(me.person, other.row, {}); // exactly what the viewer can see
  const mine = me.row.profile;
  const myInterests = csv(mine.interests), theirInterests = card.interestKeys;
  const sharedInterests = myInterests.filter((k) => theirInterests.includes(k)).map((k) => INTERESTS[k] ?? k);
  const myLife = lifestyleOf(mine as unknown as Record<string, unknown>), theirLife = lifestyleOf(other.row.profile as unknown as Record<string, unknown>);
  const sameLife: string[] = [], diffLife: { key: LifestyleKey; you: string; them: string }[] = [];
  for (const { k, v } of myLife) {
    const t = theirLife.find((x) => x.k === k)?.v;
    if (!t) continue;
    const L = LIFESTYLE[k] as Record<string, string>;
    if (t === v) sameLife.push(L[v!]); else diffLife.push({ key: k, you: L[v!], them: L[t] });
  }
  const myLangs = csv(mine.languages), sharedLangs = myLangs.filter((l) => csv(other.row.profile.languages).includes(l)).map((l) => LANGUAGES[l] ?? l);
  const bars: ReportBar[] = breakdown.bars.map((b) => ({ ...b, level: levelOf(b.value) }));
  return {
    score: breakdown.overall,
    bars,
    reasons: breakdown.reasons,
    aligned: alignedTraits(me.person, other.person, 5),
    sharedInterests,
    sharedLangs,
    sameLife,
    diffLife,
    sameIntent: mine.intent === other.row.profile.intent,
    p: pronounsFor(other.row.profile.gender),
    viewer: {
      firstName: mine.firstName, intent: INTENTS[mine.intent as keyof typeof INTENTS] ?? mine.intent,
      interests: myInterests.map((k) => INTERESTS[k] ?? k), lifestyle: myLife.map(({ k, v }) => (LIFESTYLE[k] as Record<string, string>)[v!]),
      bio: mine.bio, prompts: safePrompts(mine.prompts),
    },
    subject: {
      firstName: card.firstName, age: card.age, intent: card.intent, bio: card.bio, profession: card.profession, education: card.education,
      interests: card.interests, lifestyle: card.lifestyle, languages: card.languages, prompts: card.prompts,
    },
  };
}
export type Ctx = ReturnType<typeof buildContext>;
function safePrompts(s: string) { try { return JSON.parse(s) as { q: string; a: string }[]; } catch { return []; } }

// ---------------------------------------------------------------- rule-based report (no AI service needed)

const BAR_TALK: Record<string, [string, string]> = {
  goals: ["You may want different things from a relationship — ask what {he} is looking for right now.", "Your relationship goals differ a little — worth an honest chat early on."],
  interests: ["You don't share many interests yet — try something new together and see.", "Some of your interests differ — a chance to show each other new things."],
  personality: ["Your personalities are quite different — that can balance well, or take patience.", "Your personalities differ in places — notice how you each like to spend time."],
  communication: ["You communicate quite differently — agree early on how often you like to talk.", "Your communication styles differ a little — talk about texting and how you handle disagreements."],
  lifestyle: ["Your lifestyles or locations are quite different — think about how they'd fit together.", "Your lifestyles differ in places — see how much that matters to you both."],
};

export function rulesReport(c: Ctx): ReportContent {
  const b = band(c.score);
  const why = [...c.reasons, ...c.aligned].filter((x, i, a) => a.indexOf(x) === i).slice(0, 4);
  if (!why.length) why.push(`${c.p.He} could bring something different into your life.`);
  const common = [
    ...(c.sharedInterests.length ? [`You both enjoy ${list(c.sharedInterests.slice(0, 4))}`] : []),
    ...(c.sharedLangs.length ? [`You both speak ${list(c.sharedLangs.slice(0, 3))}`] : []),
    ...c.sameLife.slice(0, 3).map((x) => `Both: ${x.toLowerCase()}`),
    ...c.aligned.slice(0, 2),
  ];
  if (!common.length) common.push("Not much in common on paper yet — conversation will tell you more.");
  const clarify: ReportContent["clarify"] = [];
  for (const d of c.diffLife) clarify.push({ text: `You: ${d.you.toLowerCase()} · ${c.subject.firstName}: ${d.them.toLowerCase()}`, level: "discuss" });
  if (!c.sameIntent) clarify.push({ text: `You're looking for “${c.viewer.intent.toLowerCase()}”, ${c.p.he}'s looking for “${c.subject.intent.toLowerCase()}”.`, level: levelOf(c.bars.find((x) => x.key === "goals")?.value ?? 50) === "different" ? "different" : "discuss" });
  for (const bar of c.bars) if (bar.level !== "good" && BAR_TALK[bar.key]) clarify.push({ text: fill(BAR_TALK[bar.key][bar.level === "different" ? 0 : 1], c.p), level: bar.level });
  const comm = c.bars.find((x) => x.key === "communication")?.value ?? 50;
  const goals = c.bars.find((x) => x.key === "goals")?.value ?? 50;
  const communication = comm >= 70 ? `Your answers suggest you communicate in similar ways, which usually makes the early days easier.`
    : comm >= 45 ? `You communicate a little differently. Early on, talk about how often you like to text and how you each handle a disagreement.`
    : `You seem to communicate quite differently. That's workable, but say clearly what you need — and listen to what ${c.p.he} needs.`;
  const longTerm = goals >= 70 && c.score >= 70 ? `You're looking for similar things and line up well overall — good ground to build on, if the chemistry is there in person.`
    : goals >= 45 ? `There's potential, but make sure you both want the same kind of relationship before investing a lot.`
    : `Right now you seem to want different things. Ask directly before getting attached.`;
  const questions = [
    `What are you hoping to find on Twofold?`,
    ...c.diffLife.slice(0, 2).map((d) => QUESTION_FOR[d.key]),
    comm < 70 ? `How do you like to stay in touch when you're getting to know someone?` : `What does a perfect weekend look like for you?`,
    `What matters most to you in a partner?`,
    c.sharedInterests[0] ? `What got you into ${c.sharedInterests[0].toLowerCase()}?` : `What are you passionate about right now?`,
  ].filter((x, i, a) => x && a.indexOf(x) === i).slice(0, 5);
  const recommendation = goals < 45 ? `You may want different things right now. If you're curious about ${c.p.him}, ask what ${c.p.he}'s looking for before investing a lot.`
    : c.score >= 75 ? `Worth getting to know ${c.p.him}. Start with what you share, and check the points above early.`
    : c.score >= 60 ? `Promising. Chat for a while, ask the questions above, and see if the conversation flows.`
    : c.score >= 40 ? `Possible, with some real differences. If you're curious, ask about them openly before meeting.`
    : `On paper you're quite different. Go ahead if something caught your eye — just go in with open questions.`;
  return { headline: b.label, band: b.label, bars: c.bars, why, common: common.slice(0, 5), clarify: clarify.slice(0, 5), communication, longTerm, questions, recommendation };
}
const QUESTION_FOR: Record<LifestyleKey, string> = {
  drinking: "How do you feel about drinking — yours and a partner's?",
  smoking: "How do you feel about smoking?",
  food: "What's your food like day to day? Would different food habits matter to you?",
  exercise: "How do you like to stay active?",
  pets: "Pets: yes, no, or someday?",
};
const fill = (s: string, p: Pronouns) => s.replace(/\{he\}/g, p.he).replace(/\{him\}/g, p.him);
const list = (xs: string[]) => (xs.length <= 1 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`).toLowerCase();

export function rulesAnswer(c: Ctx, r: ReportContent, key: PresetKey): string {
  const goals = c.bars.find((x) => x.key === "goals")?.value ?? 50;
  switch (key) {
    case "serious":
      return `${c.p.He} says ${c.p.he}'s looking for “${c.subject.intent.toLowerCase()}”. ${goals >= 70 ? "That lines up well with what you want." : goals >= 45 ? "That's close to what you want, but worth confirming." : "That's quite different from what you want, so ask directly."} No app can tell how serious someone really is — that shows over time.`;
    case "goals":
      return goals >= 70 ? `Your relationship goals line up well (${goals}%). ${r.longTerm}` : `Your relationship goals match ${goals}%. ${r.longTerm}`;
    case "differences":
      return r.clarify.length ? `The main things to talk about: ${r.clarify.map((x) => x.text).join(" ")}` : `No big differences show up on your profiles. Keep an open mind — profiles don't show everything.`;
    case "longterm":
      return `${r.longTerm} Your overall score is ${c.score}/100 — an estimate from your profiles, not a prediction.`;
    case "before_meeting":
      return `Good questions to ask: ${r.questions.map((q) => `“${q}”`).join(" ")} And when you meet, choose a public place and tell a friend where you'll be.`;
  }
}

// ---------------------------------------------------------------- AI-written report

const SYSTEM = `You are Twofold's relationship compatibility guide. You help a member understand how well they might get on with another member, based only on the information provided.
Rules you must always follow:
- Use only the facts given. Never invent details about either person.
- The compatibility score and breakdown are fixed; explain them, never change them.
- Never mention, infer or draw conclusions from religion, caste, race, ethnicity, skin colour, family background, health, disability, sexual history or similar, even if a profile hints at them (for example through food habits, names, languages or places).
- Never claim to detect dishonesty, cheating, manipulation or any personality disorder or mental health condition.
- Never make certain predictions about marriage or the future. Use words like "may", "could", "seems".
- Be warm, balanced, respectful to both people and practical. No body or appearance comments. No financial judgements beyond what is stated.
- Write in simple, friendly English. Short sentences. Address the member as "you" and the other person by first name or the given pronouns.`;

const ReportSchema = z.object({
  why: z.array(z.string().min(3).max(220)).min(1).max(5),
  common: z.array(z.string().min(3).max(200)).min(1).max(6),
  clarify: z.array(z.object({ text: z.string().min(3).max(240), level: z.enum(["discuss", "different"]) })).max(5),
  communication: z.string().min(10).max(500),
  longTerm: z.string().min(10).max(500),
  questions: z.array(z.string().min(5).max(200)).min(3).max(6),
  recommendation: z.string().min(10).max(400),
});
const REPORT_TOOL = {
  name: "compatibility_report",
  description: "Return the compatibility report sections.",
  schema: {
    type: "object",
    properties: {
      why: { type: "array", items: { type: "string" }, description: "2-4 reasons the other person could be right for the member, from the facts given" },
      common: { type: "array", items: { type: "string" }, description: "2-5 things they have in common" },
      clarify: { type: "array", items: { type: "object", properties: { text: { type: "string" }, level: { type: "string", enum: ["discuss", "different"] } }, required: ["text", "level"] }, description: "0-4 differences or areas to clarify; 'different' only for big gaps" },
      communication: { type: "string", description: "2-3 sentences on communication compatibility" },
      longTerm: { type: "string", description: "2-3 sentences on long-term potential, hedged" },
      questions: { type: "array", items: { type: "string" }, description: "4-5 respectful questions the member could ask before proceeding" },
      recommendation: { type: "string", description: "1-2 sentence balanced final recommendation" },
    },
    required: ["why", "common", "clarify", "communication", "longTerm", "questions", "recommendation"],
  },
};

function facts(c: Ctx) {
  return JSON.stringify({
    score: c.score, band: band(c.score).label, breakdown: c.bars.map((b) => ({ area: b.label, percent: b.value })),
    engineReasons: c.reasons, alignedTraits: c.aligned, sharedInterests: c.sharedInterests, sharedLanguages: c.sharedLangs,
    sameLifestyle: c.sameLife, lifestyleDifferences: c.diffLife.map((d) => ({ you: d.you, them: d.them })),
    pronouns: `${c.p.he}/${c.p.him}/${c.p.his}`,
    you: c.viewer,
    them: c.subject,
  });
}

export async function aiReport(c: Ctx): Promise<ReportContent> {
  const raw = await llmJson<unknown>({
    system: SYSTEM,
    user: `Write a compatibility report for "you" about ${c.subject.firstName}. Facts (JSON):\n${facts(c)}`,
    tool: REPORT_TOOL, maxTokens: 1400,
  });
  const r = ReportSchema.parse(raw);
  const base = rulesReport(c);
  const b = band(c.score);
  const keep = (xs: string[], fallback: string[]) => { const s = scrub(xs); return s.length ? s : fallback; };
  const clean = (s: string, fallback: string) => (SENSITIVE.test(s) ? fallback : s);
  return {
    headline: b.label, band: b.label, bars: c.bars,
    why: keep(r.why, base.why), common: keep(r.common, base.common),
    clarify: r.clarify.filter((x) => !SENSITIVE.test(x.text)),
    communication: clean(r.communication, base.communication), longTerm: clean(r.longTerm, base.longTerm),
    questions: keep(r.questions, base.questions), recommendation: clean(r.recommendation, base.recommendation),
  };
}

async function aiAnswer(c: Ctx, r: ReportContent, question: string, history: { q: string; a: string }[]) {
  const out = await llmJson<{ answer: string }>({
    system: `${SYSTEM}\n- Answer the member's follow-up question in 2-5 sentences, using the report and facts. If the question asks for something the rules forbid, politely say you can't help with that and suggest how the member could find out for themselves. Remind her to meet in public when the question is about meeting.`,
    user: `Facts (JSON):\n${facts(c)}\n\nReport already shown to the member (JSON):\n${JSON.stringify(r)}\n\nEarlier questions:\n${history.map((h) => `Q: ${h.q}\nA: ${h.a}`).join("\n") || "none"}\n\nThe member's question: ${question}`,
    tool: { name: "answer", description: "Return the answer.", schema: { type: "object", properties: { answer: { type: "string" } }, required: ["answer"] } },
    maxTokens: 500,
  });
  const a = String(out.answer ?? "").trim().slice(0, 1200);
  if (!a || SENSITIVE.test(a)) throw new LlmError("unusable answer");
  return a;
}

// ---------------------------------------------------------------- stored reports

const aad = (id: string) => `compat:${id}`;

export type StoredReport = { id: string; score: number; source: "AI" | "RULES"; createdAt: string; content: ReportContent; questions: { id: string; question: string; answer: string; createdAt: string }[] };

export async function getReport(viewerId: string, subjectId: string): Promise<StoredReport | null> {
  const row = await db.query.compatibilityReports.findFirst({ where: and(eq(schema.compatibilityReports.viewerId, viewerId), eq(schema.compatibilityReports.subjectId, subjectId)) });
  if (!row) return null;
  const qs = await db.select().from(schema.compatibilityQuestions).where(eq(schema.compatibilityQuestions.reportId, row.id)).orderBy(schema.compatibilityQuestions.createdAt);
  return {
    id: row.id, score: row.score, source: row.source as "AI" | "RULES", createdAt: row.createdAt.toISOString(),
    content: JSON.parse(open(row.content, aad(row.id))) as ReportContent,
    questions: qs.map((q) => ({ id: q.id, question: open(q.question, aad(row.id)), answer: open(q.answer, aad(row.id)), createdAt: q.createdAt.toISOString() })),
  };
}

/** Makes (or remakes) the report. Uses one of today's allowance. */
export async function createReport(user: User, pair: Pair): Promise<StoredReport> {
  const av = await availability(user, pair);
  if (!av.available) throw unavailableError(av.reason);
  const c = buildContext(pair, await getConfig("matching.weights"));
  await spend(user, "COMPAT_REPORT");
  let content: ReportContent, source: "AI" | "RULES" = "RULES";
  if (llmEnabled()) {
    try { content = await aiReport(c); source = "AI"; } catch (e) { console.warn("[ai-compat] report fell back to rules:", (e as Error).message); content = rulesReport(c); }
  } else content = rulesReport(c);
  const id = crypto.randomUUID();
  await db.delete(schema.compatibilityReports).where(and(eq(schema.compatibilityReports.viewerId, user.id), eq(schema.compatibilityReports.subjectId, pair.other.row.user.id)));
  await db.insert(schema.compatibilityReports).values({ id, viewerId: user.id, subjectId: pair.other.row.user.id, score: c.score, content: seal(JSON.stringify(content), aad(id)), source, model: source === "AI" ? llmModel() : null });
  return (await getReport(user.id, pair.other.row.user.id))!;
}

export async function askQuestion(user: User, pair: Pair, input: { question?: string; preset?: PresetKey }) {
  const report = await getReport(user.id, pair.other.row.user.id);
  if (!report) throw new ApiError(409, "Make the compatibility report first.", "no_report");
  const av = await availability(user, pair);
  if (!av.available) throw unavailableError(av.reason);
  const max = await getConfig("compat.ai.questionsPerReport");
  if (report.questions.length >= max) throw new ApiError(429, `You've asked ${max} questions about this report. Make a new report to ask more.`, "question_limit");
  const c = buildContext(pair, await getConfig("matching.weights"));
  const preset = input.preset ? SUGGESTED_QUESTIONS.find((q) => q.key === input.preset) : undefined;
  const question = (preset ? withPronouns(preset.text, c.p) : input.question ?? "").trim().slice(0, 300);
  if (!question) throw new ApiError(422, "Type a question.", "empty");
  let answer: string, source: "AI" | "RULES" = "RULES";
  if (isSensitiveQuestion(question)) {
    answer = declineText(c.p); // not counted against the allowance
  } else if (llmEnabled()) {
    await spend(user, "COMPAT_QUESTION");
    try { answer = await aiAnswer(c, report.content, question, report.questions.map((q) => ({ q: q.question, a: q.answer }))); source = "AI"; }
    catch { answer = preset ? rulesAnswer(c, report.content, preset.key) : "Sorry, I couldn't answer that just now. Please try again in a moment."; }
  } else if (preset) {
    answer = rulesAnswer(c, report.content, preset.key);
  } else {
    throw new ApiError(503, "Typed questions need the AI service, which isn't switched on yet. Try one of the suggested questions.", "ai_off");
  }
  await db.insert(schema.compatibilityQuestions).values({ reportId: report.id, question: seal(question, aad(report.id)), answer: seal(answer, aad(report.id)), source });
  return (await getReport(user.id, pair.other.row.user.id))!;
}

export async function deleteReport(viewerId: string, subjectId: string) {
  await db.delete(schema.compatibilityReports).where(and(eq(schema.compatibilityReports.viewerId, viewerId), eq(schema.compatibilityReports.subjectId, subjectId)));
}

/** For data export: the member's own reports (about others). Reports others made about them are not theirs to read. */
export async function reportsForExport(userId: string) {
  const rows = await db.select().from(schema.compatibilityReports).where(eq(schema.compatibilityReports.viewerId, userId));
  return Promise.all(rows.map(async (r) => ({ subjectId: r.subjectId, ...(await getReport(userId, r.subjectId))! })));
}

/** Account deletion: reports by or about the member, and their usage log. */
export async function deleteAllFor(userId: string) {
  await db.delete(schema.compatibilityReports).where(or(eq(schema.compatibilityReports.viewerId, userId), eq(schema.compatibilityReports.subjectId, userId)));
  await db.delete(schema.aiUsage).where(eq(schema.aiUsage.userId, userId));
}

export function unavailableError(reason: string | null) {
  if (reason === "opted_out") return new ApiError(403, "This member has chosen not to be included in AI compatibility reports.", "opted_out");
  if (reason === "audience") return new ApiError(403, "The compatibility report isn't available for this profile.", "not_available");
  return new ApiError(403, "The compatibility report isn't available right now.", "off");
}
