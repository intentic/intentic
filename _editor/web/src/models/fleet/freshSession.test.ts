import "@intentic/testing/dom";
import type { AgentCommand } from "@intentic/sandbox-contract/events/requests";
import { t } from "@intentic/ui/i18n";
import { fleetAgent as card } from "../../testing/fleetAgent";
import { canScheduleFresh, canStartFresh, checksOf, freshDraft, freshKindLabel, freshKindsOf } from "./freshSession";
import type { FleetAgent } from "./useAgents-fleet";

// Pins what a fresh session opens with for each kind and harness, which cards may start one, and what the origin's card
// says of its latest code review: a fresh session's outranks the agent's own, a running one says so, and either goes
// stale once the work changed after it.

const command = (name: string): AgentCommand => ({ name, description: name });

const WORK = { branch: `agent/sleek-arrow-uzgj`, diff: { files: 3, insertions: 10, deletions: 2 } } as const;

it(`opens on each harness's own reviewer by its published name, and in words where there is none`, () => {
    expect(freshDraft(`review`, [command(`code-review`), command(`init`)])).toBe(`/code-review `);
    expect(freshDraft(`review`, [command(`review`)])).toBe(`/review `);
    expect(freshDraft(`review`, [])).toBe(t(`agents.freshSession.reviewInWords`));
    expect(freshDraft(`ask`, [command(`code-review`)])).toBe(``);
});

// A check judges work at rest, so on a live turn it is booked for that turn's end; the reader's own ask takes any private
// copy here. `[starts now, booked]` for a review, then whether the reader's own ask starts.
const EMPTY = { files: 0, insertions: 0, deletions: 0 };
it.each([
    [`work at rest`, {}, [true, false], true],
    [`work ready to land`, { status: `ready` }, [true, false], true],
    [`a branch with nothing in it`, { diff: EMPTY }, [false, false], true],
    [`a fresh session itself, so checks never stack`, { fresh: { of: `o`, kind: `review`, at: 1 } }, [false, false], true],
    [`a running turn`, { status: `running` }, [false, true], true],
    [`a running turn with nothing written yet`, { status: `running`, diff: undefined }, [false, true], true],
    [`a turn parked on a question`, { status: `awaiting` }, [false, true], true],
    [`a land`, { status: `landing` }, [false, false], true],
    [`a fresh session still running`, { status: `running`, fresh: { of: `o`, kind: `review`, at: 1 } }, [false, false], true],
    [`the main tree`, { branch: undefined }, [false, false], false],
    [`a running turn on the main tree`, { status: `running`, branch: undefined }, [false, false], false],
    [`a runner's copy`, { runner: `laptop` }, [false, false], false],
    [`a running turn on a runner`, { status: `running`, runner: `laptop` }, [false, false], false],
    [`an archived card`, { archivedAt: 5 }, [false, false], false],
    [`another box's card`, { sandboxId: `other` }, [false, false], false],
] as const)(`offers a check and the reader's own ask on %s as the work allows`, (_case, over, review, ask) => {
    const agent = card(`a`, { ...WORK, ...over });
    expect([canStartFresh(agent), canScheduleFresh(agent)]).toEqual([...review]);
    expect(canStartFresh(agent, `ask`)).toBe(ask);
    expect(freshKindsOf(agent)).toEqual([...(review.includes(true as never) ? [`review`, `test`] as const : []), ...(ask ? [`ask`] as const : [])]);
});

it(`says a check on a live turn starts after it, and the reader's own ask now`, () => {
    const working = card(`a`, { ...WORK, status: `running` });
    expect(freshKindLabel(working, `review`)).toBe(t(`agents.freshSession.kindAfterTurn.review`));
    expect(freshKindLabel(working, `ask`)).toBe(t(`agents.freshSession.kind.ask`));
});

describe(`the markers on the origin's card`, () => {
    const origin = card(`o`, { ...WORK, proof: { at: 2_000, verification: `verified` } });
    const check = (id: string, kind: `review` | `test`, at: number, over: Partial<FleetAgent> = {}): FleetAgent =>
        card(id, { fresh: { of: `o`, kind, at }, startedBy: `agent:o`, turns: 1, ...over });

    it(`says nothing of a check that never ran`, () => {
        expect(checksOf(origin, [origin])).toEqual([]);
        // Its first message still held: nothing has looked yet.
        expect(checksOf(origin, [origin, check(`r`, `review`, 3_000, { turns: undefined })])).toEqual([]);
    });

    it(`draws one marker per kind of check, the latest of each, side by side`, () => {
        const older = check(`r1`, `review`, 3_000, { review: { at: 3_500, source: `claude`, findings: 5, open: 5 } });
        const newer = check(`r2`, `review`, 4_000, { review: { at: 4_500, source: `claude`, findings: 3, open: 1 } });
        const tested = check(`t1`, `test`, 4_200);
        expect(checksOf(origin, [origin, older, newer, tested])).toEqual([
            { kind: `review`, by: `r2`, own: false, state: `findings`, findings: 3, open: 1, stale: false },
            { kind: `test`, by: `t1`, own: false, state: `done`, stale: false },
        ]);
    });

    it.each([
        [`running`, { status: `running`, turns: undefined }],
        [`clean`, { review: { at: 3_500, source: `codex`, findings: 0, open: 0 } }],
        [`failed`, { status: `error`, failure: `boom` }],
    ] as const)(`says a check is %s`, (state, over) => {
        expect(checksOf(origin, [origin, check(`r`, `review`, 3_000, over)])).toMatchObject([{ state }]);
    });

    it(`calls a check stale once the origin's work changed after it began`, () => {
        const changed = { ...origin, proof: { at: 5_000, verification: `unproven` as const } };
        expect(checksOf(changed, [changed, check(`t`, `test`, 3_000)])).toMatchObject([{ kind: `test`, stale: true }]);
    });

    it(`falls back to a review the agent ran in its own chat, marked as its own`, () => {
        const reviewedItself = { ...origin, review: { at: 2_000, source: `claude` as const, findings: 4, open: 4 } };
        expect(checksOf(reviewedItself, [reviewedItself])).toEqual([{ kind: `review`, by: `o`, own: true, stale: false, state: `findings`, findings: 4, open: 4 }]);
    });

    it(`ignores the reader's own ask, another origin's checks, and an archived one`, () => {
        const asked = card(`a`, { fresh: { of: `o`, kind: `ask`, at: 3_000 }, turns: 1 });
        const elsewhere = card(`x`, { fresh: { of: `other`, kind: `review`, at: 3_000 }, turns: 1 });
        const filed = check(`r`, `review`, 3_000, { archivedAt: 9_000, review: { at: 3_500, source: `claude`, findings: 1, open: 1 } });
        expect(checksOf(origin, [origin, asked, elsewhere, filed])).toEqual([]);
    });
});
