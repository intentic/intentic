import { stubGlobal, unstubAllGlobals } from "@intentic/testing/bun";
import { sandboxFollowUpPrompt } from "@intentic/sandbox-contract/events/arrivals/sandbox-words";
import type { ChatMessage } from "./transcript";
import { KEPT_CONVERSATIONS, readTranscript, saveTranscript, settledMirror } from "./transcriptCache";

// Pins what the mirror keeps while a run is still going: none of that run's rows, from this window or from what the
// mirror already held, so a reopen never paints a moment of a live run as now.

const SETTLED: readonly ChatMessage[] = [
    { id: 1, role: `user`, text: `map the routes`, run: `r1`, at: 0, rowId: `a` },
    { id: 2, role: `assistant`, text: `mapped`, run: `r1`, at: 1, rowId: `b` },
];
const LIVE: readonly ChatMessage[] = [
    { id: 3, role: `user`, text: `start the demo`, run: `r2`, rowId: `c` },
    {
        id: 4,
        role: `assistant`,
        text: ``,
        run: `r2`,
        rowId: `d`,
        tools: [{ id: `t1`, name: `Bash`, category: `execute`, status: `in_progress`, target: `preview demo`, startedAt: 1 }],
    },
];

const texts = (messages: readonly ChatMessage[]): string[] => messages.map((message) => message.text);

describe(`settledMirror`, () => {
    it(`leaves the open run's rows out of what this window writes`, () => {
        expect(texts(settledMirror([...SETTLED, ...LIVE], undefined, true, `r2`))).toEqual([`map the routes`, `mapped`]);
    });

    it(`takes the open run's rows out of a longer mirror an unconfirmed write may not shrink`, () => {
        const held = [...SETTLED, { id: 9, role: `assistant` as const, text: `older note`, run: `r0` }, ...LIVE];
        expect(texts(settledMirror(SETTLED, held, false, `r2`))).toEqual([`map the routes`, `mapped`, `older note`]);
    });

    it(`writes this window's rows when they hold more than the mirror does`, () => {
        expect(texts(settledMirror([...SETTLED, ...LIVE], [...LIVE], false, `r2`))).toEqual([`map the routes`, `mapped`]);
    });

    it(`is empty when the open run is all there is, as a subagent's only turn is`, () => {
        expect(settledMirror(LIVE, LIVE, false, `r2`)).toEqual([]);
    });
});

// The store as the mirror uses it: entries by key, and the one index over when each was written. Every request answers a
// microtask later, as a database's does.
const fakeDatabase = () => {
    const entries = new Map<string, { readonly at: number }>();
    const answer = <T>(result: T) => {
        const request: { result: T; onsuccess?: () => void; addEventListener: () => void } = { result, addEventListener: () => undefined };
        queueMicrotask(() => request.onsuccess?.());
        return request;
    };
    const store = {
        get: (key: string) => answer(entries.get(key)),
        put: (entry: { at: number }, key: string) => answer(void entries.set(key, entry)),
        delete: (key: string) => answer(void entries.delete(key)),
        count: () => answer(entries.size),
        index: () => ({ getAllKeys: (_: undefined, most: number) => answer([...entries].toSorted(([, a], [, b]) => a.at - b.at).slice(0, most).map(([key]) => key)) }),
    };
    return { entries, open: () => answer({ transaction: () => ({ objectStore: () => store }) }) };
};

describe(`the mirror's size`, () => {
    afterEach(() => {
        unstubAllGlobals();
        jest.useRealTimers();
    });

    it(`stops at the conversations written last, letting go of the one written longest ago`, async () => {
        const { entries, open } = fakeDatabase();
        stubGlobal(`indexedDB`, { open });
        jest.useFakeTimers();
        for (let at = 0; at < KEPT_CONVERSATIONS; at += 1) {
            jest.setSystemTime(at + 1);
            await saveTranscript(`box/${at}`, SETTLED, true);
        }
        // The first one is read on, so it is no longer the oldest.
        jest.setSystemTime(KEPT_CONVERSATIONS + 1);
        await saveTranscript(`box/0`, SETTLED, true);
        jest.setSystemTime(KEPT_CONVERSATIONS + 2);
        await saveTranscript(`box/new`, SETTLED, true);

        expect(entries.size).toBe(KEPT_CONVERSATIONS);
        expect(entries.has(`box/1`)).toBe(false);
        expect(texts((await readTranscript(`box/0`)) ?? [])).toEqual(texts(SETTLED));
        expect(await readTranscript(`box/1`)).toBeUndefined();
    });

    // A build from before 2026-12-22 mirrored a contact's words as the owner's, and the daemon's next read adds only
    // what came after them.
    it(`reads another sandbox's words off an older mirror as that sandbox's, in their place`, async () => {
        const { open } = fakeDatabase();
        stubGlobal(`indexedDB`, { open });
        const text = sandboxFollowUpPrompt({ label: `lab`, address: `lab.example.com` }, `Now the tests.`);
        await saveTranscript(`box/lab`, [...SETTLED, { id: 5, role: `user`, text, at: 2, rowId: `e` }], true);

        const read = (await readTranscript(`box/lab`)) ?? [];
        expect(read[2]).toMatchObject({ id: 5, at: 2, rowId: `e`, role: `notice`, agentWords: { title: `lab`, sandbox: { sent: `followUp` } } });
        expect(read.slice(0, 2)).toEqual([...SETTLED]);
    });
});
