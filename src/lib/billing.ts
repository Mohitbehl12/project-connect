import "server-only";
import { liveKeysPresent } from "./payments/live";
import { and, desc, eq, inArray, isNotNull, isNull, lte, ne, or, sql } from "drizzle-orm";
import { db, schema } from "@/db";
import type { User } from "@/db/schema";
import { audit } from "./audit";
import { getConfig, type PlanFeatures } from "./config";
import { ApiError } from "./http";
import { notify } from "./notify";
import { mockProvider } from "./payments/mock";
import { razorpayProvider } from "./payments/razorpay";
import { friendlyFailure, type BillingEvent, type PaymentProvider } from "./payments/types";
import { accountTokenFor, storeBillingEnabled, type StoreName, type StoreState } from "./payments/stores";
import { buildQuote, eligibleOffers, formatDate, formatMoney, offersApplyTo, periodWord, pickPrice, planName, priceOptions, type Buyer, type OfferRow, type PriceRow, type Quote } from "./pricing";
import { addRiskSignal } from "./risk";

const DAY = 86_400_000;
const LIVE = ["TRIALING", "ACTIVE", "PAST_DUE", "CANCELLED"] as const; // statuses that can still grant access

// ---------------------------------------------------------------------------
// Providers
// ---------------------------------------------------------------------------

export function mockAllowed() {
  return !liveKeysPresent() && (process.env.NODE_ENV !== "production" || process.env.ENABLE_MOCK_PAYMENTS === "true");
}

/** Which gateway new checkouts use: BILLING_PROVIDER=razorpay with keys set, otherwise the test provider. */
export function checkoutProvider(): PaymentProvider {
  if (process.env.BILLING_PROVIDER === "razorpay" && process.env.RAZORPAY_KEY_ID && process.env.RAZORPAY_KEY_SECRET) return razorpayProvider;
  if (!mockAllowed()) throw new ApiError(503, "Payments aren't set up yet. Please try again later.", "payments_disabled");
  return mockProvider;
}

export function providerByName(name: string): PaymentProvider | null {
  if (name === "RAZORPAY") return razorpayProvider;
  if (name === "MOCK" || name === "REWARD") return mockProvider;
  return null;
}

// ---------------------------------------------------------------------------
// Buyer + catalogue
// ---------------------------------------------------------------------------

export async function loadBuyer(user: User): Promise<Buyer> {
  const profile = await db.query.profiles.findFirst({ where: eq(schema.profiles.userId, user.id) });
  const subs = await db.select().from(schema.subscriptions).where(and(eq(schema.subscriptions.userId, user.id), ne(schema.subscriptions.provider, "REWARD")));
  const now = Date.now();
  const activeNow = subs.some((s) => (LIVE as readonly string[]).includes(s.status) && s.endsAt.getTime() > now);
  const paidOffers = await db.select({ offerId: schema.payments.offerId }).from(schema.payments)
    .where(and(eq(schema.payments.userId, user.id), inArray(schema.payments.status, ["CAPTURED", "REFUNDED", "PARTIALLY_REFUNDED"]), isNotNull(schema.payments.offerId)));
  const usedOfferIds = [...new Set(paidOffers.map((p) => p.offerId!))];

  // Intro offers are once per person: check this account and any account sharing its phone or app install.
  const introOffers = await db.select({ id: schema.offers.id }).from(schema.offers).where(eq(schema.offers.kind, "INTRO"));
  const introIds = introOffers.map((o) => o.id);
  let introUsed = usedOfferIds.some((id) => introIds.includes(id));
  if (!introUsed && introIds.length && (user.signupInstallId || user.phone)) {
    const twins = await db.select({ id: schema.users.id }).from(schema.users).where(and(ne(schema.users.id, user.id), or(
      user.signupInstallId ? eq(schema.users.signupInstallId, user.signupInstallId) : sql`0`,
      user.phone ? eq(schema.users.phone, user.phone) : sql`0`,
    )));
    if (twins.length) {
      const reused = await db.select({ id: schema.payments.id }).from(schema.payments).where(and(
        inArray(schema.payments.userId, twins.map((t) => t.id)), inArray(schema.payments.offerId, introIds), inArray(schema.payments.status, ["CAPTURED", "REFUNDED", "PARTIALLY_REFUNDED"]),
      )).limit(1);
      introUsed = reused.length > 0;
    }
  }

  const redemptions = await db.select({ couponId: schema.couponRedemptions.couponId, n: sql<number>`count(*)` })
    .from(schema.couponRedemptions).where(eq(schema.couponRedemptions.userId, user.id)).groupBy(schema.couponRedemptions.couponId);

  return {
    gender: profile?.gender ?? null,
    country: profile?.country ?? "IN",
    everPaid: (await db.select({ id: schema.payments.id }).from(schema.payments).where(and(eq(schema.payments.userId, user.id), eq(schema.payments.status, "CAPTURED"))).limit(1)).length > 0,
    activeNow,
    introUsed,
    usedOfferIds,
    couponUses: Object.fromEntries(redemptions.map((r) => [r.couponId, Number(r.n)])),
  };
}

async function priceRows(): Promise<(PriceRow & { providerPlanId: string | null; appleProductId: string | null; googleProductId: string | null })[]> {
  const rows = await db.select({ p: schema.planPrices, code: schema.plans.code })
    .from(schema.planPrices).innerJoin(schema.plans, eq(schema.plans.id, schema.planPrices.planId))
    .where(and(eq(schema.planPrices.active, true), eq(schema.plans.active, true)));
  return rows.map(({ p, code }) => ({ ...p, planCode: code }));
}

async function offerRows(): Promise<OfferRow[]> {
  return db.select().from(schema.offers).where(eq(schema.offers.active, true));
}

async function couponByCode(code: string) {
  return (await db.query.coupons.findFirst({ where: eq(schema.coupons.code, code.trim().toUpperCase()) })) ?? null;
}

type QuoteCtx = { buyer: Awaited<ReturnType<typeof loadBuyer>>; prices: Awaited<ReturnType<typeof priceRows>>; offers: Awaited<ReturnType<typeof offerRows>>; genderCountries: string[]; reminderDays: number };
async function quoteCtx(user: User): Promise<QuoteCtx> {
  const [buyer, prices, offers, genderCountries, reminderDays] = await Promise.all([
    loadBuyer(user), priceRows(), offerRows(), getConfig("billing.genderPricingCountries"), getConfig("billing.reminderDays"),
  ]);
  return { buyer, prices, offers, genderCountries, reminderDays };
}

/** `ctx` lets a caller quoting many plans load the buyer, prices and offers once instead of per quote. */
export async function quoteFor(user: User, planCode: string, opts: { coupon?: string | null; offerId?: string | null; durationDays?: number | null } = {}, ctx?: QuoteCtx): Promise<Quote> {
  const { buyer, prices, offers, genderCountries, reminderDays } = ctx ?? (await quoteCtx(user));
  const price = pickPrice(prices, planCode, buyer, genderCountries, opts.durationDays);
  if (!price || planCode === "FREE")
    throw new ApiError(404, opts.durationDays ? "That billing period isn't available for this plan." : "That plan isn't available in your country.", "not_found");
  const now = new Date();
  // Passes are standalone; intro/discount offers only apply to the monthly price.
  const eligible = eligibleOffers(offers, planCode, buyer, now, genderCountries).filter((o) => o.kind === "PASS" || offersApplyTo(price.durationDays));
  let offer: OfferRow | null;
  if (opts.offerId) {
    offer = eligible.find((o) => o.id === opts.offerId) ?? null;
    if (!offer) throw new ApiError(410, "That offer isn't available on your account any more.", "offer_unavailable");
  } else {
    offer = eligible.find((o) => o.kind !== "PASS") ?? null;
  }
  const coupon = opts.coupon?.trim() ? { row: await couponByCode(opts.coupon), code: opts.coupon.trim() } : null;
  return buildQuote({ price, offer, coupon, buyer, now, genderCountries, reminderDays });
}

/** Everything the Premium screen needs: plans with personalised quotes, passes, and current status. */
export async function catalogue(user: User) {
  const membership = await membershipStatus(user.id);
  if (membership.state === "FREE_FOREVER")
    return { plans: [], passes: [], subscription: await subscriptionSummary(user.id), membership, freeForever: true, provider: checkoutProviderName(), appleIap: { enabled: false }, store: { enabled: false } };
  const plans = await db.select().from(schema.plans).where(and(eq(schema.plans.active, true), ne(schema.plans.code, "FREE"))).orderBy(schema.plans.sortOrder);
  const out = [];
  const ctx = await quoteCtx(user); // one load for every plan and period below (was ~5 queries per quote)
  for (const p of plans) {
    try {
      const quote = await quoteFor(user, p.code, {}, ctx);
      // Every billing period on offer (e.g. monthly, 3, 6 and 12 months), each with its own quote.
      const options = [];
      for (const pr of priceOptions(ctx.prices, p.code, ctx.buyer, ctx.genderCountries)) {
        const q = pr.id === quote.priceId ? quote : await quoteFor(user, p.code, { durationDays: pr.durationDays }, ctx);
        options.push({ durationDays: pr.durationDays, label: periodLabel(pr.durationDays), perMonthMinor: Math.round((pr.amountMinor * 30) / pr.durationDays), quote: q, store: storeIds(pr) });
      }
      out.push({ code: p.code, name: p.name, features: JSON.parse(p.features) as PlanFeatures, quote, options });
    } catch { /* plan not sold in this country */ }
  }
  const { buyer, offers, genderCountries, reminderDays, prices } = ctx;
  const passes: Quote[] = [];
  for (const p of plans) {
    const price = pickPrice(prices, p.code, buyer, genderCountries);
    if (!price) continue;
    for (const o of eligibleOffers(offers, p.code, buyer, new Date(), genderCountries).filter((x) => x.kind === "PASS"))
      passes.push(buildQuote({ price, offer: o, buyer, now: new Date(), genderCountries, reminderDays }));
  }
  return {
    plans: out, passes, subscription: await subscriptionSummary(user.id), membership, freeForever: false, provider: checkoutProviderName(),
    appleIap: { enabled: storeBillingEnabled() },
    // In-app purchase: the ids that tie a purchase to this account (Apple appAccountToken / Google obfuscated id).
    store: storeBillingEnabled() ? { enabled: true, appleAccountToken: accountTokenFor("APPLE", user.id), googleAccountId: accountTokenFor("GOOGLE", user.id) } : { enabled: false },
  };
}

function periodLabel(d: number) {
  const w = periodWord(d);
  return w === "month" ? "1 month" : w === "year" ? "12 months" : w;
}

function checkoutProviderName() {
  try { return checkoutProvider().name; } catch { return "NONE"; }
}

// ---------------------------------------------------------------------------
// Checkout
// ---------------------------------------------------------------------------

export async function startCheckout(user: User, input: { planCode: string; offerId?: string | null; coupon?: string | null; durationDays?: number | null; acceptTerms: boolean; expectedTodayMinor: number }) {
  if ((await membershipStatus(user.id)).state === "FREE_FOREVER") throw new ApiError(409, "Everything is already free for you — there's nothing to buy.", "free_forever");
  if (!input.acceptTerms) throw new ApiError(422, "Please confirm you understand the subscription terms.", "terms_required");
  if (user.riskLevel === "HIGH" && user.selfieStatus !== "VERIFIED")
    throw new ApiError(403, "For your security, please complete selfie verification before subscribing.", "verification_required");
  const quote = await quoteFor(user, input.planCode, { coupon: input.coupon, offerId: input.offerId, durationDays: input.durationDays });
  if (input.coupon && quote.couponError) throw new ApiError(422, quote.couponError, "coupon_invalid");
  if (quote.todayMinor !== input.expectedTodayMinor)
    throw new ApiError(409, "The price changed since you opened this screen. Please review it again.", "price_changed");

  const live = await liveSubscription(user.id);
  if (live && live.provider !== "REWARD" && live.kind === "RECURRING" && quote.kind === "RECURRING")
    throw new ApiError(409, "You already have an active plan. You can change plans from My Subscription.", "already_subscribed");

  const provider = checkoutProvider();
  const now = new Date();
  // Abandoned checkouts are closed so only one is ever pending: their payments can no longer settle
  // (a late capture is refunded, see activateClaimed) and their gateway mandates are cancelled.
  const stale = await db.select().from(schema.subscriptions).where(and(eq(schema.subscriptions.userId, user.id), eq(schema.subscriptions.status, "PENDING")));
  for (const st of stale) {
    if (st.providerRef && st.kind === "RECURRING" && st.provider === "RAZORPAY") await razorpayProvider.cancelAtCycleEnd(st.providerRef).catch(() => {});
    await db.update(schema.subscriptions).set({ status: "EXPIRED", endsAt: now }).where(eq(schema.subscriptions.id, st.id));
    await db.update(schema.payments).set({ status: "FAILED", failureCode: "REPLACED", failureReason: "You started a new checkout." }).where(and(eq(schema.payments.subscriptionId, st.id), eq(schema.payments.status, "CREATED")));
  }

  const [sub] = await db.insert(schema.subscriptions).values({
    userId: user.id, planCode: quote.planCode, priceId: quote.priceId, provider: provider.name, status: "PENDING",
    kind: quote.kind, amountMinor: quote.kind === "PASS" ? quote.todayMinor : quote.regularMinor, currency: quote.currency,
    periodDays: quote.periodDays, offerId: quote.offer?.id ?? null, couponCode: quote.coupon?.code ?? null,
    introEndsAt: quote.introDays ? quote.nextChargeAt : null, nextChargeAt: quote.nextChargeAt, nextChargeMinor: quote.nextChargeMinor,
    termsAcceptedAt: now, endsAt: now,
  }).returning();
  const [payment] = await db.insert(schema.payments).values({
    userId: user.id, subscriptionId: sub.id, provider: provider.name, purpose: quote.kind === "PASS" ? "PASS" : "INITIAL",
    amountMinor: quote.todayMinor, currency: quote.currency, planCode: quote.planCode, offerId: quote.offer?.id ?? null,
    couponCode: quote.coupon?.code ?? null, discountMinor: quote.discountMinor,
  }).returning();

  const profile = await db.query.profiles.findFirst({ where: eq(schema.profiles.userId, user.id) });
  const price = await db.query.planPrices.findFirst({ where: eq(schema.planPrices.id, quote.priceId) });
  const session = await provider.createCheckout({
    ourPaymentId: payment.id, ourSubscriptionId: sub.id, kind: quote.kind, planCode: quote.planCode, planName: planName(quote.planCode),
    currency: quote.currency, todayMinor: quote.todayMinor, regularMinor: quote.regularMinor, periodDays: quote.periodDays,
    firstChargeAt: quote.nextChargeAt, providerPlanId: price?.providerPlanId ?? null,
    customer: { name: profile?.firstName ?? "", email: user.email, phone: user.phone },
  });
  await db.update(schema.subscriptions).set({ providerRef: session.providerRef }).where(eq(schema.subscriptions.id, sub.id));
  if (session.providerOrderId) await db.update(schema.payments).set({ providerOrderId: session.providerOrderId }).where(eq(schema.payments.id, payment.id));
  if (session.providerPlanId && price) await db.update(schema.planPrices).set({ providerPlanId: session.providerPlanId }).where(eq(schema.planPrices.id, price.id));
  await audit(user.id, "billing.checkout", "payment", payment.id, { plan: quote.planCode, today: quote.todayMinor, offer: quote.offer?.id, coupon: quote.coupon?.code, provider: provider.name });
  return { paymentId: payment.id, subscriptionId: sub.id, provider: provider.name, client: session.client, quote };
}

// ---------------------------------------------------------------------------
// Gateway events → our records (the only path that grants Premium)
// ---------------------------------------------------------------------------

async function nextInvoiceNo(at: Date) {
  const y = at.getUTCFullYear(), m = at.getUTCMonth();
  const start = m >= 3 ? y : y - 1; // Indian financial year: April–March
  const fy = `${start}-${String((start + 1) % 100).padStart(2, "0")}`;
  const [row] = await db.insert(schema.invoiceCounters).values({ fy, last: 1 })
    .onConflictDoUpdate({ target: schema.invoiceCounters.fy, set: { last: sql`${schema.invoiceCounters.last} + 1` } }).returning();
  return `PC/${fy}/${String(row.last).padStart(6, "0")}`;
}

/** Recomputes a person's plan from their subscriptions. The single place users.planCode is written for billing. */
export async function syncUserPlan(userId: string) {
  const graceDays = await getConfig("billing.graceDays");
  const subs = await db.select().from(schema.subscriptions).where(and(eq(schema.subscriptions.userId, userId), inArray(schema.subscriptions.status, [...LIVE])));
  const now = Date.now();
  const rank = (c: string) => ({ VIP: 3, PREMIUM_PLUS: 2, PREMIUM: 1 }[c] ?? 0);
  let best: { code: string; endsAt: Date } | null = null;
  for (const s of subs) {
    const until = s.status === "PAST_DUE" ? new Date(s.endsAt.getTime() + graceDays * DAY) : s.endsAt;
    if (until.getTime() <= now) continue;
    if (!best || rank(s.planCode) > rank(best.code) || (rank(s.planCode) === rank(best.code) && until > best.endsAt)) best = { code: s.planCode, endsAt: until };
  }
  await db.update(schema.users).set({ planCode: best?.code ?? "FREE", planEndsAt: best?.endsAt ?? null }).where(eq(schema.users.id, userId));
  return best;
}

/**
 * Finds our payment for a gateway event. The gateway's own references (order id, subscription id) win;
 * our id from the notes is only trusted when it agrees with them, because notes can be set by the browser.
 */
async function findPayment(ev: { ourPaymentId?: string | null; orderId?: string | null; subRef?: string | null; internal?: boolean }) {
  if (ev.orderId) {
    const byOrder = await db.query.payments.findFirst({ where: eq(schema.payments.providerOrderId, ev.orderId) });
    if (byOrder) return byOrder;
  }
  if (ev.ourPaymentId) {
    const p = await db.query.payments.findFirst({ where: eq(schema.payments.id, ev.ourPaymentId) });
    if (!p) return null;
    if (ev.internal && p.provider === "MOCK") return p; // test provider: the event came from our own server
    // Real gateway: our id must agree with the gateway's own reference for that payment.
    if (ev.orderId) return p.providerOrderId === ev.orderId ? p : null;
    if (ev.subRef && p.subscriptionId) {
      const sub = await db.query.subscriptions.findFirst({ where: eq(schema.subscriptions.id, p.subscriptionId) });
      return sub?.providerRef === ev.subRef ? p : null;
    }
    return null;
  }
  return null;
}

const SETTLEABLE = ["CREATED", "FAILED"]; // a failed attempt can still succeed on retry (same order / mandate)

async function subByRef(ref: string | null | undefined) {
  return ref ? (await db.query.subscriptions.findFirst({ where: eq(schema.subscriptions.providerRef, ref) })) ?? null : null;
}

export async function applyEvent(ev: BillingEvent): Promise<string> {
  switch (ev.t) {
    case "CAPTURED": {
      if (await db.query.payments.findFirst({ where: eq(schema.payments.providerPaymentId, ev.providerPaymentId) })) return "duplicate";
      let payment = await findPayment(ev);
      const sub = payment?.subscriptionId ? (await db.query.subscriptions.findFirst({ where: eq(schema.subscriptions.id, payment.subscriptionId) })) ?? null : await subByRef(ev.subRef);
      if ((!payment || !SETTLEABLE.includes(payment.status)) && sub) {
        // The first payment on a mandate settles the checkout's payment; later ones are renewals.
        payment = (await db.query.payments.findFirst({ where: and(eq(schema.payments.subscriptionId, sub.id), inArray(schema.payments.status, SETTLEABLE), ne(schema.payments.purpose, "RENEWAL")) })) ?? null;
      }
      if (payment && SETTLEABLE.includes(payment.status) && payment.purpose !== "RENEWAL") return activate(payment, sub, ev);
      if (sub && sub.kind === "RECURRING" && sub.providerRef === ev.subRef) return renew(sub, ev);
      if (payment) return "already_processed";
      await audit(null, "billing.unmatched_capture", "payment", null, { providerPaymentId: ev.providerPaymentId, amount: ev.amountMinor });
      return "unmatched";
    }
    case "FAILED": {
      const payment = (await findPayment(ev)) ?? (ev.subRef ? await db.query.payments.findFirst({ where: and(eq(schema.payments.status, "CREATED"), eq(schema.payments.subscriptionId, (await subByRef(ev.subRef))?.id ?? "")) }) : null);
      if (!payment || payment.status !== "CREATED") return "ignored";
      const reason = friendlyFailure(ev.code, ev.description);
      await db.update(schema.payments).set({ status: "FAILED", failureCode: ev.code.slice(0, 60), failureReason: reason, providerPaymentId: ev.providerPaymentId ?? null }).where(eq(schema.payments.id, payment.id));
      const recent = await db.select({ id: schema.payments.id }).from(schema.payments).where(and(eq(schema.payments.userId, payment.userId), eq(schema.payments.status, "FAILED"), sql`${schema.payments.createdAt} > ${Date.now() - DAY}`));
      if (recent.length >= 5) await addRiskSignal(payment.userId, "PAYMENT_FAILURES", 15, `${recent.length} failed payments in 24h`);
      await audit(null, "billing.payment_failed", "payment", payment.id, { code: ev.code });
      return "failed";
    }
    case "SUB_PAST_DUE":
    case "SUB_HALTED": {
      const sub = await subByRef(ev.subRef);
      if (!sub || !["ACTIVE", "TRIALING", "PAST_DUE"].includes(sub.status)) return "ignored";
      await db.update(schema.subscriptions).set({ status: "PAST_DUE" }).where(eq(schema.subscriptions.id, sub.id));
      const grace = await getConfig("billing.graceDays");
      await notify(sub.userId, "SUBSCRIPTION", "We couldn't process your renewal",
        `Your ${planName(sub.planCode)} stays on for ${grace} more days while we retry. You can update your payment method in My Subscription.`, "/subscription");
      await syncUserPlan(sub.userId);
      return "past_due";
    }
    case "SUB_CANCELLED": {
      const sub = await subByRef(ev.subRef);
      if (!sub || sub.status === "EXPIRED") return "ignored";
      await db.update(schema.subscriptions).set({ status: "CANCELLED", cancelAtPeriodEnd: true, nextChargeAt: null, nextChargeMinor: null }).where(eq(schema.subscriptions.id, sub.id));
      await syncUserPlan(sub.userId);
      return "cancelled";
    }
    case "REFUND_PROCESSED": {
      const r = (await db.query.refunds.findFirst({ where: eq(schema.refunds.providerRefundId, ev.providerRefundId) }))
        ?? (ev.ourRefundId ? await db.query.refunds.findFirst({ where: eq(schema.refunds.id, ev.ourRefundId) }) : undefined);
      if (!r || r.status === "PROCESSED") return "ignored";
      await finishRefund(r.id);
      return "refunded";
    }
    case "REFUND_FAILED": {
      await db.update(schema.refunds).set({ status: "FAILED" }).where(eq(schema.refunds.providerRefundId, ev.providerRefundId));
      return "refund_failed";
    }
    case "DISPUTE": {
      const p = await db.query.payments.findFirst({ where: eq(schema.payments.providerPaymentId, ev.providerPaymentId) });
      if (!p || p.disputed) return "ignored";
      await db.update(schema.payments).set({ disputed: true }).where(eq(schema.payments.id, p.id));
      await addRiskSignal(p.userId, "CHARGEBACK", 40, `Dispute on ${p.id}`);
      await audit(null, "billing.dispute", "payment", p.id, { amount: ev.amountMinor });
      return "disputed";
    }
  }
}

async function activate(payment: typeof schema.payments.$inferSelect, sub: typeof schema.subscriptions.$inferSelect | null, ev: Extract<BillingEvent, { t: "CAPTURED" }>) {
  if (ev.amountMinor < payment.amountMinor || ev.currency !== payment.currency) {
    // Never grant access for less than the quoted amount.
    await db.update(schema.payments).set({ status: "FAILED", failureCode: "AMOUNT_MISMATCH", failureReason: "We couldn't confirm this payment. Our team has been alerted.", providerPaymentId: ev.providerPaymentId }).where(eq(schema.payments.id, payment.id));
    await audit(null, "billing.amount_mismatch", "payment", payment.id, { expected: payment.amountMinor, got: ev.amountMinor, currency: ev.currency });
    return "amount_mismatch";
  }
  const now = new Date();
  // Claim the payment atomically: only one event (of several that can arrive together) proceeds.
  const claimed = await db.update(schema.payments).set({ status: "CAPTURED", providerPaymentId: ev.providerPaymentId, method: ev.method, paidAt: now, failureCode: null, failureReason: null })
    .where(and(eq(schema.payments.id, payment.id), inArray(schema.payments.status, SETTLEABLE))).returning({ id: schema.payments.id });
  if (!claimed.length) return "duplicate";
  try {
    return await activateClaimed(payment, sub, ev, now);
  } catch (e) {
    // Undo the claim so the gateway's retry of this webhook can finish the job.
    await db.update(schema.payments).set({ status: payment.status, providerPaymentId: null, paidAt: null, invoiceNo: null }).where(eq(schema.payments.id, payment.id));
    throw e;
  }
}

async function activateClaimed(payment: typeof schema.payments.$inferSelect, sub: typeof schema.subscriptions.$inferSelect | null, ev: Extract<BillingEvent, { t: "CAPTURED" }>, now: Date) {
  const invoiceNo = await nextInvoiceNo(now);
  await db.update(schema.payments).set({ invoiceNo }).where(eq(schema.payments.id, payment.id));
  if (sub && sub.status !== "PENDING") {
    // A checkout that was replaced or abandoned got paid anyway: keep the money on record, refund it, never double-activate.
    if (sub.providerRef && sub.kind === "RECURRING") await providerByName(sub.provider)?.cancelAtCycleEnd(sub.providerRef).catch(() => {});
    await db.insert(schema.refunds).values({ paymentId: payment.id, amountMinor: ev.amountMinor, reason: "Automatic: payment for a checkout that had been replaced or cancelled", requestedById: "system" });
    await audit(null, "billing.orphan_capture", "payment", payment.id, { subStatus: sub.status });
    await notify(payment.userId, "SUBSCRIPTION", "We received an extra payment", `${formatMoney(ev.amountMinor, ev.currency)} came in for a checkout you didn't finish. We'll refund it — no action needed.`, "/subscription");
    return "orphan_refund_requested";
  }
  if (sub) {
    const days = sub.kind === "PASS" ? sub.periodDays : sub.introEndsAt ? Math.round((sub.introEndsAt.getTime() - sub.startedAt.getTime()) / DAY) : sub.periodDays;
    const endsAt = new Date(now.getTime() + days * DAY);
    await db.update(schema.subscriptions).set({
      status: sub.kind === "PASS" ? "CANCELLED" : sub.introEndsAt ? "TRIALING" : "ACTIVE",
      startedAt: now, endsAt, introEndsAt: sub.introEndsAt ? endsAt : null,
      nextChargeAt: sub.kind === "PASS" ? null : endsAt, cancelAtPeriodEnd: sub.kind === "PASS",
    }).where(eq(schema.subscriptions.id, sub.id));
    // A new paid plan replaces any older one still running (e.g. a pass).
    await db.update(schema.subscriptions).set({ status: "EXPIRED", endsAt: now })
      .where(and(eq(schema.subscriptions.userId, sub.userId), ne(schema.subscriptions.id, sub.id), inArray(schema.subscriptions.status, ["TRIALING", "ACTIVE", "PAST_DUE"]), ne(schema.subscriptions.provider, "REWARD")));
  }
  if (payment.couponCode) {
    const c = await couponByCode(payment.couponCode);
    if (c) {
      await db.insert(schema.couponRedemptions).values({ couponId: c.id, userId: payment.userId, paymentId: payment.id, discountMinor: payment.discountMinor }).onConflictDoNothing();
      const inc = await db.update(schema.coupons).set({ usedCount: sql`${schema.coupons.usedCount} + 1` })
        .where(and(eq(schema.coupons.id, c.id), sql`(${schema.coupons.usageLimit} is null or ${schema.coupons.usedCount} < ${schema.coupons.usageLimit})`)).returning({ id: schema.coupons.id });
      if (!inc.length) await audit(null, "billing.coupon_over_limit", "coupon", c.id, { paymentId: payment.id }); // honoured: the person already paid the quoted price
    }
  }
  await syncUserPlan(payment.userId);
  const s = sub ? await db.query.subscriptions.findFirst({ where: eq(schema.subscriptions.id, sub.id) }) : null;
  await notify(payment.userId, "SUBSCRIPTION", "Payment successful 🎉",
    s?.nextChargeAt
      ? `${planName(payment.planCode)} is on. Next payment: ${formatMoney(s.nextChargeMinor ?? s.amountMinor, s.currency)} on ${formatDate(s.nextChargeAt)}. Invoice ${invoiceNo}.`
      : `${planName(payment.planCode)} is on until ${formatDate(s?.endsAt ?? now)}. Invoice ${invoiceNo}.`, "/subscription");
  await audit(null, "billing.captured", "payment", payment.id, { amount: ev.amountMinor, invoiceNo });
  return "activated";
}

async function renew(sub: typeof schema.subscriptions.$inferSelect, ev: Extract<BillingEvent, { t: "CAPTURED" }>) {
  const now = new Date();
  const owner = await db.query.users.findFirst({ where: eq(schema.users.id, sub.userId) });
  if (!["TRIALING", "ACTIVE", "PAST_DUE"].includes(sub.status) || sub.cancelAtPeriodEnd || !owner || owner.status === "DELETED") {
    // Money arrived on a mandate that should have stopped: record it and queue a refund for staff.
    const [p] = await db.insert(schema.payments).values({ userId: sub.userId, subscriptionId: sub.id, provider: sub.provider, purpose: "RENEWAL", status: "CAPTURED", amountMinor: ev.amountMinor, currency: ev.currency, planCode: sub.planCode, providerPaymentId: ev.providerPaymentId, method: ev.method, paidAt: now, invoiceNo: await nextInvoiceNo(now) }).returning();
    await db.insert(schema.refunds).values({ paymentId: p.id, amountMinor: ev.amountMinor, reason: "Automatic: charged after the plan was cancelled, expired or the account deleted", requestedById: "system" });
    if (sub.providerRef) await providerByName(sub.provider)?.cancelAtCycleEnd(sub.providerRef).catch(() => {});
    await audit(null, "billing.charge_after_stop", "subscription", sub.id, { amount: ev.amountMinor, status: sub.status });
    return "refund_requested";
  }
  const planCode = sub.pendingPlanCode ?? sub.planCode;
  let amount = sub.amountMinor;
  if (sub.pendingPlanCode && sub.priceId) {
    const newPrice = await pendingPrice(sub);
    if (newPrice) amount = newPrice.amountMinor;
  }
  if (ev.amountMinor !== amount && ev.amountMinor !== sub.amountMinor)
    await audit(null, "billing.renewal_amount_mismatch", "subscription", sub.id, { expected: amount, got: ev.amountMinor });
  const base = Math.max(sub.endsAt.getTime(), now.getTime());
  const endsAt = new Date(base + sub.periodDays * DAY);
  const invoiceNo = await nextInvoiceNo(now);
  await db.insert(schema.payments).values({
    userId: sub.userId, subscriptionId: sub.id, provider: sub.provider, purpose: "RENEWAL", status: "CAPTURED",
    amountMinor: ev.amountMinor, currency: ev.currency, planCode, providerPaymentId: ev.providerPaymentId, method: ev.method, paidAt: now, invoiceNo,
  });
  await db.update(schema.subscriptions).set({
    status: "ACTIVE", planCode, pendingPlanCode: null, amountMinor: amount, endsAt, nextChargeAt: endsAt, nextChargeMinor: amount, introEndsAt: null,
  }).where(eq(schema.subscriptions.id, sub.id));
  await syncUserPlan(sub.userId);
  await notify(sub.userId, "SUBSCRIPTION", "Payment received", `${formatMoney(ev.amountMinor, ev.currency)} for ${planName(planCode)}. Next payment on ${formatDate(endsAt)}. Invoice ${invoiceNo}.`, "/subscription");
  await audit(null, "billing.renewed", "subscription", sub.id, { amount: ev.amountMinor, invoiceNo });
  return "renewed";
}

async function pendingPrice(sub: typeof schema.subscriptions.$inferSelect) {
  const user = await db.query.users.findFirst({ where: eq(schema.users.id, sub.userId) });
  if (!user || !sub.pendingPlanCode) return null;
  const [buyer, prices, gc] = await Promise.all([loadBuyer(user), priceRows(), getConfig("billing.genderPricingCountries")]);
  return pickPrice(prices, sub.pendingPlanCode, buyer, gc, sub.periodDays);
}

// ---------------------------------------------------------------------------
// Managing a subscription
// ---------------------------------------------------------------------------

export async function liveSubscription(userId: string) {
  const subs = await db.select().from(schema.subscriptions)
    .where(and(eq(schema.subscriptions.userId, userId), inArray(schema.subscriptions.status, [...LIVE]), ne(schema.subscriptions.provider, "REWARD")))
    .orderBy(desc(schema.subscriptions.endsAt));
  return subs.find((s) => s.endsAt.getTime() > Date.now() || s.status === "PAST_DUE") ?? null;
}

export async function subscriptionSummary(userId: string) {
  const s = await liveSubscription(userId);
  const reward = await db.query.subscriptions.findFirst({ where: and(eq(schema.subscriptions.userId, userId), eq(schema.subscriptions.provider, "REWARD"), inArray(schema.subscriptions.status, ["ACTIVE", "CANCELLED"])), orderBy: desc(schema.subscriptions.endsAt) });
  const banked = await db.select({ days: schema.subscriptions.periodDays }).from(schema.subscriptions).where(and(eq(schema.subscriptions.userId, userId), eq(schema.subscriptions.status, "BANKED")));
  if (!s) {
    return reward && reward.endsAt.getTime() > Date.now()
      ? { status: "REWARD", planCode: reward.planCode, planName: planName(reward.planCode), endsAt: reward.endsAt, renews: false, bankedDays: banked.reduce((a, b) => a + b.days, 0) }
      : { status: "NONE", bankedDays: banked.reduce((a, b) => a + b.days, 0) };
  }
  return {
    id: s.id, status: s.status, kind: s.kind, provider: s.provider, planCode: s.planCode, planName: planName(s.planCode),
    endsAt: s.endsAt, renews: s.kind === "RECURRING" && !s.cancelAtPeriodEnd && s.status !== "CANCELLED",
    inIntro: s.status === "TRIALING", nextChargeAt: s.nextChargeAt, nextChargeMinor: s.nextChargeMinor, currency: s.currency,
    regularMinor: s.amountMinor, periodDays: s.periodDays, pendingPlanCode: s.pendingPlanCode, pendingPlanName: s.pendingPlanCode ? planName(s.pendingPlanCode) : null,
    bankedDays: banked.reduce((a, b) => a + b.days, 0),
  };
}

export async function cancelSubscription(user: User) {
  const s = await liveSubscription(user.id);
  if (!s || s.kind !== "RECURRING" || s.cancelAtPeriodEnd) throw new ApiError(404, "You don't have a plan that renews.", "none");
  if (isStore(s.provider)) throw new ApiError(409, `This plan is billed by ${STORE_LABEL[s.provider as StoreName]}. Turn off auto-renew in your phone's subscription settings.`, "store_managed");
  if (s.providerRef) await providerByName(s.provider)?.cancelAtCycleEnd(s.providerRef);
  await db.update(schema.subscriptions).set({ status: "CANCELLED", cancelAtPeriodEnd: true, nextChargeAt: null, nextChargeMinor: null }).where(eq(schema.subscriptions.id, s.id));
  await audit(user.id, "subscription.cancel", "subscription", s.id);
  await notify(user.id, "SUBSCRIPTION", "Auto-renew is off", `You won't be charged again. ${planName(s.planCode)} stays on until ${formatDate(s.endsAt)}.`, "/subscription");
  return { cancelled: true, accessUntil: s.endsAt };
}

export async function resumeSubscription(user: User) {
  const s = await liveSubscription(user.id);
  if (!s || s.kind !== "RECURRING" || !s.cancelAtPeriodEnd || s.endsAt.getTime() <= Date.now()) throw new ApiError(404, "There's nothing to resume.", "none");
  if (s.provider === "RAZORPAY") throw new ApiError(409, "Once cancelled with your bank, auto-pay can't be restarted. You can subscribe again when this period ends.", "cannot_resume");
  await db.update(schema.subscriptions).set({ status: s.introEndsAt ? "TRIALING" : "ACTIVE", cancelAtPeriodEnd: false, nextChargeAt: s.endsAt, nextChargeMinor: s.amountMinor }).where(eq(schema.subscriptions.id, s.id));
  await audit(user.id, "subscription.resume", "subscription", s.id);
  return subscriptionSummary(user.id);
}

export async function changePlan(user: User, planCode: string) {
  const s = await liveSubscription(user.id);
  if (!s || s.kind !== "RECURRING" || s.cancelAtPeriodEnd) throw new ApiError(404, "You need a plan that renews to change it.", "none");
  if (isStore(s.provider)) throw new ApiError(409, `This plan is billed by ${STORE_LABEL[s.provider as StoreName]}. Change it from the Premium screen in the app.`, "store_managed");
  if (planCode === s.planCode) {
    await db.update(schema.subscriptions).set({ pendingPlanCode: null }).where(eq(schema.subscriptions.id, s.id));
    return subscriptionSummary(user.id);
  }
  const [buyer, prices, gc] = await Promise.all([loadBuyer(user), priceRows(), getConfig("billing.genderPricingCountries")]);
  const price = pickPrice(prices, planCode, buyer, gc, s.periodDays); // keep the person's billing period
  if (!price) throw new ApiError(404, `That plan isn't available with your current billing period (every ${periodWord(s.periodDays)}).`, "not_found");
  if (s.providerRef && s.provider === "RAZORPAY") {
    if (!price.providerPlanId) throw new ApiError(409, "That plan can't be switched to yet. Please contact support.", "plan_not_synced");
    await razorpayProvider.changePlanAtCycleEnd(s.providerRef, price.providerPlanId);
  }
  await db.update(schema.subscriptions).set({ pendingPlanCode: planCode, nextChargeMinor: price.amountMinor }).where(eq(schema.subscriptions.id, s.id));
  await audit(user.id, "subscription.change_plan", "subscription", s.id, { to: planCode });
  return subscriptionSummary(user.id);
}

export async function paymentHistory(userId: string) {
  const rows = await db.select().from(schema.payments).where(and(eq(schema.payments.userId, userId), ne(schema.payments.status, "CREATED"))).orderBy(desc(schema.payments.createdAt)).limit(50);
  return rows.map((p) => ({
    id: p.id, status: p.status, purpose: p.purpose, planName: planName(p.planCode), amountMinor: p.amountMinor, currency: p.currency,
    discountMinor: p.discountMinor, couponCode: p.couponCode, method: p.method, failureReason: p.failureReason, refundedMinor: p.refundedMinor,
    invoiceNo: p.invoiceNo, createdAt: p.createdAt, paidAt: p.paidAt,
  }));
}

// ---------------------------------------------------------------------------
// Refunds (two-person rule)
// ---------------------------------------------------------------------------

export async function requestRefund(staff: User, input: { paymentId: string; amountMinor: number; reason: string; revokeAccess: boolean }) {
  const p = await db.query.payments.findFirst({ where: eq(schema.payments.id, input.paymentId) });
  if (!p || !["CAPTURED", "PARTIALLY_REFUNDED"].includes(p.status)) throw new ApiError(404, "Only completed payments can be refunded.", "not_refundable");
  const open = await db.query.refunds.findFirst({ where: and(eq(schema.refunds.paymentId, p.id), inArray(schema.refunds.status, ["REQUESTED", "APPROVED"])) });
  if (open) throw new ApiError(409, "There's already an open refund for this payment.", "refund_open");
  if (input.amountMinor <= 0 || input.amountMinor > p.amountMinor - p.refundedMinor) throw new ApiError(422, "Refund amount is more than what's left on this payment.", "amount");
  const [r] = await db.insert(schema.refunds).values({ paymentId: p.id, amountMinor: input.amountMinor, reason: input.reason, revokeAccess: input.revokeAccess, requestedById: staff.id }).returning();
  await audit(staff.id, "refund.request", "refund", r.id, { paymentId: p.id, amount: input.amountMinor, reason: input.reason });
  return r;
}

export async function decideRefund(staff: User, refundId: string, approve: boolean, note: string) {
  const r = await db.query.refunds.findFirst({ where: eq(schema.refunds.id, refundId) });
  if (!r || r.status !== "REQUESTED") throw new ApiError(404, "This refund isn't waiting for a decision.", "not_pending");
  if (r.requestedById === staff.id) throw new ApiError(403, "Someone else has to approve a refund you requested.", "four_eyes");
  const now = new Date();
  if (!approve) {
    await db.update(schema.refunds).set({ status: "REJECTED", decidedById: staff.id, decidedAt: now, decisionNote: note }).where(eq(schema.refunds.id, r.id));
    await audit(staff.id, "refund.reject", "refund", r.id, { note });
    return { status: "REJECTED" };
  }
  const p = (await db.query.payments.findFirst({ where: eq(schema.payments.id, r.paymentId) }))!;
  const provider = providerByName(p.provider);
  if (!provider || !p.providerPaymentId) throw new ApiError(409, "This payment can't be refunded automatically.", "manual_refund");
  // Claim first so two approvers clicking together can't both send money back.
  const claimed = await db.update(schema.refunds).set({ status: "APPROVED", decidedById: staff.id, decidedAt: now, decisionNote: note })
    .where(and(eq(schema.refunds.id, r.id), eq(schema.refunds.status, "REQUESTED"))).returning({ id: schema.refunds.id });
  if (!claimed.length) throw new ApiError(409, "Someone else has already decided this refund.", "already_decided");
  let res: { providerRefundId: string; status: "PROCESSED" | "PENDING" };
  try {
    res = await provider.refund(p.providerPaymentId, r.amountMinor, r.reason, r.id);
  } catch (e) {
    await db.update(schema.refunds).set({ status: "REQUESTED", decidedById: null, decidedAt: null, decisionNote: null }).where(eq(schema.refunds.id, r.id));
    throw new ApiError(502, "The payment gateway didn't accept the refund. Nothing was sent — try again shortly.", "gateway_error");
  }
  await db.update(schema.refunds).set({ providerRefundId: res.providerRefundId }).where(eq(schema.refunds.id, r.id));
  await audit(staff.id, "refund.approve", "refund", r.id, { providerRefundId: res.providerRefundId });
  if (res.status === "PROCESSED") await finishRefund(r.id);
  return { status: res.status === "PROCESSED" ? "PROCESSED" : "APPROVED" };
}

async function finishRefund(refundId: string) {
  const r = (await db.query.refunds.findFirst({ where: eq(schema.refunds.id, refundId) }))!;
  const p = (await db.query.payments.findFirst({ where: eq(schema.payments.id, r.paymentId) }))!;
  const refunded = p.refundedMinor + r.amountMinor;
  await db.update(schema.refunds).set({ status: "PROCESSED", processedAt: new Date() }).where(eq(schema.refunds.id, r.id));
  await db.update(schema.payments).set({ refundedMinor: refunded, status: refunded >= p.amountMinor ? "REFUNDED" : "PARTIALLY_REFUNDED" }).where(eq(schema.payments.id, p.id));
  if (r.revokeAccess && p.subscriptionId) {
    const sub = await db.query.subscriptions.findFirst({ where: eq(schema.subscriptions.id, p.subscriptionId) });
    if (sub?.providerRef && sub.kind === "RECURRING" && !sub.cancelAtPeriodEnd) await providerByName(sub.provider)?.cancelAtCycleEnd(sub.providerRef).catch(() => {});
    await db.update(schema.subscriptions).set({ status: "EXPIRED", endsAt: new Date(), cancelAtPeriodEnd: true, nextChargeAt: null }).where(eq(schema.subscriptions.id, p.subscriptionId));
    await syncUserPlan(p.userId);
  }
  await notify(p.userId, "SUBSCRIPTION", "Refund processed", `${formatMoney(r.amountMinor, p.currency)} is on its way back to your original payment method. Banks usually take 5–7 working days.`, "/subscription");
  await audit(null, "refund.processed", "refund", r.id, {});
}

// ---------------------------------------------------------------------------
// Rewards (referrals, verification) — free Premium days, never cash
// ---------------------------------------------------------------------------

export async function grantPremiumDays(userId: string, days: number, reason: string) {
  if (days <= 0) return null;
  const live = await liveSubscription(userId);
  // Someone already paying keeps the days "banked" and they start when their paid plan ends.
  if (live && live.kind === "RECURRING" && !live.cancelAtPeriodEnd) {
    await db.insert(schema.subscriptions).values({ userId, planCode: "PREMIUM", provider: "REWARD", status: "BANKED", kind: "PASS", periodDays: days, endsAt: new Date(), couponCode: reason.slice(0, 40) });
    await notify(userId, "SUBSCRIPTION", `${days} Premium days saved for you`, "They'll start automatically when your current plan ends.", "/subscription");
    return "banked";
  }
  const start = Math.max(Date.now(), live?.endsAt.getTime() ?? 0, (await currentRewardEnd(userId)) ?? 0);
  const endsAt = new Date(start + days * DAY);
  await db.insert(schema.subscriptions).values({ userId, planCode: "PREMIUM", provider: "REWARD", status: "ACTIVE", kind: "PASS", periodDays: days, cancelAtPeriodEnd: true, endsAt, couponCode: reason.slice(0, 40) });
  await syncUserPlan(userId);
  await notify(userId, "SUBSCRIPTION", `You earned ${days} Premium days 🎉`, `Enjoy Premium until ${formatDate(endsAt)}. No payment needed and nothing renews.`, "/subscription");
  return "granted";
}

// ---------------------------------------------------------------------------
// App Store / Google Play subscriptions (verified in ./payments/stores)
// ---------------------------------------------------------------------------

const STORE_LABEL: Record<StoreName, string> = { APPLE: "App Store", GOOGLE: "Google Play" };
export const STORE_PROVIDERS = ["APPLE", "GOOGLE"] as const;
const isStore = (provider: string) => (STORE_PROVIDERS as readonly string[]).includes(provider);

async function priceForProduct(store: StoreName, productId: string, country: string) {
  const col = store === "APPLE" ? schema.planPrices.appleProductId : schema.planPrices.googleProductId;
  const rows = await db.select({ p: schema.planPrices, code: schema.plans.code }).from(schema.planPrices)
    .innerJoin(schema.plans, eq(schema.plans.id, schema.planPrices.planId)).where(eq(col, productId));
  if (!rows.length) return null;
  const pick = rows.find((r) => r.p.country === country) ?? rows.find((r) => r.p.country === "*") ?? rows[0];
  return { ...pick.p, planCode: pick.code };
}

/**
 * Brings our records in line with what the store says about one subscription. Called when the phone sends
 * a fresh purchase (with the signed-in user) and when a store notification arrives (renewal, cancel, refund).
 * The store is the merchant for these sales: it charges the member, handles tax and issues the receipt,
 * so no invoice of ours is created.
 */
export async function applyStoreState(state: StoreState, opts: { userId?: string } = {}) {
  const label = STORE_LABEL[state.store];
  const existing = await db.query.subscriptions.findFirst({ where: and(eq(schema.subscriptions.provider, state.store), eq(schema.subscriptions.providerRef, state.ref)) });
  let userId = existing?.userId ?? null;
  if (opts.userId) {
    const other = (existing && existing.userId !== opts.userId) || (state.accountToken && state.accountToken !== accountTokenFor(state.store, opts.userId));
    if (other) throw new ApiError(409, `This ${label} subscription belongs to a different Twofold account. Sign in to that account, or contact support.`, "store_other_account");
    userId = opts.userId;
  }
  if (!userId && state.store === "APPLE" && state.accountToken) {
    userId = (await db.query.users.findFirst({ where: eq(schema.users.id, state.accountToken) }))?.id ?? null;
  }
  if (!userId) return { applied: false as const, reason: "unknown_account" };

  const profile = await db.query.profiles.findFirst({ where: eq(schema.profiles.userId, userId) });
  const price = await priceForProduct(state.store, state.productId, profile?.country ?? "IN");
  if (!price) throw new ApiError(422, "That product isn't one of our plans.", "store_unknown_product");
  const now = new Date();

  // Google upgrades and downgrades issue a new token; the subscription it replaces ends now.
  if (state.replacesRef)
    await db.update(schema.subscriptions).set({ status: "EXPIRED", endsAt: now, cancelAtPeriodEnd: true, nextChargeAt: null, nextChargeMinor: null })
      .where(and(eq(schema.subscriptions.provider, state.store), eq(schema.subscriptions.providerRef, state.replacesRef), ne(schema.subscriptions.status, "EXPIRED")));

  const live = state.status === "ACTIVE" || state.status === "GRACE";
  const status = state.status === "REVOKED" || state.status === "EXPIRED" ? "EXPIRED" : state.status === "PENDING" ? "PENDING"
    : state.status === "GRACE" ? "PAST_DUE" : state.autoRenew ? "ACTIVE" : "CANCELLED";
  const amountMinor = state.amountMinor ?? price.amountMinor;
  const currency = state.currency ?? price.currency;
  const renews = live && state.autoRenew;
  const values = {
    planCode: price.planCode, priceId: price.id, status, kind: "RECURRING", amountMinor, currency, periodDays: price.durationDays,
    endsAt: state.status === "REVOKED" ? now : state.expiresAt, cancelAtPeriodEnd: !renews,
    nextChargeAt: renews ? state.expiresAt : null, nextChargeMinor: renews ? amountMinor : null, pendingPlanCode: null, introEndsAt: null,
  };
  let subId: string;
  if (existing) {
    await db.update(schema.subscriptions).set(values).where(eq(schema.subscriptions.id, existing.id));
    subId = existing.id;
  } else {
    const [row] = await db.insert(schema.subscriptions).values({ ...values, userId, provider: state.store, providerRef: state.ref, termsAcceptedAt: now, startedAt: state.startsAt }).returning();
    subId = row.id;
  }

  // One payment row per store transaction (renewals each get their own id), so replays are harmless.
  let newPayment = false;
  if (state.transactionId) {
    const pid = `${state.store}:${state.transactionId}`;
    const seen = await db.query.payments.findFirst({ where: eq(schema.payments.providerPaymentId, pid) });
    if (!seen && live) {
      await db.insert(schema.payments).values({
        userId, subscriptionId: subId, provider: state.store, purpose: existing ? "RENEWAL" : "INITIAL", status: "CAPTURED", amountMinor, currency,
        planCode: price.planCode, providerPaymentId: pid, method: state.store === "APPLE" ? "app_store" : "google_play", paidAt: state.startsAt,
      }).onConflictDoNothing();
      newPayment = true;
    }
    if (seen && state.status === "REVOKED" && seen.status === "CAPTURED")
      await db.update(schema.payments).set({ status: "REFUNDED", refundedMinor: seen.amountMinor }).where(eq(schema.payments.id, seen.id));
  }

  await syncUserPlan(userId);
  if (!existing && live) await notify(userId, "SUBSCRIPTION", `${planName(price.planCode)} is on`, `Paid through ${label}. ${renews ? `Renews on ${formatDate(state.expiresAt)}` : `On until ${formatDate(state.expiresAt)}`}. Manage it in your ${label} subscriptions.`, "/subscription");
  else if (existing && newPayment) await notify(userId, "SUBSCRIPTION", "Payment received", `${label} renewed ${planName(price.planCode)}. Next renewal on ${formatDate(state.expiresAt)}.`, "/subscription");
  else if (state.status === "REVOKED" && existing?.status !== "EXPIRED") await notify(userId, "SUBSCRIPTION", `${planName(price.planCode)} has ended`, `${label} refunded or revoked this purchase, so Premium is off.`, "/subscription");
  await audit(opts.userId ?? null, "billing.store_sync", "subscription", subId, { store: state.store, product: state.productId, status: state.status, autoRenew: state.autoRenew, env: state.environment });
  return { applied: true as const, subscriptionId: subId, status };
}

/** For the app: which store product ids to offer, by plan and billing period. */
function storeIds(p: { appleProductId?: string | null; googleProductId?: string | null }) {
  return storeBillingEnabled() ? { apple: p.appleProductId ?? null, google: p.googleProductId ?? null } : null;
}

/**
 * Free Premium for women and everyone who isn't a man, in gender-pricing countries (India), given once
 * per account when sign-up is finished. No payment details and nothing renews. Length is set in
 * Admin → Settings (0 turns it off). One gift per device too, so new accounts on the same phone don't
 * each get one.
 */
const FOREVER = new Date("2099-12-31T00:00:00Z");
export const WOMEN_FREE_CODE = "WOMEN_FREE_FOREVER";
export const MEN_TRIAL_CODE = "MEN_TRIAL";

/**
 * Starting membership, given when sign-up is finished (and checked again on every visit, so existing
 * members move to new rules automatically). In gender-pricing countries:
 *  - women and everyone who isn't a man: every plan free for life (nothing to buy);
 *  - men: a free trial, once per account and phone. Nothing is charged when it ends — they choose a plan.
 */
export async function grantStartingMembership(userId: string) {
  const user = await db.query.users.findFirst({ where: eq(schema.users.id, userId) });
  if (!user || user.status !== "ACTIVE" || user.onboardingStep < 3) return null;
  const profile = await db.query.profiles.findFirst({ where: eq(schema.profiles.userId, userId) });
  if (!profile?.gender) return null;
  if (!(await getConfig("billing.genderPricingCountries")).includes(profile.country ?? "IN")) return null;
  const rewards = await db.select().from(schema.subscriptions).where(and(eq(schema.subscriptions.userId, userId), eq(schema.subscriptions.provider, "REWARD")));

  if (profile.gender !== "MAN") {
    if (!(await getConfig("rewards.womenFreeForever"))) return null;
    if (rewards.some((r) => r.couponCode === WOMEN_FREE_CODE && r.status === "ACTIVE")) return null;
    // Someone who changed their gender after sign-up gets free-forever once their selfie is verified
    // (so it can't be unlocked just by editing the profile).
    const changed = await db.query.riskSignals.findFirst({ where: and(eq(schema.riskSignals.userId, userId), eq(schema.riskSignals.kind, "GENDER_CHANGED")) });
    if (changed && user.selfieStatus !== "VERIFIED") return null;
    await db.insert(schema.subscriptions).values({ userId, planCode: "VIP", provider: "REWARD", status: "ACTIVE", kind: "PASS", periodDays: 36500, cancelAtPeriodEnd: true, endsAt: FOREVER, couponCode: WOMEN_FREE_CODE });
    await db.update(schema.users).set({ welcomeGiftAt: user.welcomeGiftAt ?? new Date() }).where(eq(schema.users.id, userId));
    await syncUserPlan(userId);
    await notify(userId, "SUBSCRIPTION", "Everything is free for you, forever 🎁", "Every feature is included at no cost — no payment details, no subscription, nothing to renew.", "/subscription");
    await audit(null, "billing.women_free_forever", "user", userId);
    return FOREVER;
  }

  // A man (also someone who changed their gender to man): lifetime access no longer applies.
  for (const r of rewards.filter((x) => x.couponCode === WOMEN_FREE_CODE && x.status === "ACTIVE"))
    await db.update(schema.subscriptions).set({ status: "EXPIRED", endsAt: new Date() }).where(eq(schema.subscriptions.id, r.id));
  if (rewards.some((r) => r.couponCode === WOMEN_FREE_CODE)) await syncUserPlan(userId);
  const days = await getConfig("rewards.menTrialDays");
  if (days <= 0 || user.welcomeGiftAt) return null;
  if (user.signupInstallId) {
    const twin = await db.query.users.findFirst({ where: and(eq(schema.users.signupInstallId, user.signupInstallId), ne(schema.users.id, userId), isNotNull(schema.users.welcomeGiftAt)) });
    if (twin) return null;
  }
  // Claim first so two requests can't both grant it.
  const claimed = await db.update(schema.users).set({ welcomeGiftAt: new Date() }).where(and(eq(schema.users.id, userId), isNull(schema.users.welcomeGiftAt))).returning({ id: schema.users.id });
  if (!claimed.length) return null;
  const endsAt = new Date(Date.now() + days * DAY);
  await db.insert(schema.subscriptions).values({ userId, planCode: "PREMIUM", provider: "REWARD", status: "ACTIVE", kind: "PASS", periodDays: days, cancelAtPeriodEnd: true, endsAt, couponCode: MEN_TRIAL_CODE });
  await syncUserPlan(userId);
  await notify(userId, "SUBSCRIPTION", `Your ${days}-day free trial has started`, `Your free trial ends on ${formatDate(endsAt)}. After that, membership is ₹100 a month — nothing is charged unless you choose a plan.`, "/subscription");
  await audit(null, "billing.men_trial", "user", userId, { days });
  return endsAt;
}
/** @deprecated kept for older callers */
export const grantWelcomeGift = grantStartingMembership;

/** "₹100/month" — this person's monthly membership price (Premium), or null if not sold to them. */
export async function membershipPrice(user: User) {
  const price = pickPrice(await priceRows(), "PREMIUM", await loadBuyer(user), await getConfig("billing.genderPricingCountries"), 30);
  return price ? `${formatMoney(price.amountMinor, price.currency)}/month` : null;
}

export type MembershipState = "FREE_FOREVER" | "FREE_TRIAL" | "ACTIVE" | "PAYMENT_PENDING" | "CANCELLED" | "EXPIRED" | "NONE";

/** What the profile shows: one of the membership states, with the dates that matter. */
export async function membershipStatus(userId: string) {
  const user = await db.query.users.findFirst({ where: eq(schema.users.id, userId) });
  const base = await membershipCore(userId);
  const price = user && base.state !== "FREE_FOREVER" ? await membershipPrice(user).catch(() => null) : null;
  return { ...base, price };
}

async function membershipCore(userId: string) {
  const subs = await db.select().from(schema.subscriptions).where(eq(schema.subscriptions.userId, userId)).orderBy(desc(schema.subscriptions.endsAt));
  const now = Date.now();
  const live = (x: typeof subs[number]) => x.endsAt.getTime() > now && ["ACTIVE", "TRIALING", "PAST_DUE", "CANCELLED"].includes(x.status);
  const forever = subs.find((x) => x.couponCode === WOMEN_FREE_CODE && live(x));
  if (forever) return { state: "FREE_FOREVER" as MembershipState, label: "Free forever", planCode: forever.planCode, endsAt: null, note: "Every feature is free for you, for life." };
  const paid = subs.find((x) => x.provider !== "REWARD" && live(x));
  const pending = subs.find((x) => x.provider !== "REWARD" && (x.status === "PENDING" || x.status === "PAST_DUE"));
  const trial = subs.find((x) => x.couponCode === MEN_TRIAL_CODE);
  if (paid?.status === "PAST_DUE" || (!paid && pending && pending.startedAt.getTime() > now - 2 * DAY))
    return { state: "PAYMENT_PENDING" as MembershipState, label: "Payment pending", planCode: (paid ?? pending)!.planCode, endsAt: (paid ?? pending)!.endsAt, note: "We're waiting for your payment to go through." };
  if (paid && (paid.cancelAtPeriodEnd || paid.status === "CANCELLED") && paid.kind === "RECURRING")
    return { state: "CANCELLED" as MembershipState, label: "Cancelled", planCode: paid.planCode, endsAt: paid.endsAt, note: `Your membership stays on until ${formatDate(paid.endsAt)} and won't renew.` };
  if (paid) return { state: "ACTIVE" as MembershipState, label: "Active", planCode: paid.planCode, endsAt: paid.endsAt, note: paid.kind === "RECURRING" ? `Renews on ${formatDate(paid.nextChargeAt ?? paid.endsAt)}.` : `Active until ${formatDate(paid.endsAt)}.` };
  if (trial && live(trial)) return { state: "FREE_TRIAL" as MembershipState, label: "Free trial", planCode: trial.planCode, endsAt: trial.endsAt, note: `Your ${trial.periodDays}-day free trial ends on ${formatDate(trial.endsAt)}.` };
  if (trial || subs.some((x) => x.provider !== "REWARD")) return { state: "EXPIRED" as MembershipState, label: "Expired", planCode: null, endsAt: null, note: "Choose a plan to get your membership features back." };
  return { state: "NONE" as MembershipState, label: "Free plan", planCode: null, endsAt: null, note: null };
}

async function currentRewardEnd(userId: string) {
  const r = await db.query.subscriptions.findFirst({ where: and(eq(schema.subscriptions.userId, userId), eq(schema.subscriptions.provider, "REWARD"), eq(schema.subscriptions.status, "ACTIVE")), orderBy: desc(schema.subscriptions.endsAt) });
  return r?.endsAt.getTime() ?? null;
}

// ---------------------------------------------------------------------------
// Scheduled jobs: reminders, test-mode renewals, expiry, banked rewards
// ---------------------------------------------------------------------------

export async function runBillingJobs(now = new Date()) {
  const out = { reminders: 0, mockRenewals: 0, expired: 0, bankedStarted: 0 };
  const reminderDays = await getConfig("billing.reminderDays");
  const graceDays = await getConfig("billing.graceDays");

  // 1) Renewal reminders (in addition to the bank's own pre-debit notice for UPI Autopay / e-mandates).
  const soon = new Date(now.getTime() + reminderDays * DAY);
  const due = await db.select().from(schema.subscriptions).where(and(inArray(schema.subscriptions.status, ["TRIALING", "ACTIVE"]), eq(schema.subscriptions.cancelAtPeriodEnd, false), isNotNull(schema.subscriptions.nextChargeAt), lte(schema.subscriptions.nextChargeAt, soon)));
  for (const s of due) {
    if (!s.nextChargeAt || s.nextChargeAt <= now || s.reminderSentFor?.getTime() === s.nextChargeAt.getTime()) continue;
    if (isStore(s.provider)) continue; // the App Store and Google Play send their own renewal notices
    await notify(s.userId, "SUBSCRIPTION", s.status === "TRIALING" ? "Your intro period ends soon" : "Upcoming payment",
      `${formatMoney(s.nextChargeMinor ?? s.amountMinor, s.currency)} for ${planName(s.pendingPlanCode ?? s.planCode)} on ${formatDate(s.nextChargeAt)}. Don't want it? Turn off auto-renew in My Subscription before then.`, "/subscription");
    await db.update(schema.subscriptions).set({ reminderSentFor: s.nextChargeAt }).where(eq(schema.subscriptions.id, s.id));
    out.reminders++;
  }

  // 1b) Free trial ending soon: a clear notice. Nothing is charged automatically.
  const trials = await db.select().from(schema.subscriptions).where(and(eq(schema.subscriptions.couponCode, MEN_TRIAL_CODE), eq(schema.subscriptions.status, "ACTIVE"), lte(schema.subscriptions.endsAt, soon)));
  for (const t of trials) {
    if (t.endsAt <= now || t.reminderSentFor) continue;
    await notify(t.userId, "SUBSCRIPTION", "Your free trial ends soon", `Your ${t.periodDays}-day free trial ends on ${formatDate(t.endsAt)}. Membership is ₹100 a month (or less on longer plans). Nothing is charged unless you choose a plan.`, "/premium");
    await db.update(schema.subscriptions).set({ reminderSentFor: t.endsAt }).where(eq(schema.subscriptions.id, t.id));
    out.reminders++;
  }

  // 2) Test-mode renewals. Real gateways renew on their own and tell us through webhooks.
  if (mockAllowed()) {
    const mockDue = await db.select().from(schema.subscriptions).where(and(eq(schema.subscriptions.provider, "MOCK"), inArray(schema.subscriptions.status, ["TRIALING", "ACTIVE"]), eq(schema.subscriptions.cancelAtPeriodEnd, false), lte(schema.subscriptions.nextChargeAt, now)));
    for (const s of mockDue) {
      const price = s.pendingPlanCode ? await pendingPrice(s) : null;
      await applyEvent({ t: "CAPTURED", providerPaymentId: `mock_pay_${s.id.slice(0, 8)}_${now.getTime()}`, amountMinor: price?.amountMinor ?? s.amountMinor, currency: s.currency, method: "upi", subRef: s.providerRef, internal: true });
      out.mockRenewals++;
    }
  }

  // 3) Expire what has run out (past-due gets the grace period).
  const live = await db.select().from(schema.subscriptions).where(inArray(schema.subscriptions.status, [...LIVE]));
  for (const s of live) {
    // Renewing plans (and past-due ones) get the grace period for the gateway's charge to arrive.
    const renewing = (["ACTIVE", "TRIALING", "PAST_DUE"].includes(s.status)) && !s.cancelAtPeriodEnd && s.kind === "RECURRING";
    const until = renewing ? s.endsAt.getTime() + graceDays * DAY : s.endsAt.getTime();
    if (until <= now.getTime()) {
      await db.update(schema.subscriptions).set({ status: "EXPIRED" }).where(eq(schema.subscriptions.id, s.id));
      await syncUserPlan(s.userId);
      out.expired++;
    }
  }

  // 4) Start banked reward days for anyone whose paid plan has ended.
  const banked = await db.select().from(schema.subscriptions).where(eq(schema.subscriptions.status, "BANKED"));
  for (const b of banked) {
    const live = await liveSubscription(b.userId);
    if (live && live.kind === "RECURRING" && !live.cancelAtPeriodEnd) continue;
    const start = Math.max(now.getTime(), live?.endsAt.getTime() ?? 0);
    await db.update(schema.subscriptions).set({ status: "ACTIVE", startedAt: new Date(start), endsAt: new Date(start + b.periodDays * DAY), cancelAtPeriodEnd: true }).where(eq(schema.subscriptions.id, b.id));
    await syncUserPlan(b.userId);
    out.bankedStarted++;
  }
  return out;
}
