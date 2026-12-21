import { describe, expect, it } from "vitest";
import { ipFrom, trustedIpHeader } from "../../src/lib/http";
import { liveKeysPresent } from "../../src/lib/payments/live";
import { INTERIM_TAKEDOWN, REPORT_PRIORITY, REPORT_REVIEW_HOURS } from "../../src/lib/constants";
import { COMPLIANCE_DEFAULTS } from "../../src/lib/compliance";
import { RULES_REMINDER_BODY, RULES_REMINDER_DAYS } from "../../src/lib/rulesReminder";

const h = (o: Record<string, string>) => ({ get: (k: string) => o[k.toLowerCase()] ?? null });

describe("Visitor IP can't be faked to dodge rate limits", () => {
  const forged = { "x-forwarded-for": "1.2.3.4, 203.0.113.9", "x-real-ip": "203.0.113.9", "true-client-ip": "198.51.100.7" };
  it("on Railway, uses X-Real-IP (overwritten by Railway's edge), not the visitor's own X-Forwarded-For", () => {
    expect(trustedIpHeader({ RAILWAY_ENVIRONMENT_ID: "x" })).toBe("x-real-ip");
    expect(ipFrom(h(forged), { RAILWAY_ENVIRONMENT_ID: "x" })).toBe("203.0.113.9");
  });
  it("on Render, uses Cloudflare's True-Client-IP", () => {
    expect(ipFrom(h(forged), { RENDER: "true" })).toBe("198.51.100.7");
  });
  it("an explicit TRUSTED_IP_HEADER wins (e.g. behind your own Cloudflare)", () => {
    expect(ipFrom(h({ ...forged, "cf-connecting-ip": "192.0.2.44" }), { TRUSTED_IP_HEADER: "CF-Connecting-IP", RENDER: "true" })).toBe("192.0.2.44");
  });
  it("if the trusted header is missing, takes the entry our host's proxy added (the last), never the first", () => {
    expect(ipFrom(h({ "x-forwarded-for": "1.2.3.4, 203.0.113.9" }), { RENDER: "true" })).toBe("203.0.113.9");
  });
  it("ignores values that aren't IP addresses, so nothing odd reaches the logs", () => {
    expect(ipFrom(h({ "x-real-ip": "<script>alert(1)</script>" }), { RAILWAY_PROJECT_ID: "p" })).toBe("unknown");
    expect(ipFrom(h({ "x-real-ip": "2001:db8::1" }), { RAILWAY_PROJECT_ID: "p" })).toBe("2001:db8::1");
  });
  it("keeps the old behaviour for local runs and tests", () => {
    expect(ipFrom(h({ "x-forwarded-for": "10.0.0.7" }), {})).toBe("10.0.0.7");
    expect(ipFrom(h({}), {})).toBe("local");
  });
});

describe("Test payments never run next to real payment keys", () => {
  it("detects live Razorpay keys", () => {
    expect(liveKeysPresent({ RAZORPAY_KEY_ID: "rzp_live_abc" })).toBe(true);
    expect(liveKeysPresent({ RAZORPAY_KEY_ID: "rzp_test_abc" })).toBe(false);
    expect(liveKeysPresent({})).toBe(false);
  });
});

describe("India's IT Rules as amended in 2026", () => {
  it("uses the new complaint deadlines for India", () => {
    expect(COMPLIANCE_DEFAULTS.IN).toMatchObject({ grievanceReplyDays: 7, urgentTakedownHours: 2, contentComplaintHours: 36 });
  });
  it("treats intimate images and impersonation as critical, with an immediate interim takedown", () => {
    expect(REPORT_PRIORITY.IMAGE_ABUSE).toBe("CRITICAL");
    expect(REPORT_PRIORITY.IMPERSONATION).toBe("CRITICAL");
    expect(REPORT_REVIEW_HOURS.CRITICAL).toBeLessThanOrEqual(2);
    expect(REPORT_REVIEW_HOURS.HIGH).toBeLessThanOrEqual(36);
    expect([...INTERIM_TAKEDOWN].sort()).toEqual(["IMAGE_ABUSE", "IMPERSONATION"]);
  });
  it("reminds members of the rules every 3 months and says what happens if they're broken", () => {
    expect(RULES_REMINDER_DAYS).toBeLessThanOrEqual(90);
    expect(RULES_REMINDER_BODY).toMatch(/Community Guidelines, Terms and Privacy Policy/);
    expect(RULES_REMINDER_BODY).toMatch(/remove what they posted and suspend or close their account/);
    expect(RULES_REMINDER_BODY).toMatch(/responsible under the law/);
  });
});
