import "server-only";
import { NextResponse } from "next/server";
import { headers } from "next/headers";
import { captureServerError, recordRequest, routeKey } from "./ops";
import { ZodError, type ZodType } from "zod";
import { currentUser } from "./auth";
import { can, type Permission } from "./rbac";
import type { User } from "@/db/schema";

import { ApiError } from "./http-error";
export { ApiError };

export const ok = <T>(data: T, status = 200) => NextResponse.json(data, { status });

/**
 * The header our host's proxy sets to the visitor's real address, and that visitors can't fake.
 * X-Forwarded-For can't be trusted on its own: on Render a visitor's own value is kept at the front.
 *  - TRUSTED_IP_HEADER, if set (e.g. "cf-connecting-ip" behind your own Cloudflare);
 *  - Railway: "x-real-ip" (its edge overwrites it on every request);
 *  - Render: "true-client-ip" (set by the Cloudflare edge in front of Render).
 * Anywhere else (local runs, tests) the first X-Forwarded-For entry is used, as before.
 */
export function trustedIpHeader(env: Record<string, string | undefined> = process.env): string | null {
  if (env.TRUSTED_IP_HEADER) return env.TRUSTED_IP_HEADER.trim().toLowerCase();
  if (env.RAILWAY_ENVIRONMENT_ID || env.RAILWAY_PROJECT_ID) return "x-real-ip";
  if (env.RENDER === "true") return "true-client-ip";
  return null;
}

/** The visitor's IP address, for rate limits, fraud checks and sign-in history. */
export function ipFrom(h: { get(name: string): string | null }, env: Record<string, string | undefined> = process.env): string {
  const clean = (v: string | null | undefined) => {
    const ip = (v ?? "").split(",")[0].trim().slice(0, 64);
    return /^[0-9a-fA-F:.]+$/.test(ip) ? ip : ""; // only IPv4/IPv6 characters, so nothing odd reaches logs
  };
  const trusted = trustedIpHeader(env);
  // If the trusted header is ever missing, use the LAST X-Forwarded-For entry: the one our host's proxy added.
  if (trusted) return clean(h.get(trusted)) || clean(h.get("x-forwarded-for")?.split(",").pop()) || "unknown";
  return clean(h.get("x-forwarded-for")) || clean(h.get("x-real-ip")) || "local";
}

export async function clientIp(): Promise<string> {
  return ipFrom(await headers());
}

export async function parseBody<T>(req: Request, schema: ZodType<T>): Promise<T> {
  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    throw new ApiError(400, "Request body must be valid JSON.", "bad_json");
  }
  return schema.parse(raw);
}

type Ctx<P> = { params: Promise<P> };

const ADVERTISER_PATHS = /^\/api\/(ads|auth|me|notifications|security|consents|legal)(\/|$)/;

/** Wraps a route handler with auth, optional permission check, and uniform error handling. */
export function route<P = Record<string, string>>(
  handler: (args: { req: Request; user: User; params: P }) => Promise<Response>,
  opts: { permission?: Permission; allowSuspended?: boolean; allowOnboarding?: boolean } = {},
) {
  return async (req: Request, ctx: Ctx<P>) => {
    const t0 = Date.now();
    let uid: string | null = null;
    let res: Response;
    try {
      const user = await currentUser();
      uid = user?.id ?? null;
      if (!user) throw new ApiError(401, "Please log in to continue.", "unauthenticated");
      if (user.status === "SUSPENDED" && !opts.allowSuspended)
        throw new ApiError(403, "Your account is suspended. Check your notifications for details.", "suspended");
      // Business (advertiser) logins only reach the advertiser pages and their own account — never member data.
      if (user.role === "ADVERTISER" && !ADVERTISER_PATHS.test(new URL(req.url).pathname))
        throw new ApiError(403, "This is a business account. It can only use the advertiser pages.", "advertiser_only");
      if (opts.permission && !can(user.role, opts.permission))
        throw new ApiError(403, "You don't have permission to do that.", "forbidden");
      if (opts.permission && user.role !== "USER") await (await import("./staff")).staffGate(user);
      res = await handler({ req, user, params: (await ctx?.params) as P });
    } catch (e) {
      res = errorResponse(e);
      if (res.status >= 500) await captureServerError(e, req, uid, Date.now() - t0);
    }
    observe(req, res, t0);
    return res;
  };
}

/** Per-route request count, errors and latency for the 24×7 monitor (no identities). */
function observe(req: Request, res: Response, t0: number) {
  try { recordRequest(`${req.method} ${routeKey(new URL(req.url).pathname)}`, res.status, Date.now() - t0); } catch { /* never affects the response */ }
}

/** Same as route() but without requiring a session (public endpoints). */
export function publicRoute<P = Record<string, string>>(handler: (args: { req: Request; params: P }) => Promise<Response>) {
  return async (req: Request, ctx: Ctx<P>) => {
    const t0 = Date.now();
    let res: Response;
    try {
      res = await handler({ req, params: (await ctx?.params) as P });
    } catch (e) {
      res = errorResponse(e);
      if (res.status >= 500) await captureServerError(e, req, null, Date.now() - t0);
    }
    observe(req, res, t0);
    return res;
  };
}

export function errorResponse(e: unknown) {
  if (e instanceof ApiError) return NextResponse.json({ error: e.message, code: e.code }, { status: e.status });
  if (e instanceof ZodError) {
    const first = e.issues[0];
    const field = first?.path.join(".");
    return NextResponse.json(
      { error: field ? `${field}: ${first.message}` : "Some fields are invalid.", code: "validation", issues: e.issues },
      { status: 422 },
    );
  }
  console.error("[api] unhandled error", e);
  return NextResponse.json({ error: "Something went wrong on our side. Try again in a moment.", code: "internal" }, { status: 500 });
}
