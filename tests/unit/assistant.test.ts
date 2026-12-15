import { describe, expect, it } from "vitest";
import { profileTips, respectfulRules, QUICK, TASKS } from "../../src/lib/assistant";

const me = (over = {}) => ({ firstName: "Tara", interests: ["trekking"], city: "Pune", prompts: [], bio: "", profession: null, education: null, photos: 1, languages: 0, completeness: 40, verified: false, ...over });

describe("Cupid, the dating assistant (rules)", () => {
  it("offers every quick action from the brief", () => {
    expect(QUICK.map((q) => q.task)).toEqual(["opener", "reply", "profile", "first_date", "topics", "date_ideas", "respectful"]);
    for (const q of QUICK) expect(TASKS).toContain(q.task);
  });

  it("gives concrete profile tips for what's missing", () => {
    const tips = profileTips(me()).join(" ");
    expect(tips).toMatch(/Add 2 more photos/);
    expect(tips).toMatch(/Verify with a quick selfie/);
    expect(tips).toMatch(/bio/);
    expect(tips).toMatch(/Answer 3 more prompts/);
    expect(tips).toMatch(/at least 5 interests/);
  });

  it("praises a complete profile", () => {
    const tips = profileTips(me({ photos: 5, verified: true, bio: "x".repeat(80), prompts: [{ q: "a", a: "b" }, { q: "c", a: "d" }, { q: "e", a: "f" }], interests: ["a", "b", "c", "d", "e"], profession: "Designer", languages: 2 }));
    expect(tips).toEqual(["Your profile is in great shape. Refresh a prompt now and then so it feels current."]);
  });

  it("softens shouting and pushy wording", () => {
    const r = respectfulRules("WHY DIDN'T YOU REPLY?!!!");
    expect(r.ideas[0].text).toBe("I was wondering if you'd reply?!"); // no capitals, no blame, one punctuation mark
    const p = respectfulRules("You must call me tonight");
    expect(p.ideas.some((i) => /would you like to call me tonight/.test(i.text))).toBe(true);
  });

  it("steers people away from sharing contact details early, and from hurtful messages", () => {
    expect(respectfulRules("Call me on 98765 43210").reply).toMatch(/keep contact details/);
    expect(respectfulRules("You are an idiot").reply).toMatch(/hurtful/);
  });
});
