import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import { activityOf, checklistOf, NO_PROGRESS, permissionAskOf, type Progress, progressAfter } from "../progress.js";

const after = (...events: readonly AgentEvent[]): Progress => events.reduce(progressAfter, NO_PROGRESS);
const call = (id: string, target?: string): AgentEvent => ({ kind: `tool_call`, id, name: `Bash`, category: `execute`, status: `in_progress`, ...(target === undefined ? {} : { target }) });

it(`says the newest step, with its target once the agent has written it`, () => {
    expect(activityOf(NO_PROGRESS)).toBeUndefined();
    expect(activityOf(after(call(`a`)))).toEqual({ tool: `Bash` });
    expect(activityOf(after(call(`a`), { kind: `tool_call_update`, id: `a`, target: `npm test` }))).toEqual({ tool: `Bash`, target: `npm test` });
    // An earlier call's late word does not put the card back on it.
    expect(activityOf(after(call(`a`), call(`b`, `ls`), { kind: `tool_call_update`, id: `a`, target: `npm test` }))).toEqual({ tool: `Bash`, target: `ls` });
});

it(`offers the oldest permission it waits on, and moves on as each is answered`, () => {
    const two = after({ kind: `question`, requestId: `q`, questions: [] }, { kind: `permission`, requestId: `p1`, toolName: `Bash`, title: `Run the tests` }, { kind: `permission`, requestId: `p2`, toolName: `Edit` });
    expect(permissionAskOf(two)).toEqual({ requestId: `p1`, ask: `Run the tests` });
    expect(permissionAskOf(progressAfter(two, { kind: `resolved`, requestId: `p1` }))).toEqual({ requestId: `p2`, ask: `Edit` });
});

it(`is the same value where nothing a card says has moved, so nothing is said to the board`, () => {
    const running = after(call(`a`, `ls`));
    expect(progressAfter(running, { kind: `delta`, text: `hi` })).toBe(running);
    expect(progressAfter(running, { kind: `tool_call_update`, id: `a`, status: `completed` })).toBe(running);
    expect(progressAfter(running, { kind: `resolved`, requestId: `nobody` })).toBe(running);
});

it(`counts completed and in-progress items without losing earlier progress snapshots`, () => {
    const first = after({ kind: `permission`, requestId: `p1`, toolName: `Bash`, title: `Run` });
    const second = progressAfter(first, { kind: `resolved`, requestId: `p1` });
    expect(first.parked.has(`p1`)).toBe(true);
    expect(second.parked.has(`p1`)).toBe(false);
    expect(
        checklistOf(
            after({
                kind: `todos`,
                items: [
                    { content: `a`, status: `completed` },
                    { content: `b`, status: `in_progress` },
                    { content: `c`, status: `pending` },
                ],
            }),
        ),
    ).toEqual({ done: 1, total: 3, doing: 1 });
});
