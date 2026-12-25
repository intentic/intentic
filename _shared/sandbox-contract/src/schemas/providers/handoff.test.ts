import { freshPaysAt, type HandoffMode, handedOffLine, handedOffNotice, suggestHandoff } from "./handoff.js";

const THRESHOLDS = { carryUnder: 150_000, summaryOver: 700_000 };
const all = (): boolean => true;

describe("suggestHandoff", () => {
    it("carries a small session, trims the middle band, summarises a very large one", () => {
        expect(suggestHandoff(90_000, all, THRESHOLDS)).toBe("carry");
        expect(suggestHandoff(150_000, all, THRESHOLDS)).toBe("trim");
        expect(suggestHandoff(699_999, all, THRESHOLDS)).toBe("trim");
        expect(suggestHandoff(700_000, all, THRESHOLDS)).toBe("summary");
    });

    it("carries when nothing measured the session, since there is no size to save on", () => {
        expect(suggestHandoff(undefined, all, THRESHOLDS)).toBe("carry");
    });

    it("falls to the next way where the preferred one is not available", () => {
        const noTrim = (mode: HandoffMode): boolean => mode !== "trim";
        expect(suggestHandoff(400_000, noTrim, THRESHOLDS)).toBe("summary");
        const carryOnly = (mode: HandoffMode): boolean => mode === "carry";
        expect(suggestHandoff(900_000, carryOnly, THRESHOLDS)).toBe("carry");
        expect(suggestHandoff(900_000, () => false, THRESHOLDS)).toBeUndefined();
    });
});

describe("when a fresh session pays", () => {
    it("is at once past 150k tokens, only once the cache is gone past 100k, and not under that", () => {
        expect([99_999, 100_000, 149_999, 150_000, 480_000].map(freshPaysAt)).toEqual([undefined, "cold", "cold", "now", "now"]);
    });
});

test("a failed summary carries its reason into both the notice and readable line", () => {
    const event = { mode: "summary", fellBack: true, reason: "Every summary model is out of allowance" } as const;
    expect(handedOffNotice(event)).toEqual({ code: "handedOff", params: event });
    expect(handedOffLine(event)).toBe("Couldn't write a summary; started fresh from recent messages. Reason: Every summary model is out of allowance");
});
