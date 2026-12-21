/**
 * True when real-money Razorpay keys (rzp_live_…) are configured. Test payments are then always refused, even if
 * ENABLE_MOCK_PAYMENTS was left on by mistake, so nobody can get Premium or ad credit without paying.
 */
export function liveKeysPresent(env: Record<string, string | undefined> = process.env) {
  return (env.RAZORPAY_KEY_ID ?? "").startsWith("rzp_live_");
}
