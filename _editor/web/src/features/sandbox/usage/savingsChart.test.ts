import type { InputSavings } from "@intentic/sandbox-contract/schemas/settings";
import { compositionOf } from "./savingsChart";

// Composition segments must sum exactly to the raw output; everything else on the card is read against that
// identity.

const report = (overrides: Partial<InputSavings> = {}): InputSavings => ({
    commands: 10,
    rawTokens: 10_000,
    // 10_000 raw - 7_900 removed + 100 footer added back: the identity the daemon's aggregation guarantees.
    emittedTokens: 2200,
    savedPct: 78,
    perCleaner: [
        { id: `cap`, commands: 8, savedTokens: 5000 },
        { id: `pnpm`, commands: 4, savedTokens: 2000 },
        { id: `ansi`, commands: 10, savedTokens: 900 },
        { id: `footer`, commands: 8, savedTokens: -100 },
    ],
    holdout: { cleaned: 9, heldOut: 1 },
    gaps: [],
    ...overrides,
});

describe(`compositionOf`, () => {
    it(`decomposes the raw total exactly, ending with what reached the assistant`, () => {
        const { segments, rawTokens } = compositionOf(report());
        expect(segments.reduce((sum, segment) => sum + segment.tokens, 0)).toBe(rawTokens);
        expect(segments.at(-1)?.key).toBe(`reached`);
        // 2100 = raw minus everything removed, i.e. emitted minus the footer added back.
        expect(segments.at(-1)?.tokens).toBe(2100);
    });
});
