import type { ActionApprovalSummary, ApprovalSummary } from "@intentic/sandbox-contract/schemas/approvals";
import { boardOf, doneAt, movementOf } from "./queue";

const NOW = new Date(2026, 11, 28, 14, 0).getTime();
const MINUTE = 60_000;

const action = (id: string, over: Partial<ActionApprovalSummary> = {}): ActionApprovalSummary => ({
    id,
    kind: `action`,
    summary: id,
    instructions: `do ${id}`,
    status: `proposed`,
    ...over,
});
const ids = (items: readonly ApprovalSummary[]): string[] => items.map((item) => item.id);

it(`puts what runs first, then what counts down, what waits its turn, and what has a date`, () => {
    const queue = [
        action(`friday`, { status: `approved`, scheduledAt: NOW + 4 * 24 * 60 * MINUTE }),
        // Due already, but its login is held by the running one.
        action(`next`, { status: `approved`, scheduledAt: NOW - MINUTE, actsAs: `social` }),
        action(`tonight`, { status: `approved`, scheduledAt: NOW + 6 * 60 * MINUTE }),
        action(`now`, { status: `approved`, scheduledAt: NOW + 8_000 }),
        action(`running`, { status: `running`, actsAs: `social` }),
    ];
    expect(ids(boardOf(queue, queue, NOW).moving)).toEqual([`running`, `now`, `next`, `tonight`, `friday`]);
    // Seen from a slice the running one is not in, it still waits behind it.
    const next = queue[1]!;
    expect(movementOf(next, queue, NOW)).toBe(`behind`);
    expect(ids(boardOf([next], queue, NOW).moving)).toEqual([`next`]);
});

it(`lists history newest first, a record with no date last, and nothing twice`, () => {
    const queue = [
        action(`undated`, { status: `done` }),
        action(`old`, { status: `done`, finishedAt: NOW - 2 * MINUTE }),
        action(`new`, { status: `done`, finishedAt: NOW - MINUTE }),
        action(`broke`, { status: `failed` }),
        action(`asks`),
        action(`stuck`, { status: `blocked` }),
    ];
    const board = boardOf(queue, queue, NOW);
    expect(ids(board.done)).toEqual([`new`, `old`, `undated`]);
    // A blocked one is drawn with whatever the same thing stopped, not here.
    expect([ids(board.failed), ids(board.proposed), ids(board.moving)]).toEqual([[`broke`], [`asks`], []]);
});

it(`takes a failure off what waits on the reader while an agent is on its cause, and puts it back after`, () => {
    const queue = [action(`broke`, { status: `failed` }), action(`other`, { status: `failed` })];
    const on = (ongoing: boolean) => ({ broke: { conversationId: `approval-fix-1`, ongoing, stance: `working` as const, label: ``, hint: `` } });
    const during = boardOf(queue, queue, NOW, on(true));
    expect([ids(during.failed), ids(during.mending)]).toEqual([[`other`], [`broke`]]);
    const after = boardOf(queue, queue, NOW, on(false));
    expect([ids(after.failed), ids(after.mending)]).toEqual([[`broke`, `other`], []]);
});

it.each([
    [`today`, new Date(2026, 11, 28, 9, 5), /^09:05$/],
    [`this week`, new Date(2026, 11, 26, 15, 25), /^Sat,? 15:25$/],
    [`the same weekday a week back`, new Date(2026, 11, 21, 15, 25), /^Dec 21$/],
    [`last year`, new Date(2025, 11, 26, 15, 25), /^Dec 26, 2025$/],
])(`says when %s's was done as shortly as it can`, (_, at, words) => {
    expect(doneAt(at.getTime(), NOW)).toMatch(words);
});
