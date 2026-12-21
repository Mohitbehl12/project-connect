import { purgeEndedChatMedia } from "@/lib/chatMedia";
import { endCallsBetween } from "@/lib/calls";
import { z } from "zod";
import { and, eq, gte, isNotNull, or } from "drizzle-orm";
import { db, schema } from "@/db";
import { ApiError, ok, parseBody, route } from "@/lib/http";
import { REPORT_CATEGORIES, REPORT_PRIORITY, type ReportCategory } from "@/lib/constants";
import { rateLimit } from "@/lib/ratelimit";
import { getConfig } from "@/lib/config";
import { notify } from "@/lib/notify";
import { audit } from "@/lib/audit";
import { orderedPair } from "@/lib/matches";
import { caseNo, interimTakedown, logAutomatedDecision, underageCheck } from "@/lib/safety";
import { addRiskSignal } from "@/lib/risk";
import { reviewPromise } from "@/lib/reportSla";

const Body = z.object({
  reportedId: z.string().min(1).max(64),
  category: z.enum(Object.keys(REPORT_CATEGORIES) as [string, ...string[]]),
  details: z.string().trim().max(1000).default(""),
  matchId: z.string().max(64).optional(),
  messageId: z.string().max(64).optional(),
  alsoBlock: z.boolean().default(true),
});

export const POST = route(async ({ req, user }) => {
  await rateLimit(`report:${user.id}`, 20, 60 * 60_000);
  const b = await parseBody(req, Body);
  if (b.reportedId === user.id) throw new ApiError(400, "You can't report yourself.", "self");
  const target = await db.query.users.findFirst({ where: eq(schema.users.id, b.reportedId) });
  if (!target) throw new ApiError(404, "This profile no longer exists.", "not_found");

  // A message being reported must belong to a match the reporter is part of.
  if (b.messageId) {
    const msg = await db.query.messages.findFirst({ where: eq(schema.messages.id, b.messageId) });
    const m = msg && (await db.query.matches.findFirst({ where: eq(schema.matches.id, msg.matchId) }));
    if (!m || (m.userAId !== user.id && m.userBId !== user.id) || msg!.senderId !== b.reportedId)
      throw new ApiError(404, "Message not found.", "not_found");
    b.matchId = m.id;
  }

  const [report] = await db.insert(schema.reports).values({
    caseNo: caseNo("R"), reporterId: user.id, reportedId: b.reportedId, category: b.category, details: b.details,
    matchId: b.matchId ?? null, messageId: b.messageId ?? null, priority: REPORT_PRIORITY[b.category as ReportCategory],
  }).returning();

  if (b.alsoBlock) {
    await db.insert(schema.blocks).values({ blockerId: user.id, blockedId: b.reportedId }).onConflictDoNothing();
    const [a, z2] = orderedPair(user.id, b.reportedId);
    await db.update(schema.matches).set({ status: "UNMATCHED", unmatchedBy: user.id, endedAt: new Date() })
      .where(and(eq(schema.matches.userAId, a), eq(schema.matches.userBId, z2)));
    await endCallsBetween(user.id, b.reportedId);
    await purgeEndedChatMedia();
  }

  // Auto-suspend pending review when several different people report the same account.
  const threshold = await getConfig("safety.autoSuspendReportThreshold");
  const recent = await db.select({ r: schema.reports.reporterId }).from(schema.reports)
    .where(and(eq(schema.reports.reportedId, b.reportedId), isNotNull(schema.reports.reporterId), gte(schema.reports.createdAt, new Date(Date.now() - 30 * 86400_000))));
  const distinct = new Set(recent.map((x) => x.r)).size;
  if (distinct >= 2) await addRiskSignal(target.id, "REPEATED_REPORTS", 15, `${distinct} people in 30 days`);
  // Possible minor: two different people saying so is enough to hide the profile while a person checks.
  if (b.category === "UNDERAGE") await underageCheck(target.id);
  // Intimate images or impersonation: hide the reported media and profile now, before review (IT Rules r.3(2)(b)).
  const interim = await interimTakedown(report);
  await audit(user.id, "report.create", "report", report.id, { caseNo: report.caseNo, category: b.category, blocked: b.alsoBlock });
  if (distinct >= threshold && target.status === "ACTIVE") {
    await db.update(schema.users).set({ status: "SUSPENDED" }).where(eq(schema.users.id, target.id));
    await audit(null, "safety.auto_suspend", "user", target.id, { distinctReporters: distinct });
    await logAutomatedDecision({ userId: target.id, kind: "SUSPENSION", decision: "SUSPENDED_PENDING_REVIEW", reason: `Several different people reported this account (${distinct} in 30 days). It is paused until a person reviews it.`, system: "rules:report-threshold" });
    await notify(target.id, "MODERATION", "Your account is under review", "We've paused your account while our team reviews reports. You'll hear from us soon. If you think this is a mistake, you can appeal from Safety.", "/safety");
  }

  const when = reviewPromise(report.priority);
  const hidden = interim.held || interim.restricted
    ? ` We've already hidden ${interim.held ? "that message and " : ""}their profile while we review it.` : "";
  await notify(user.id, "REPORT", "Your report has been received", `Case ${report.caseNo}. Our safety team will review it (${when})${b.alsoBlock ? ", and you won't see this person again" : ""}.${hidden}`);
  return ok({ id: report.id, caseNo: report.caseNo, reviewWithin: when, interim, message: `Your report has been received. Your case number is ${report.caseNo}. A person will review it, ${when}.${hidden}`, blocked: b.alsoBlock }, 201);
});

/** My submitted reports and their status (no details about actions taken against the other person). */
export const GET = route(async ({ user }) => {
  const rows = await db.select({ id: schema.reports.id, caseNo: schema.reports.caseNo, category: schema.reports.category, status: schema.reports.status, priority: schema.reports.priority, createdAt: schema.reports.createdAt })
    .from(schema.reports).where(or(eq(schema.reports.reporterId, user.id)));
  return ok({ reports: rows.map(({ priority, ...r }) => ({ ...r, status: r.status === "OPEN" ? "Under review" : "Reviewed", reviewWithin: r.status === "OPEN" ? reviewPromise(priority) : null })) });
}, { allowSuspended: true });
