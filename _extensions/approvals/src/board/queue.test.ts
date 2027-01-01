import type { ActionApprovalSummary, ApprovalSummary } from "@intentic/sandbox-contract/schemas/approvals";
import { aheadOf, isHeld, movementOf } from "./queue";

const NOW = new Date(2026, 11, 28, 14, 0).getTime();
const MINUTE = 60_000;
const JUST = new Map([[`held`, NOW + 20_000]]);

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
        action(`soon`, { status: `approved`, scheduledAt: NOW + MINUTE }),
        action(`running`, { status: `running`, actsAs: `social` }),
        action(`asks`),
        action(`did`, { status: `done` }),
    ];
    expect(ids(aheadOf(queue, NOW, JUST))).toEqual([`running`, `soon`, `next`, `tonight`, `friday`]);
    expect(movementOf(queue[1]!, queue, NOW)).toBe(`behind`);
});

it(`leaves one in the ten seconds its yes started on the card it was pressed on`, () => {
    const held = action(`held`, { status: `approved`, scheduledAt: NOW + 10_000 });
    // One whose own time has come counts down as well, with nobody at its card.
    const queue = [held, action(`soon`, { status: `approved`, scheduledAt: NOW + 10_000 }), action(`tonight`, { status: `approved`, scheduledAt: NOW + 60 * MINUTE })];
    expect(queue.map((item) => isHeld(item, queue, NOW, JUST))).toEqual([true, false, false]);
    expect(isHeld(held, queue, NOW + 20_000, JUST)).toBe(false);
    // Approved for a later time, it has nothing to call back in a hurry.
    expect(isHeld({ ...held, scheduledAt: NOW + 60 * MINUTE }, queue, NOW, JUST)).toBe(false);
    expect(ids(aheadOf(queue, NOW, JUST))).toEqual([`soon`, `tonight`]);
    // Behind another it does not count down, so there is nothing to hold it on its card for.
    const ahead = action(`ahead`, { status: `running`, actsAs: `social` });
    expect(isHeld({ ...held, actsAs: `social` }, [{ ...held, actsAs: `social` }, ahead], NOW, JUST)).toBe(false);
});

it(`leaves one an agent is carrying out to that agent's own card`, () => {
    expect(ids(aheadOf([action(`own`, { status: `running` }), action(`agents`, { status: `running`, conversationId: `approvals-action-1` })], NOW, JUST))).toEqual([`own`]);
});

it(`lists a failure while an agent is on its cause, and not before or after`, () => {
    const queue = [action(`broke`, { status: `failed` }), action(`other`, { status: `failed` })];
    const on = (ongoing: boolean) => ({ broke: { conversationId: `approval-fix-1`, ongoing, stance: `working` as const, label: ``, hint: `` } });
    expect(ids(aheadOf(queue, NOW, JUST, on(true)))).toEqual([`broke`]);
    expect(ids(aheadOf(queue, NOW, JUST, on(false)))).toEqual([]);
});
