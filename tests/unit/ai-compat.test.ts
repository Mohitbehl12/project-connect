import { describe, expect, it } from "vitest";
import {
  audienceAllows, band, declineText, isSensitiveQuestion, levelOf, pronounsFor, rulesAnswer, rulesReport, scrub, SUGGESTED_QUESTIONS, withPronouns, type Ctx,
} from "../../src/lib/aiCompat";

const bar = (key: string, label: string, value: number) => ({ key, label, value, level: levelOf(value) });
function ctx(over: Partial<Ctx> = {}): Ctx {
  return {
    score: 78,
    bars: [bar("goals", "Relationship goals", 90), bar("interests", "Interests", 60), bar("personality", "Personality", 75), bar("communication", "Communication", 40), bar("lifestyle", "Lifestyle & location", 70)],
    reasons: ["You both want something long-term"],
    aligned: ["You're both planners"],
    sharedInterests: ["Trekking", "Films"],
    sharedLangs: ["Hindi"],
    sameLife: ["Doesn't smoke"],
    diffLife: [{ key: "drinking", you: "Doesn't drink", them: "Drinks socially" }],
    sameIntent: true,
    p: pronounsFor("MAN"),
    viewer: { firstName: "Tara", intent: "A long-term relationship", interests: ["Trekking"], lifestyle: [], bio: "", prompts: [] },
    subject: { firstName: "Kabir", age: 30, intent: "A long-term relationship", bio: "", profession: null, education: null, interests: ["Trekking"], lifestyle: [], languages: [], prompts: [] },
    ...over,
  } as Ctx;
}

describe("AI compatibility report", () => {
  it("bands the score as in the spec", () => {
    expect(band(95).label).toBe("Excellent potential match");
    expect(band(80).label).toBe("Strong compatibility");
    expect(band(65).label).toBe("Moderate compatibility");
    expect(band(45).label).toBe("Some differences to explore");
    expect(band(20).label).toBe("Significant compatibility gaps");
  });

  it("colours each area green, yellow or red", () => {
    expect(levelOf(85)).toBe("good");
    expect(levelOf(55)).toBe("discuss");
    expect(levelOf(30)).toBe("different");
  });

  it("is offered to women viewing men only, unless set to everyone", () => {
    expect(audienceAllows("WOMEN_VIEWING_MEN", "WOMAN", "MAN")).toBe(true);
    expect(audienceAllows("WOMEN_VIEWING_MEN", "MAN", "WOMAN")).toBe(false);
    expect(audienceAllows("WOMEN_VIEWING_MEN", "WOMAN", "WOMAN")).toBe(false);
    expect(audienceAllows("WOMEN_VIEWING_MEN", "NONBINARY", "MAN")).toBe(false);
    expect(audienceAllows("EVERYONE", "MAN", "NONBINARY")).toBe(true);
  });

  it("adapts the preset questions to the other person's pronouns", () => {
    expect(withPronouns(SUGGESTED_QUESTIONS[0].text, pronounsFor("WOMAN"))).toBe("Is she suitable for a serious relationship?");
    expect(withPronouns(SUGGESTED_QUESTIONS[4].text, pronounsFor("MAN"))).toBe("What questions should I ask him before meeting?");
  });

  it("drops AI lines that touch religion, caste, race or claim to detect lies", () => {
    expect(scrub(["You both love trekking", "Your castes differ", "He may be a liar", "Different religions could matter", "You both eat Jain food"]))
      .toEqual(["You both love trekking", "You both eat Jain food"]);
    expect(isSensitiveQuestion("Is he from the same caste?")).toBe(true);
    expect(isSensitiveQuestion("Is he cheating on me?")).toBe(true);
    expect(isSensitiveQuestion("Do we have similar life goals?")).toBe(false);
    expect(declineText(pronounsFor("MAN"))).toMatch(/can't help with that/);
  });

  it("writes every section from the profiles without an AI service", () => {
    const r = rulesReport(ctx());
    expect(r.band).toBe("Strong compatibility");
    expect(r.why).toContain("You both want something long-term");
    expect(r.common.join(" ")).toMatch(/trekking and films/);
    expect(r.clarify.some((c) => /drinks socially/.test(c.text))).toBe(true);
    expect(r.clarify.some((c) => c.level === "different" && /communicate/.test(c.text))).toBe(true); // communication 40% → red
    expect(r.communication).toMatch(/quite differently/);
    expect(r.questions.length).toBeGreaterThanOrEqual(3);
    expect(r.questions).toContain("How do you feel about drinking — yours and a partner's?");
    expect(r.recommendation).toMatch(/him/);
    expect(JSON.stringify(r)).not.toMatch(/caste|religio|race\b/i);
  });

  it("flags different relationship goals", () => {
    const r = rulesReport(ctx({ sameIntent: false, subject: { ...ctx().subject, intent: "Something casual" }, bars: [bar("goals", "Relationship goals", 30), ...ctx().bars.slice(1)] }));
    expect(r.clarify[0]).toBeDefined();
    expect(r.clarify.find((c) => /something casual/.test(c.text))?.level).toBe("different");
    expect(r.longTerm).toMatch(/different things/);
    expect(r.recommendation).toMatch(/different things/); // never "promising" when goals clash
  });

  it("answers the suggested questions without an AI service", () => {
    const c = ctx(), r = rulesReport(c);
    for (const q of SUGGESTED_QUESTIONS) expect(rulesAnswer(c, r, q.key).length).toBeGreaterThan(20);
    expect(rulesAnswer(c, r, "before_meeting")).toMatch(/public place/);
    expect(rulesAnswer(c, r, "longterm")).toMatch(/not a prediction/);
  });
});
