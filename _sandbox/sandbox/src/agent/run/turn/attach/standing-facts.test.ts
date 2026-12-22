import type { TurnFact } from "@intentic/sandbox-contract/events/agent-events";
import { StandingFacts } from "./standing-facts.js";

// What a late window is handed of a run's facts: each subject's standing, in the order last said, and never the history
// that led to it.

const standing = (said: readonly TurnFact[]) => {
    const facts = new StandingFacts();
    said.forEach((fact, at) => facts.add({ kind: `fact`, seq: at + 1, fact }));
    return facts.replay().map((entry) => (entry.kind === `fact` ? { seq: entry.seq, ...entry.fact } : entry));
};

const written = (at: number, text: string, more: Partial<Extract<TurnFact, { kind: `file_draft` }>> = {}): TurnFact => ({
    kind: `file_draft`,
    callId: `w-1`,
    path: `docs/a.md`,
    op: `write`,
    at,
    text,
    ...more,
});

describe(`a turn's facts as they stand`, () => {
    it(`keeps the newest reading of each subject, where it was last said`, () => {
        expect(
            standing([
                { kind: `context_usage`, tokens: 1, contextWindow: 10 },
                { kind: `agent_status`, key: `build`, text: `1/9` },
                { kind: `agent_status`, key: `tests`, text: `running` },
                { kind: `allowance_usage`, account: `one`, groups: [] },
                { kind: `allowance_usage`, account: `two`, groups: [] },
                { kind: `context_usage`, tokens: 2, contextWindow: 10 },
                { kind: `agent_status`, key: `build`, text: null },
                { kind: `allowance_usage`, account: `one`, groups: [] },
            ]),
        ).toEqual([
            { seq: 3, kind: `agent_status`, key: `tests`, text: `running` },
            { seq: 5, kind: `allowance_usage`, account: `two`, groups: [] },
            { seq: 6, kind: `context_usage`, tokens: 2, contextWindow: 10 },
            // Cleared, and said so: a window that still shows the line from before it lost the run takes it down.
            { seq: 7, kind: `agent_status`, key: `build`, text: null },
            { seq: 8, kind: `allowance_usage`, account: `one`, groups: [] },
        ]);
    });

    it(`keeps every fact whose meaning hangs on the ones around it`, () => {
        const said: TurnFact[] = [
            { kind: `session`, sessionId: `s-1` },
            { kind: `terminal`, session: `agent-a` },
            { kind: `session`, sessionId: `s-2` },
            { kind: `mode`, mode: `plan` },
            { kind: `error`, message: `one` },
            { kind: `error`, message: `two` },
        ];
        expect(standing(said).map(({ seq: _seq, ...fact }) => fact)).toEqual(said);
    });

    it(`draws a file being written as one stretch, and drops its text once it is over`, () => {
        const stretches = [
            written(0, `# Hea`, { op: `edit`, old: `before` }),
            written(5, `ding`, { op: `edit`, replaceAll: true }),
            // Rewritten from inside, then a stretch past the end, which a window would not draw either.
            written(2, `Title`, { op: `edit` }),
            written(40, `lost`, { op: `edit`, truncated: true }),
        ];
        expect(standing(stretches)).toEqual([
            { seq: 4, kind: `file_draft`, callId: `w-1`, path: `docs/a.md`, op: `edit`, at: 0, text: `# Title`, old: `before`, replaceAll: true, truncated: true },
        ]);
        const over = written(0, ``, { done: true });
        expect(standing([...stretches, over])).toEqual([{ seq: 5, ...over }]);
    });

    it(`keeps two drafts apart, a page's title with its markup`, () => {
        expect(
            standing([
                { kind: `page_draft`, callId: `p-1`, at: 0, text: `<h1>`, title: `Report` },
                { kind: `page_draft`, callId: `p-2`, at: 0, text: `<p>` },
                { kind: `page_draft`, callId: `p-1`, at: 4, text: `Hi` },
            ]),
        ).toEqual([
            { seq: 2, kind: `page_draft`, callId: `p-2`, at: 0, text: `<p>` },
            { seq: 3, kind: `page_draft`, callId: `p-1`, at: 0, text: `<h1>Hi`, title: `Report` },
        ]);
    });
});
