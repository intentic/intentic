import { usageTotals } from "./vendor-events.js";

const TOKENS = { inputTokens: 100, outputTokens: 20, cacheReadTokens: 5, cacheCreationTokens: 1 };

test("a turn that reported no usage has no usage frame, rather than one of zeros", () => {
    expect(usageTotals().frame()).toBeUndefined();
});

test("reports add up, and a cost appears only when the vendor priced a call", () => {
    const totals = usageTotals();
    totals.add(TOKENS);
    totals.add(TOKENS);
    const summed = { kind: "usage", inputTokens: 200, outputTokens: 40, cacheReadTokens: 10, cacheCreationTokens: 2 } as const;
    expect(totals.frame()).toEqual(summed);
    totals.add({ inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0, costUsd: 0.25 });
    expect(totals.frame()).toEqual({ ...summed, costUsd: 0.25 });
});

// OpenCode republishes a message's running totals as it streams: the last snapshot of each message is its whole spend.
test("a keyed report replaces that key's earlier snapshot instead of adding to it", () => {
    const totals = usageTotals();
    totals.add({ ...TOKENS, costUsd: 0.1 }, "message-1");
    totals.add({ ...TOKENS, inputTokens: 300, costUsd: 0.3 }, "message-1");
    totals.add({ ...TOKENS, costUsd: 0.1 }, "message-2");

    expect(totals.frame()).toEqual({ kind: "usage", inputTokens: 400, outputTokens: 40, cacheReadTokens: 10, cacheCreationTokens: 2, costUsd: 0.4 });
});
