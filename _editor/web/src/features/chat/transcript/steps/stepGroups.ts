import { holdsRequest } from "@intentic/sandbox-contract/events/transcript";
import type { AgentJob } from "@intentic/sandbox-contract/schemas/agents";
import { saidAtOf } from "../../../../models/conversations/transcript/rowTimes";
import { allowedAsStep, type ChatMessage, type ChatTurn } from "../../../../models/conversations/transcript/transcript";
import { jobOfRow, jobPhase } from "../jobPhase";

// A STEP GROUP: rows that, with tool calls hidden, would each fold to a band of their own, standing as ONE band. A
// background job's start splits the agent's row, so a run of steps used to read job, calls, job, calls: four bands
// stacked in one seam, each opened on its own. Grouped, they are one band and one press, and the row with words they
// led to (the tail) hands its own leading calls to that band too, so the seam above its words is never two bands.

export interface StepGroup {
    // The first member's id: what the group is keyed by, and the row that draws it.
    readonly head: number;
    // Rows drawn only inside the group, in transcript order: background job starts and rows holding only calls or a thought.
    readonly members: readonly ChatMessage[];
    // A row with words right after the members, whose own calls and thought the group's band stands for.
    readonly tail?: ChatMessage;
}

export interface StepGroups {
    readonly heads: ReadonlyMap<number, StepGroup>;
    // Members other than the head: drawn inside the head's group, never as rows of their own.
    readonly folded: ReadonlySet<number>;
    // A tail's id to its group.
    readonly tails: ReadonlyMap<number, StepGroup>;
}

const hasRun = (message: ChatMessage): boolean => (message.tools?.length ?? 0) > 0 || (message.thinking ?? ``) !== ``;

// A job's row with no context of its own to show.
const isJob = (message: ChatMessage): boolean => message.role === `notice` && jobOfRow(message) !== undefined && !message.notes?.length;

// An agent row that draws nothing but its run: no words, checklist, card, page, review or note beside it. A call allowed
// on a card draws that card no longer (allowedAsStep), so its row is one.
const isRunOnly = (message: ChatMessage): boolean =>
    message.role === `assistant` &&
    hasRun(message) &&
    message.text === `` &&
    !message.todos?.length &&
    !message.notes?.length &&
    !message.placed &&
    message.page === undefined &&
    message.review === undefined &&
    (!holdsRequest(message) || allowedAsStep(message));

interface GroupsBuilt {
    readonly heads: Map<number, StepGroup>;
    readonly folded: Set<number>;
    readonly tails: Map<number, StepGroup>;
}

// A run ended, stood as a group when it merges two bands at least: two members, or one and the reply it led to.
const close = (into: GroupsBuilt, run: readonly ChatMessage[], tail?: ChatMessage): void => {
    if (run.length === 0 || (run.length === 1 && tail === undefined)) {
        return;
    }
    const group: StepGroup = tail === undefined ? { head: run[0]!.id, members: run } : { head: run[0]!.id, members: run, tail };
    into.heads.set(group.head, group);
    for (const message of run.slice(1)) {
        into.folded.add(message.id);
    }
    if (tail !== undefined) {
        into.tails.set(tail.id, group);
    }
};

// The row that ends a run and hands the run's band its own leading calls and thought: an agent row with a run.
const tailOf = (message: ChatMessage, live: number | undefined): ChatMessage | undefined =>
    message.id !== live && message.role === `assistant` && hasRun(message) && !message.notes?.length ? message : undefined;

// Group by adjacency in the column, never by completion time. Live state changes the disclosure, not its identity, so
// inspecting a command survives the last job finishing. Each turn and each edit/fork boundary starts a new group. The
// row still being written (`live`) is never a member or a tail: what it turns out to be is not known yet, and its band
// is the one that shows the turn working. A row `unseen` where it stands (a notice counted on the turn's receipt, a
// refusal folded into its incident) is stepped over: nothing is drawn between the bands on either side of it, so they
// read as one stretch of work and stand as one band. A long run compacts its context every few minutes, and each
// compaction used to split the run, so a stack of thirty bands stood where one belonged.
export const stepGroupsOf = (
    turns: readonly ChatTurn[],
    cuts: ReadonlyMap<number, number>,
    doomed: ReadonlySet<number>,
    live?: number,
    unseen: (message: ChatMessage) => boolean = () => false,
): StepGroups => {
    const into: GroupsBuilt = { heads: new Map(), folded: new Set(), tails: new Map() };
    for (const turn of turns) {
        let run: ChatMessage[] = [];
        for (const message of turn.messages) {
            const cut = cuts.has(message.id);
            if (cut || (run.length > 0 && doomed.has(message.id) !== doomed.has(run[0]!.id))) {
                close(into, run);
                run = [];
            }
            // A fork mark keeps a folded row's place in the column (ChatPaneTurns' drawnRows), so it splits above.
            if (unseen(message) && !cut) {
                continue;
            }
            if (message.id !== live && (isJob(message) || isRunOnly(message))) {
                run.push(message);
                continue;
            }
            close(into, run, tailOf(message, live));
            run = [];
        }
        close(into, run);
    }
    return into;
};

// A band as it stands in the column. Its seam says ONE time, the band's: when what it led to came.
export interface Band {
    // The row that draws it: a group's head, a lone job, a row's own run.
    readonly on: number;
    // The words or the card right under it, in its own row or in the next one: an agent that says a line between two calls
    // leaves its calls and its words as rows of their own. Its last step, where nothing came of it.
    readonly ledTo: ChatMessage;
    // Right under it stands a row with a time of its own that it did not lead to: a prompt the sandbox sent, a band that a
    // fork or an edit keeps apart. It then says no time at rest, or a pointer on that row would show two, one on the other.
    readonly crowded: boolean;
}

export interface BandsHost {
    // The row still being written: its band says no time yet, and it is nothing to lead to before its first word.
    readonly live?: number | undefined;
    readonly unseen: (message: ChatMessage) => boolean;
    // Whether a group stands as its band (stepsFold); otherwise its rows draw as they would alone.
    readonly folds: (group: StepGroup) => boolean;
}

// What a band can lead to: a row of the agent's with a moment to say, and no band of its own to say it in.
const ledUpTo = (message: ChatMessage, live: number | undefined): boolean =>
    !hasRun(message) &&
    (message.role === `assistant` || message.need !== undefined) &&
    !(message.id === live && message.text === ``) &&
    saidAtOf(message) !== undefined;

// The column's bands in the order they stand.
export const bandsOf = (turns: readonly ChatTurn[], groups: StepGroups, { live, unseen, folds }: BandsHost): Band[] => {
    const bands: Band[] = [];
    for (const turn of turns) {
        // The last thing drawn is the last band, with nothing under it.
        let bare = false;
        for (const message of turn.messages) {
            const lent = groups.tails.get(message.id);
            if (unseen(message) || groups.folded.has(message.id) || (lent !== undefined && folds(lent))) {
                continue;
            }
            const group = groups.heads.get(message.id);
            const banded = group === undefined ? hasRun(message) || isJob(message) : folds(group);
            if (bare && !banded && ledUpTo(message, live)) {
                bands.push({ ...bands.pop()!, ledTo: message });
            } else if (bare && (banded ? message.id !== live : message.role === `user`)) {
                bands.push({ ...bands.pop()!, crowded: true });
            }
            if (banded) {
                bands.push({ on: message.id, ledTo: group === undefined ? message : (group.tail ?? group.members.at(-1)!), crowded: false });
            }
            bare = banded && (group === undefined ? isJob(message) || isRunOnly(message) : group.tail === undefined);
        }
    }
    return bands;
};

// Whether a group stands as its band: tool calls hidden, and none of its jobs still running, since a running job is
// news and its row says so. Until then each member draws as it would alone.
export const stepsFold = (group: StepGroup, live: readonly AgentJob[] | undefined, showToolCalls: boolean): boolean =>
    !showToolCalls &&
    group.members.every((member) => {
        const job = jobOfRow(member);
        return job === undefined || jobPhase(live?.find((entry) => entry.id === job.id)).kind !== `running`;
    });

// How a row's own run draws when a group's band stands for it: not at all while the band is shut; opened, inline with
// no control of its own. `last` is the group's final run, which carries the press that keeps every run open.
export type MergedSteps = `shut` | `open` | `open-last`;
