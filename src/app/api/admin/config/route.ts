import { z } from "zod";
import { asc, eq } from "drizzle-orm";
import { db, schema } from "@/db";
import { ApiError, ok, parseBody, route } from "@/lib/http";
import { CONFIG_DEFAULTS, getConfig, setConfig } from "@/lib/config";
import { audit } from "@/lib/audit";
import { can } from "@/lib/rbac";


export const GET = route(async () => {
  const plans = await db.select().from(schema.plans).orderBy(asc(schema.plans.sortOrder));
  const prices = await db.select().from(schema.planPrices);
  const config: Record<string, unknown> = {};
  for (const k of Object.keys(CONFIG_DEFAULTS) as (keyof typeof CONFIG_DEFAULTS)[]) config[k] = await getConfig(k);
  return ok({
    config,
    plans: plans.map((p) => ({ ...p, features: JSON.parse(p.features), prices: prices.filter((x) => x.planId === p.id) })),
  });
}, { permission: "admin.access" });

const W = z.number().min(0).max(100);
const Body = z.object({
  config: z.object({
    "matching.weights": z.object({ intent: W, interests: W, personality: W, lifestyle: W, distance: W, age: W, quality: W }).optional(),
    "chat.maxUnansweredMessages": z.number().int().min(1).max(50).optional(),
    "chat.mediaAfterMessagesEach": z.number().int().min(0).max(50).optional(),
    "chat.kindnessCheck": z.boolean().optional(),
    "calls.enabled": z.boolean().optional(),
    "calls.minMessagesEach": z.number().int().min(0).max(50).optional(),
    "discovery.batchSize": z.number().int().min(5).max(100).optional(),
    "safety.autoSuspendReportThreshold": z.number().int().min(2).max(100).optional(),
    "billing.genderPricingCountries": z.array(z.string().regex(/^[A-Z]{2}$/)).max(50).optional(),
    "billing.reminderDays": z.number().int().min(1).max(14).optional(),
    "billing.graceDays": z.number().int().min(0).max(14).optional(),
    "billing.seller": z.object({ name: z.string().max(120), address: z.string().max(300), gstin: z.string().max(20), email: z.string().max(120), gstRatePct: z.number().min(0).max(40) }).optional(),
    "beta.inviteOnly": z.boolean().optional(),
    "beta.inviteCodes": z.array(z.string().trim().toUpperCase().regex(/^[A-Z0-9]{4,20}$/, "Codes are 4–20 letters and digits")).max(200).optional(),
    "beta.maxMembers": z.number().int().min(0).max(10_000_000).optional(),
    "referral.rewardDays": z.number().int().min(0).max(90).optional(),
    "referral.monthlyCap": z.number().int().min(0).max(100).optional(),
    "rewards.completeProfileBoostMinutes": z.number().int().min(0).max(1440).optional(),
    "rewards.womenFreeForever": z.boolean().optional(),
    "rewards.menTrialDays": z.number().int().min(0).max(90).optional(),
    "rewards.verifiedPremiumDays": z.number().int().min(0).max(90).optional(),
    "retention.deletedMessageDays": z.number().int().min(7).max(3650).optional(),
    "retention.loginEventDays": z.number().int().min(30).max(3650).optional(),
    "retention.endedChatDays": z.number().int().min(7).max(3650).optional(),
    "retention.reportedChatDays": z.number().int().min(30).max(3650).optional(),
    "retention.closedReportDays": z.number().int().min(90).max(3650).optional(),
    "retention.callMetadataDays": z.number().int().min(7).max(3650).optional(),
    "retention.callRequestDays": z.number().int().min(7).max(3650).optional(),
    "retention.notificationDays": z.number().int().min(7).max(3650).optional(),
    "retention.resolvedRiskSignalDays": z.number().int().min(30).max(3650).optional(),
    "retention.automatedDecisionDays": z.number().int().min(90).max(3650).optional(),
    "retention.auditLogDays": z.number().int().min(365).max(3650).optional(),
    "retention.inactiveAccountMonths": z.number().int().min(0).max(120).optional(),
    "chat.massMessagingMatches": z.number().int().min(0).max(200).optional(),
    "ads.enabled": z.boolean().optional(),
    "ops.thresholds": z.object({ errorRatePct: z.number().min(0.1).max(50), minRequests: z.number().int().min(5).max(100000), p95Ms: z.number().int().min(100).max(60000), p95SlowMs: z.number().int().min(100).max(60000),
      memoryPct: z.number().min(30).max(99), dbMs: z.number().int().min(20).max(10000), diskFreePct: z.number().min(1).max(60), failedLogins15m: z.number().int().min(5).max(100000), failedLoginsPerIp15m: z.number().int().min(3).max(10000), signalFailPct: z.number().min(1).max(100) }).optional(),
    "ops.autoRollback": z.boolean().optional(),
    "ops.alertMinSeverity": z.enum(["LOW", "MEDIUM", "HIGH", "CRITICAL"]).optional(),
    "ops.issueMinSeverity": z.enum(["LOW", "MEDIUM", "HIGH", "CRITICAL"]).optional(),
    "ads.pricing": z.object({ cpmMinor: z.number().int().min(100).max(10_000_000), cpcMinor: z.number().int().min(10).max(1_000_000), cpaMinor: z.number().int().min(10).max(10_000_000), fixedPerDayMinor: z.number().int().min(100).max(100_000_000) }).optional(),
    "ads.frequencyPerCampaignPerDay": z.number().int().min(1).max(20).optional(),
    "ads.maxPerMemberPerDay": z.number().int().min(0).max(50).optional(),
    "ads.discoverEvery": z.number().int().min(4).max(50).optional(),
    "ads.minDailyBudgetMinor": z.number().int().min(100).max(10_000_000).optional(),
    "ads.minTopupMinor": z.number().int().min(100).max(100_000_000).optional(),
    "flirt.dailySparks": z.number().int().min(0).max(50).optional(),
    "compat.ai.enabled": z.boolean().optional(),
    "compat.ai.audience": z.enum(["WOMEN_VIEWING_MEN", "EVERYONE"]).optional(),
    "compat.ai.freeDaily": z.number().int().min(0).max(50).optional(),
    "compat.ai.premiumDaily": z.number().int().min(1).max(500).optional(),
    "compat.ai.questionsPerReport": z.number().int().min(0).max(50).optional(),
    "assistant.enabled": z.boolean().optional(),
    "assistant.freeDaily": z.number().int().min(0).max(200).optional(),
    "assistant.premiumDaily": z.number().int().min(1).max(1000).optional(),
    "flirt.maxUnansweredFlirts": z.number().int().min(1).max(20).optional(),
    "admin.idleTimeoutMinutes": z.number().int().min(5).max(240).optional(),
    "admin.sensitiveViewsPerHourAlert": z.number().int().min(5).max(10000).optional(),
    "moderation.photoScreening": z.enum(["auto", "review", "off"]).optional(),
    "legal.contacts": z.object({
      companyName: z.string().max(120), supportEmail: z.string().max(120), safetyEmail: z.string().max(120), privacyEmail: z.string().max(120),
      registeredAddress: z.string().max(300).optional(), courtsCity: z.string().max(80).optional(),
      grievanceOfficer: z.object({ name: z.string().max(80), designation: z.string().max(80), email: z.string().max(120), phone: z.string().max(30), address: z.string().max(300) }),
    }).optional(),
  }).optional(),
  plans: z.array(z.object({
    id: z.string(),
    name: z.string().trim().min(1).max(40).optional(),
    active: z.boolean().optional(),
    features: z.object({
      dailyLikes: z.number().int().min(-1), dailyPriorityLikes: z.number().int().min(0), seeWhoLiked: z.boolean(),
      advancedFilters: z.boolean(), incognito: z.boolean(), travelMode: z.boolean(), monthlyBoosts: z.number().int().min(0),
    }).optional(),
    prices: z.array(z.object({
      id: z.string().optional(), country: z.string().regex(/^([A-Z]{2}|\*)$/), currency: z.string().regex(/^[A-Z]{3}$/),
      amountMinor: z.number().int().min(0), promoMinor: z.number().int().min(0).nullable().optional(),
      durationDays: z.number().int().min(1).max(366), active: z.boolean().default(true),
      segment: z.string().regex(/^(\*|gender:(MAN|WOMAN|NONBINARY))$/).default("*"),
      appleProductId: z.string().regex(/^[A-Za-z0-9._]{1,100}$/).nullable().optional(),
      googleProductId: z.string().regex(/^[a-z0-9][a-z0-9._]{0,99}$/).nullable().optional(),
    })).optional(),
  })).optional(),
});

export const PUT = route(async ({ req, user }) => {
  const b = await parseBody(req, Body);
  if (b.config) {
    if (!can(user.role, "config.edit")) throw new ApiError(403, "You don't have permission to change settings.", "forbidden");
    for (const [k, v] of Object.entries(b.config)) {
      if (v === undefined) continue;
      const before = await getConfig(k as keyof typeof CONFIG_DEFAULTS);
      await setConfig(k as keyof typeof CONFIG_DEFAULTS, v, user.id);
      await audit(user.id, "config.update", "config", k, { before, after: v });
    }
  }
  if (b.plans) {
    if (!can(user.role, "plans.edit")) throw new ApiError(403, "You don't have permission to change plans.", "forbidden");
    for (const p of b.plans) {
      const set: Record<string, unknown> = {};
      if (p.name) set.name = p.name;
      if (p.active !== undefined) set.active = p.active;
      if (p.features) set.features = JSON.stringify(p.features);
      if (Object.keys(set).length) await db.update(schema.plans).set(set).where(eq(schema.plans.id, p.id));
      for (const pr of p.prices ?? []) {
        const vals = { country: pr.country, currency: pr.currency, amountMinor: pr.amountMinor, promoMinor: pr.promoMinor ?? null, durationDays: pr.durationDays, active: pr.active, segment: pr.segment,
          ...(pr.appleProductId !== undefined ? { appleProductId: pr.appleProductId || null } : {}), ...(pr.googleProductId !== undefined ? { googleProductId: pr.googleProductId || null } : {}) };
        // A changed amount needs a new gateway plan; existing subscribers keep their price until they change plan.
        if (pr.id) {
          const before = await db.query.planPrices.findFirst({ where: eq(schema.planPrices.id, pr.id) });
          if (before && (before.amountMinor !== pr.amountMinor || before.durationDays !== pr.durationDays)) Object.assign(vals, { providerPlanId: null });
        }
        if (pr.id) await db.update(schema.planPrices).set(vals).where(eq(schema.planPrices.id, pr.id));
        else await db.insert(schema.planPrices).values({ planId: p.id, ...vals });
      }
      await audit(user.id, "plans.update", "plan", p.id, p);
    }
  }
  return ok({ saved: true });
}, { permission: "admin.access" });
