import { agentWordsRow, childReportPrompt } from "@intentic/sandbox-contract/events/agent-words";
import { asJobNews, jobNewsPrompt } from "@intentic/sandbox-contract/events/arrivals/job-news";
import { childNewsRow, movedHereWords } from "@intentic/sandbox-contract/events/child-news";
import { noticeCode } from "@intentic/sandbox-contract/events/sandbox-notice";
import { noticeLayoutOf, type NoticeLayoutContext } from "./noticeLayout";
import { type ChatMessage, turnsOf } from "./transcript";

// Where each notice is drawn: a card for what arrived, a strip for the failure a turn ended on, a line for a wait still
// running, and everything else on the turn's receipt. Asked again on every frame of a streamed turn, so a receipt that
// did not change must come back as the same object.

const context = (over: Partial<NoticeLayoutContext> = {}): NoticeLayoutContext => ({
    incidentFolded: new Set(),
    liveTurn: undefined,
    pending: () => false,
    ...over,
});
const prompt = (id: number): ChatMessage => ({ id, role: `user`, text: `Port the parser to the new grammar.` });
const answer = (id: number, durationMs?: number): ChatMessage =>
    durationMs === undefined ? { id, role: `assistant`, text: `done` } : { id, role: `assistant`, text: `done`, usage: { durationMs } };
const switched = (id: number): ChatMessage => ({
    id,
    role: `notice`,
    text: `Switched to Claude Max`,
    noticeCode: { code: `switched`, params: { segment: `account`, provider: `claude`, account: `Max`, fresh: false } },
});
const limit = (id: number): ChatMessage => ({
    id,
    role: `notice`,
    text: `Claude usage limit reached.`,
    noticeCode: { code: `failed`, params: { message: `Claude usage limit reached.`, error: `rate_limit` } },
});
const landed = (id: number): ChatMessage => ({ id, role: `notice`, text: `Applied to your workspace.`, noticeCode: { code: `landed` } });
const report = (id: number, title: string, failed = false): ChatMessage => ({
    id,
    ...agentWordsRow(childReportPrompt({ child: `sub-${id}`, title, failed, report: `Done.`, verification: undefined }))!,
});
const news = (id: number, title: string): ChatMessage => ({
    id,
    ...childNewsRow(movedHereWords({ child: `sub-${id}`, title }, `omen`, `Preparing the runner's workspace failed.`))!,
});
const started = (id: number, job: string): ChatMessage => ({
    id,
    role: `notice`,
    text: `Background job: ${job}`,
    backgroundJob: { id: job, label: job, command: `pnpm ${job}`, startedAt: 0 },
});
const going = (id: number, job: string): ChatMessage => ({
    id,
    ...asJobNews({ role: `user`, text: jobNewsPrompt({ job, label: job, elapsed: `3m` }), speaker: { kind: `sandbox` } }),
});
const watching = (id: number): ChatMessage => ({
    id,
    role: `notice`,
    text: `Watching for CI, checked every 5m.`,
    noticeCode: { code: `watching`, params: { note: `CI`, every: `5m` } },
    noticeWait: `watch`,
    noticeAction: `watchStop`,
});

// Where a long turn's time went, the row the daemon ends it on.
const timeSpent = (id: number, wallMs = 1_440_000): ChatMessage => ({
    id,
    role: `notice`,
    text: `Took 24m: model 72%, waiting on subagents 17%, commands 8%`,
    noticeCode: noticeCode({ code: `timeSpent`, params: { wallMs, model: 1_040_000, delegated: 245_000, commands: 115_000, memory: 30_000, sandbox: 10_000 } }),
});

const layout = (rows: ChatMessage[], over: Partial<NoticeLayoutContext> = {}) => noticeLayoutOf(turnsOf(rows), context(over));

describe(`noticeLayoutOf`, () => {
    it(`puts what happened to the turn's machinery on its receipt, with the land and how long it ran`, () => {
        const answered = layout([prompt(1), switched(2), answer(3, 4_000), landed(4), answer(5, 8_000)]);
        expect([...answered.folded]).toEqual([2, 4]);
        expect(answered.tiers.size).toBe(0);
        expect(answered.receipts.get(1)).toMatchObject({ problems: 0, warnings: 0, durationMs: 12_000, stopped: false });
        expect(answered.receipts.get(1)?.land?.id).toBe(4);
        expect(answered.receipts.get(1)?.rows.map((row) => row.id)).toEqual([2, 4]);
    });

    it(`draws the failure a turn ended on as a strip, and one something got past as history on the receipt`, () => {
        expect(layout([prompt(1), answer(2), limit(3)]).tiers.get(3)).toBe(`strip`);
        const gotPast = layout([prompt(1), limit(2), switched(3), answer(4)]);
        expect(gotPast.tiers.has(2)).toBe(false);
        expect(gotPast.receipts.get(1)).toMatchObject({ problems: 1 });
        // Quiet rows after it do not take the ending from it.
        expect(layout([prompt(1), limit(2), switched(3)]).tiers.get(2)).toBe(`strip`);
    });

    // 2026-12-14: where a long turn's time went is the receipt's own split, never one more event behind its count.
    it(`puts where a turn's time went on its receipt as its split, never among its events or problems`, () => {
        const alone = layout([prompt(1), answer(2, 1_400_000), timeSpent(3)]);
        expect([...alone.folded]).toEqual([3]);
        expect(alone.receipts.get(1)).toMatchObject({ rows: [], problems: 0, warnings: 0, time: { wallMs: 1_440_000, parts: { model: 1_040_000, memory: 30_000 } } });
        const landedToo = layout([prompt(1), switched(2), answer(3), landed(4), timeSpent(5)]);
        expect(landedToo.receipts.get(1)?.rows.map((row) => row.id)).toEqual([2, 4]);
        expect(landedToo.receipts.get(1)?.land?.id).toBe(4);
        // Said after a failure the turn ended on, it leaves that failure the ending.
        expect(layout([prompt(1), answer(2), limit(3), timeSpent(4)]).tiers.get(3)).toBe(`strip`);
        // A turn none said it for has no split.
        expect(layout([prompt(1), switched(2), answer(3)]).receipts.get(1)?.time).toBeUndefined();
    });

    it(`says nothing ended a turn that is still being written`, () => {
        expect(layout([prompt(1), limit(2)], { liveTurn: 1 }).tiers.has(2)).toBe(false);
    });

    it(`keeps a running wait in the column, and its row on the receipt once it settles in an earlier turn`, () => {
        expect(layout([prompt(1), watching(2)], { pending: (row) => row.id === 2 }).tiers.get(2)).toBe(`inline`);
        // Its press may still matter in the latest turn; an earlier turn's is history.
        expect(layout([prompt(1), watching(2)]).tiers.get(2)).toBe(`inline`);
        expect(layout([prompt(1), watching(2), prompt(3), answer(4)]).folded.has(2)).toBe(true);
    });

    it(`draws reports as cards, sharing one when they arrive back to back`, () => {
        const fleet = layout([prompt(1), report(2, `Slice A`), switched(3), report(4, `Slice B`, true), answer(5), report(6, `Slice C`)]);
        expect(fleet.tiers.get(2)).toBe(`arrival`);
        expect(fleet.groups.get(2)?.rows.map((row) => row.id)).toEqual([2, 4]);
        expect(fleet.folded.has(4)).toBe(true);
        // The agent spoke between them: a card of its own.
        expect(fleet.groups.has(6)).toBe(false);
        expect(fleet.folded.has(6)).toBe(false);
    });

    // 2026-11-26: four of these, one cause, drew as four of the owner's own bubbles.
    it(`draws news about subagents on its own, one block for news back to back, never in a report's card`, () => {
        const told = layout([prompt(1), news(2, `#8 Lighter pnpm dev`), news(3, `#2 Targeted reclaim`), report(4, `Slice A`), answer(5), news(6, `#1 WSL card`)]);
        expect(told.tiers.get(2)).toBe(`news`);
        expect(told.groups.get(2)?.rows.map((row) => row.id)).toEqual([2, 3]);
        expect(told.folded.has(3)).toBe(true);
        // A report right after news is a card of its own, and the agent spoke before the last.
        expect(told.tiers.get(4)).toBe(`arrival`);
        expect(told.folded.has(4)).toBe(false);
        expect(told.groups.has(6)).toBe(false);
        expect(told.receipts.get(1)).toBeUndefined();
    });

    it(`leaves rows other components draw where they stand, and skips rows an incident folded`, () => {
        const job: ChatMessage = { id: 2, role: `notice`, text: `Background job: tests`, backgroundJob: { id: `j`, label: `tests`, command: `pnpm test`, startedAt: 0 } };
        const rows = [prompt(1), job, switched(3), limit(4), answer(5)];
        const answered = layout(rows, { incidentFolded: new Set([4]) });
        expect(answered.folded.has(2)).toBe(false);
        expect(answered.receipts.get(1)?.rows.map((row) => row.id)).toEqual([3]);
    });

    // 2026-12-29: a long build said "From the sandbox · [sandbox: background job a982c301-…" at every update.
    it(`draws what was said of a job on the job's own row, or at the first of it where that row is not here`, () => {
        const told = layout([prompt(1), started(2, `build`), started(3, `e2e`), answer(4), going(5, `build`), answer(6), going(7, `e2e`), going(8, `build`)]);
        expect([...told.folded]).toEqual([5, 8, 7]);
        expect(told.groups.get(2)?.rows.map((row) => row.id)).toEqual([5, 8]);
        expect(told.groups.get(3)?.rows.map((row) => row.id)).toEqual([7]);
        expect(told.receipts.size).toBe(0);
        const paged = layout([going(1, `build`), answer(2), going(3, `build`)]);
        expect(paged.groups.get(1)?.rows.map((row) => row.id)).toEqual([1, 3]);
        expect([...paged.folded]).toEqual([3]);
        // Not drawn where it stands, so it neither splits a fleet's card nor takes a turn's ending from its failure.
        const between = layout([prompt(1), started(2, `build`), report(3, `Slice A`), going(4, `build`), report(5, `Slice B`), limit(6), going(7, `build`)]);
        expect(between.groups.get(3)?.rows.map((row) => row.id)).toEqual([3, 5]);
        expect(between.tiers.get(6)).toBe(`strip`);
    });

    it(`hands back the same receipt while its turn did not change`, () => {
        const rows = [prompt(1), switched(2), answer(3), prompt(4), switched(5)];
        const first = layout(rows);
        const next = noticeLayoutOf(turnsOf([...rows, answer(6)]), context(), first);
        expect(next.receipts.get(1)).toBe(first.receipts.get(1));
        // Its time said at its end is a change.
        const timed = noticeLayoutOf(turnsOf([...rows, answer(6), timeSpent(7)]), context(), next);
        expect(timed.receipts.get(4)).not.toBe(next.receipts.get(4));
        expect(noticeLayoutOf(turnsOf([...rows, answer(6), timeSpent(7)]), context(), timed).receipts.get(4)).toBe(timed.receipts.get(4));
        expect(noticeLayoutOf(turnsOf([prompt(1), answer(2)]), context(), noticeLayoutOf([], context()))).toEqual(noticeLayoutOf([], context()));
    });
});
