import { PRIVACY_LEAK_CONTEXT_REACH } from "@intentic/sandbox-contract/schemas/privacy-leaks";
import { leakContext } from "./leakSelection";

// The stretch of a message sent with a reported leak: around the value the selection named, never the whole reply.

it(`cuts around the occurrence the selection named, well under what the route takes`, () => {
    const filler = `x`.repeat(50_000);
    const context = leakContext(`Kowalski ${filler} Kowalski tail`, `Kowalski`, 50_010)!;
    expect([context.startsWith(`Kowalski`), context.endsWith(`Kowalski tail`)]).toEqual([false, true]);
    expect(context.length).toBeGreaterThan(PRIVACY_LEAK_CONTEXT_REACH);
    expect(context.length).toBeLessThan(20_000);
});

it(`falls back to the first occurrence where the drawn offset holds none, and is nothing for a value not in the message`, () => {
    const text = `Nr paszportu: ZS1234567`;
    expect(leakContext(text, `ZS1234567`, 3)).toBe(text);
    expect(leakContext(text, `Kowalski`, 0)).toBeUndefined();
});
