import "server-only";
import { and, asc, eq, gte, isNull, lt, notExists, sql } from "drizzle-orm";
import { db, schema } from "@/db";
import { audit } from "./audit";
import { notify } from "./notify";

/**
 * India's IT Rules r.3(1)(c), as amended in 2026, require platforms to remind members at least once every three
 * months of the rules, Privacy Policy and Terms, and of what happens if they break them. Members who signed up or
 * were last reminded more than 90 days ago get an in-app notice (which respects quiet hours). Each reminder is written to the hash-chained audit
 * log, which is also our record that it was sent. A few hundred per run, so a large member base is spread out.
 */
export const RULES_REMINDER_DAYS = 90;
export const RULES_REMINDER_TITLE = "A reminder of Twofold's rules";
export const RULES_REMINDER_BODY =
  "Please take a moment to look at our Community Guidelines, Terms and Privacy Policy. Be respectful, never share intimate images of anyone without their consent, don't pretend to be someone else, and don't ask for money. If someone breaks these rules or the law, we can remove what they posted and suspend or close their account, and they may also be responsible under the law (in India, for example, the IT Act and the Bharatiya Nyaya Sanhita). You can report anything that worries you from any profile or chat.";

export async function sendRulesReminders(now = new Date(), batch = 300) {
  const cutoff = new Date(now.getTime() - RULES_REMINDER_DAYS * 86_400_000);
  const due = await db.select({ id: schema.users.id }).from(schema.users)
    .where(and(
      eq(schema.users.role, "USER"), eq(schema.users.status, "ACTIVE"), isNull(schema.users.deactivatedAt), lt(schema.users.createdAt, cutoff),
      notExists(db.select({ x: sql`1` }).from(schema.auditLogs).where(and(
        eq(schema.auditLogs.entity, "user"), eq(schema.auditLogs.entityId, schema.users.id),
        eq(schema.auditLogs.action, "legal.rules_reminder"), gte(schema.auditLogs.createdAt, cutoff)))),
    ))
    .orderBy(asc(schema.users.createdAt)).limit(batch);
  for (const u of due) {
    await notify(u.id, "MODERATION", RULES_REMINDER_TITLE, RULES_REMINDER_BODY, "/legal/guidelines");
    await audit(null, "legal.rules_reminder", "user", u.id, { rule: "IT Rules r.3(1)(c)" });
  }
  return { sent: due.length };
}
