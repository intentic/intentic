import type { ExtensionEntry } from "./useExtensionList";
import { extensionsOwed } from "./extensionsOwed";

// Only what the count reads; a real entry is much wider.
const entry = (state: Partial<ExtensionEntry["state"]> = {}, update?: { ref: string }): ExtensionEntry =>
    ({ state: { variant: `success`, badge: false, attention: false, ...state }, extension: { update } }) as unknown as ExtensionEntry;
const none = { entries: [], pending: [], invalid: [], unlisted: [] };

it(`owes nothing for a list that works`, () => {
    expect(extensionsOwed({ ...none, entries: [entry(), entry()] }).total).toBe(0);
});

it(`counts each thing once, and wears the worst of them`, () => {
    const update = { ref: `a`.repeat(40) };
    expect(extensionsOwed({ ...none, entries: [entry({}, update)] })).toMatchObject({ updates: 1, total: 1, tone: `info` });
    expect(extensionsOwed({ ...none, entries: [entry({}, update)], pending: [{}] })).toMatchObject({ approvals: 1, updates: 1, total: 2, tone: `warning` });
    const held = { ...entry(), extension: { dev: { held: `the checkout is gone` } } } as unknown as ExtensionEntry;
    expect(extensionsOwed({ ...none, entries: [held] })).toMatchObject({ broken: 1, tone: `warning` });
    // Broken with an update on offer is one thing to look at: its page says both.
    const failed = entry({ variant: `danger`, attention: true }, update);
    expect(extensionsOwed({ ...none, entries: [failed], unlisted: [{}] })).toMatchObject({ broken: 2, updates: 0, total: 2, tone: `danger` });
    expect(extensionsOwed({ ...none, invalid: [{}] })).toMatchObject({ broken: 1, tone: `danger` });
});
