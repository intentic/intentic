import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import type { ProgramAsk } from "@intentic/sandbox-contract/events/requests";
import type { AgentActivity, AgentChecklist, WaitingPermission } from "@intentic/sandbox-contract/schemas/agents";

// WHERE A RUNNING TURN IS, as its card says it: the step it is on, how far down its own list it has come, and what it is
// waiting to be allowed, which the board answers where it stands. Read off the same frames the chat draws, and gone with
// the turn.

/** A card the turn is parked on. A permission also says what it asks, for a reader who answers it on the board. */
export interface Parked {
    readonly kind: `permission` | `question` | `plan`;
    readonly ask?: string;
    readonly program?: ProgramAsk;
    // It asks about a call of the agent's own, which a yes to everything answers; a card of the browser's names none.
    readonly ofCall?: true;
}

type Todos = Extract<AgentEvent, { kind: `todos` }>[`items`];

export interface Progress {
    // By request id, the oldest first.
    readonly parked: ReadonlyMap<string, Parked>;
    readonly step?: { readonly id: string; readonly tool: string; readonly target?: string };
    readonly list?: Todos;
}

export const NO_PROGRESS: Progress = { parked: new Map() };

const parkedOf = (event: AgentEvent): readonly [string, Parked] | undefined => {
    switch (event.kind) {
        case `permission`: {
            const ask = event.title ?? event.displayName ?? event.toolName;
            return [
                event.requestId,
                { kind: `permission`, ask, ...(event.program === undefined ? {} : { program: event.program }), ...(event.call === undefined ? {} : { ofCall: true }) },
            ];
        }
        case `question`:
        case `plan`:
            return [event.requestId, { kind: event.kind }];
        default:
            return undefined;
    }
};

/** `progress` once `event` has happened; the same value back when the event moves nothing a card says. Pure. */
export const progressAfter = (progress: Progress, event: AgentEvent): Progress => {
    const parked = parkedOf(event);
    if (parked !== undefined) {
        const next = new Map(progress.parked);
        next.set(parked[0], parked[1]);
        return { ...progress, parked: next };
    }
    switch (event.kind) {
        case `resolved`: {
            if (!progress.parked.has(event.requestId)) {
                return progress;
            }
            const next = new Map(progress.parked);
            next.delete(event.requestId);
            return { ...progress, parked: next };
        }
        case `tool_call`:
            return { ...progress, step: event.target === undefined ? { id: event.id, tool: event.name } : { id: event.id, tool: event.name, target: event.target } };
        // An agent that opens a call before it has written its arguments says what the call is for only now.
        case `tool_call_update`:
            return progress.step?.id === event.id && event.target !== undefined && event.target !== progress.step.target
                ? { ...progress, step: { ...progress.step, target: event.target } }
                : progress;
        case `todos`:
            return { ...progress, list: event.items };
        default:
            return progress;
    }
};

export interface ProgressSummary {
    readonly activity: AgentActivity | undefined;
    readonly checklist: AgentChecklist | undefined;
}

/** Both activity and checklist from one pass over `progress.list`. */
export const progressSummary = ({ step, list }: Progress): ProgressSummary => {
    let todo: string | undefined;
    let done = 0;
    let doing = 0;
    if (list !== undefined) {
        for (const item of list) {
            const { status } = item;
            if (status === `completed`) {
                done += 1;
            } else if (status === `in_progress`) {
                doing += 1;
                todo ??= item.content;
            }
        }
    }
    let activity: AgentActivity | undefined;
    if (step !== undefined || todo !== undefined) {
        activity = {};
        if (step !== undefined) {
            activity.tool = step.tool;
        }
        if (step?.target !== undefined) {
            activity.target = step.target;
        }
        if (todo !== undefined) {
            activity.todo = todo;
        }
    }
    let checklist: AgentChecklist | undefined;
    if (list !== undefined && list.length > 0) {
        checklist = { done, total: list.length };
        if (doing > 0) {
            checklist.doing = doing;
        }
    }
    return { activity, checklist };
};

export const activityOf = ({ step, list }: Progress): AgentActivity | undefined => {
    const todo = list?.find((item) => item.status === `in_progress`)?.content;
    if (step === undefined && todo === undefined) {
        return undefined;
    }
    const activity: AgentActivity = {};
    if (step !== undefined) {
        activity.tool = step.tool;
    }
    if (step?.target !== undefined) {
        activity.target = step.target;
    }
    if (todo !== undefined) {
        activity.todo = todo;
    }
    return activity;
};

export const checklistOf = ({ list }: Progress): AgentChecklist | undefined => {
    if (list === undefined || list.length === 0) {
        return undefined;
    }
    let done = 0;
    let doing = 0;
    for (const item of list) {
        const { status } = item;
        if (status === `completed`) {
            done += 1;
        } else if (status === `in_progress`) {
            doing += 1;
        }
    }
    const counted: AgentChecklist = { done, total: list.length };
    if (doing > 0) {
        counted.doing = doing;
    }
    return counted;
};

/** The oldest permission it waits on, by the id an answer names. */
export const permissionAskOf = ({ parked }: Progress): WaitingPermission | undefined => {
    for (const [requestId, card] of parked) {
        if (card.kind === `permission`) {
            return card.program === undefined ? { requestId, ask: card.ask ?? `` } : { requestId, ask: card.ask ?? ``, program: card.program };
        }
    }
    return undefined;
};
