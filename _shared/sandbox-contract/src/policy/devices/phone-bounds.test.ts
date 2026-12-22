import { PhoneRuleSchema, type PhoneRule } from "../../schemas/phone-rules.js";
import { appsMatch, minutesGiven, tightensRules, withinBounds } from "./phone-bounds.js";

const limit = (over: Partial<Extract<PhoneRule, { kind: "limit" }>> = {}): PhoneRule =>
    PhoneRuleSchema.parse({ kind: "limit", id: "video", apps: { only: ["a", "b"] }, minutes: 60, ...over });

test("lowering minutes, adding a rule and naming the same apps in another order all tighten", () => {
    expect(tightensRules([limit()], [limit({ minutes: 30 })])).toBe(true);
    expect(tightensRules([limit()], [limit(), PhoneRuleSchema.parse({ kind: "block", id: "new", apps: { only: ["c"] } })])).toBe(true);
    expect(tightensRules([limit()], [limit({ apps: { only: ["b", "a"] } })])).toBe(true);
});

test("more minutes, a dropped rule, a weaker act, fewer apps, fewer days or switching it off all loosen", () => {
    expect(tightensRules([limit()], [limit({ minutes: 61 })])).toBe(false);
    expect(tightensRules([limit()], [])).toBe(false);
    expect(tightensRules([limit()], [limit({ act: "remind" })])).toBe(false);
    expect(tightensRules([limit()], [limit({ apps: { only: ["a"] } })])).toBe(false);
    expect(tightensRules([limit()], [limit({ days: [1, 2] })])).toBe(false);
    expect(tightensRules([limit()], [limit({ enabled: false })])).toBe(false);
});

test("a changed kind under the same id is never read as tightening", () => {
    expect(tightensRules([limit()], [PhoneRuleSchema.parse({ kind: "streak", id: "video", apps: { only: ["a", "b"] }, minutes: 1 })])).toBe(false);
});

test("a rule about everything but some apps matches the rest", () => {
    expect(appsMatch({ except: ["a"] }, "b")).toBe(true);
    expect(appsMatch({ except: ["a"] }, "a")).toBe(false);
    expect(appsMatch({ only: ["a"] }, "b")).toBe(false);
});

test("only what an agent gave since the day began counts against its bound", () => {
    const day = 1_000_000;
    const given = [
        { id: "1", rule: "video", from: day - 1, until: day + 600_000, by: "agent" as const },
        { id: "2", rule: "video", from: day + 1, until: day + 600_001, by: "agent" as const },
        { id: "3", rule: "video", from: day + 1, until: day + 3_600_001, by: "manager" as const },
    ];
    expect(minutesGiven(given, day)).toBe(10);
    expect(withinBounds({ minutesPerDay: 30, tighten: false }, 10, 20)).toBe(true);
    expect(withinBounds({ minutesPerDay: 30, tighten: false }, 10, 21)).toBe(false);
    expect(withinBounds({ minutesPerDay: 0, tighten: false }, 0, 1)).toBe(false);
});
