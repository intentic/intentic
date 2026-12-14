import { agentWordsRow, childReportPrompt } from "@intentic/sandbox-contract/events/agent-words";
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
const landed = (id: number): ChatMessage => ({ id, role: `notice`, text: `Landed in your workspace.`, noticeCode: { code: `landed` } });
const report = (id: number, title: string, failed = false): ChatMessage => ({
    id,
    ...agentWordsRow(childReportPrompt({ child: `sub-${id}`, title, failed, report: `Done.`, verification: undefined }))!,
});
const news = (id: number, title: string): ChatMessage => ({
    id,
    ...childNewsRow(movedHereWords({ child: `sub-${id}`, title }, `omen`, `Preparing the runner's workspace failed.`))!,
});
const watching = (id: number): ChatMessage => ({
    id,
    role: `notice`,
    text: `Watching for CI, checked every 5m.`,
    noticeCode: { code: `watching`, params: { note: `CI`, every: `5m` } },
    noticeWait: `watch`,
    noticeAction: `watchStop`,
});

const trimmed = (id: number, params: { window?: string; base: boolean; profile?: `lean` | `standard` }): ChatMessage => ({
    id,
    role: `notice`,
    text: `Sent thin.`,
    noticeCode: { code: `contextTrim`, params },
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

    // A turn on a harness profile other than the full one says so on its receipt's line, its account a press away.
    it(`puts the harness profile a turn ran on on its receipt, and none for a turn only its window thinned`, () => {
        const lean = layout([prompt(1), trimmed(2, { base: true, profile: `lean` }), answer(3, 1_000)]);
        expect(lean.receipts.get(1)).toMatchObject({ profile: `lean` });
        expect([...lean.folded]).toEqual([2]);
        expect(layout([prompt(1), trimmed(2, { window: `16k`, base: false }), answer(3, 1_000)]).receipts.get(1)).toMatchObject({ profile: undefined });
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
