import type { LinkTerms } from "@intentic/sandbox-contract/schemas/links";
import { z } from "zod";
import type { Caller } from "../auth/auth.js";
import { opt } from "../opt.js";
import { wakeLinkTaskStatus } from "./link-task-status-wait.js";

/* THE TASKS OTHER SANDBOXES HANDED THIS ONE, filed: one list per contact that handed them (contacts/contact-tasks-store.ts
 * keeps the file), the whole of what that contact's messages and calls reach here, so none ever reaches another's task. */

// What a stored task remembers. `held` and the settled states are written here; whether a running task is parked on a card
// is read off its live run as it is asked (link-tasks.ts), since that moves without anything being written.
const StoredStateSchema = z.enum(["held", "running", "finished", "failed", "declined", "stopped"]);
type StoredState = z.infer<typeof StoredStateSchema>;

export const StoredLinkTaskSchema = z.object({
    // The asking side's own id for the task: asked again under it, the same task answers.
    requestId: z.string(),
    conversationId: z.string(),
    title: z.string().optional(),
    // The words the task opened with, kept whole until its first turn is said (while it waits for the owner, or between
    // filing and starting), since that turn starts from them; a boot finds a task still holding them unstarted.
    task: z.string().optional(),
    hops: z.number().int().nonnegative(),
    tainted: z.string().optional(),
    fromConversation: z.string().optional(),
    state: StoredStateSchema,
    report: z.string().optional(),
    error: z.string().optional(),
    // Its stop came before its request (contacts/taking.ts): filed stopped, so the request finds it so and nothing runs.
    // Its conversation was never opened.
    unasked: z.literal(true).optional(),
    // What its turns had taken in from outside by the last one's end, said with its report.
    taken: z.string().optional(),
    version: z.number().int().nonnegative(),
    askedAt: z.number(),
    updatedAt: z.number(),
});
export type StoredLinkTask = z.infer<typeof StoredLinkTaskSchema>;

// Who handed a task over, as the task code (link-tasks.ts) reads it: what runs of it here is held to `terms`.
export interface TaskOrigin {
    // The id its tasks are filed under in its book.
    readonly id: string;
    readonly label: string;
    // The contact's `task` grant, or a person's fixed terms (link-tasks.ts PERSON_TERMS).
    readonly terms: LinkTerms;
    // The contact's address, and its id here while it takes messages from this sandbox, which is where the task's own
    // conversation sends files back (contacts/task-of-turn.ts binds them to the task).
    readonly contact: { readonly address: string; readonly replyTo?: string | undefined };
    // The person it acts for, as this sandbox's roster admits them now, for a person's own contact. Absent, it is a
    // program's work, under the terms alone.
    readonly person?: Caller | undefined;
}

// A task as it is filed at its first ask.
export interface NewLinkTask {
    readonly requestId: string;
    readonly conversationId: string;
    readonly title?: string | undefined;
    readonly task: string;
    readonly hops: number;
    readonly tainted?: string | undefined;
    readonly fromConversation?: string | undefined;
    readonly held: boolean;
}

// What one move of a task writes; `forgetTask` forgets its words once they are no longer needed.
export interface LinkTaskMove {
    readonly state?: StoredState;
    readonly report?: string;
    readonly error?: string | undefined;
    readonly taken?: string;
    readonly forgetTask?: true;
}

// One origin's tasks.
export interface TaskList {
    readonly id: string;
    readonly tasks: readonly StoredLinkTask[];
}

type OriginRef = Pick<TaskList, "id">;

export interface TaskBook {
    // The task this origin opened under that request id or conversation id; undefined for any other: its whole reach.
    readonly task: (originId: string, key: { readonly requestId?: string; readonly conversationId?: string }) => Promise<StoredLinkTask | undefined>;
    // A task stopped before it was asked for, filed so its request, whenever it comes, is answered as stopped.
    readonly stopUnasked: (origin: OriginRef, ids: Pick<NewLinkTask, "requestId" | "conversationId">, now?: number) => Promise<StoredLinkTask | undefined>;
    // Asked twice under one request id, the first ask stands and nothing is filed again. Undefined when the origin is gone.
    readonly addTask: (origin: OriginRef, task: NewLinkTask, now?: number) => Promise<StoredLinkTask | undefined>;
    // `when` is asked of the task as it stands in the file: one that says no is not moved, and undefined is answered.
    readonly moveTask: (originId: string, conversationId: string, move: LinkTaskMove, now?: number, when?: (task: StoredLinkTask) => boolean) => Promise<StoredLinkTask | undefined>;
    // Which origin opened this conversation; undefined for any other.
    readonly ownerOf: (conversationId: string) => Promise<{ readonly id: string; readonly task: StoredLinkTask } | undefined>;
    // Every origin's tasks.
    readonly lists: () => Promise<readonly TaskList[]>;
}

// How many tasks an origin keeps on file, settled ones dropping off oldest first; a live or held one is never dropped.
const TASKS_KEPT = 50;
// How much of a closing message is kept; the conversation itself holds the rest.
export const REPORT_KEPT = 20_000;

const LIVE_STATES: ReadonlySet<StoredState> = new Set(["held", "running"]);

const filedTask = (task: NewLinkTask, now: number): StoredLinkTask => ({
    requestId: task.requestId,
    conversationId: task.conversationId,
    ...opt("title", task.title),
    // Kept until its first turn is said: the owner's yes, or a boot that finds it filed but never started, starts that
    // turn from these words (link-tasks.ts startTurn forgets them).
    ...opt("task", task.task),
    hops: task.hops,
    ...opt("tainted", task.tainted),
    ...opt("fromConversation", task.fromConversation),
    state: task.held ? "held" : "running",
    version: 1,
    askedAt: now,
    updatedAt: now,
});

// The newest TASKS_KEPT, every live one kept whatever its age.
const pruned = (tasks: readonly StoredLinkTask[]): StoredLinkTask[] => {
    const settled = tasks.filter((task) => !LIVE_STATES.has(task.state)).toSorted((left, right) => right.updatedAt - left.updatedAt);
    const dropped = new Set(settled.slice(Math.max(0, TASKS_KEPT - (tasks.length - settled.length))).map((task) => task.requestId));
    return tasks.filter((task) => !dropped.has(task.requestId));
};

const movedTask = (task: StoredLinkTask, move: LinkTaskMove, now: number): StoredLinkTask => {
    const { task: words, error: _error, report: _report, ...rest } = task;
    return {
        ...rest,
        ...opt("task", move.forgetTask === true ? undefined : words),
        ...opt("state", move.state),
        // A new turn's report replaces the last; a move that names none keeps it.
        ...opt("report", move.report?.slice(0, REPORT_KEPT) ?? task.report),
        // An error belongs to the turn that failed: any other move clears it unless it names one.
        ...opt("error", move.error),
        ...opt("taken", move.taken ?? task.taken),
        version: task.version + 1,
        updatedAt: now,
    };
};

/** An origin's tasks with another list's added, each keeping its state and version; one already held under its request id stands. */
export const withAdopted = (held: readonly StoredLinkTask[], adopted: readonly StoredLinkTask[]): StoredLinkTask[] => {
    const known = new Set(held.map((task) => task.requestId));
    return pruned([...held, ...adopted.filter((task) => !known.has(task.requestId))]);
};

/** A task filed to run whose first turn was never said: the daemon stopped between filing it and starting it. */
export const isUnstarted = (task: StoredLinkTask): boolean => task.state === "running" && task.task !== undefined;

// The lists one file keeps: `change` writes one origin's list anew, or nothing when that origin is gone.
interface TaskFile {
    readonly lists: () => Promise<readonly TaskList[]>;
    readonly change: (origin: OriginRef, edit: (tasks: readonly StoredLinkTask[]) => readonly StoredLinkTask[]) => Promise<void>;
}

// Files a task unless one of its request id is there already, which stands; answers the one on file.
const filedOnce = async (file: TaskFile, id: string, task: StoredLinkTask): Promise<StoredLinkTask | undefined> => {
    let added: StoredLinkTask | undefined;
    await file.change({ id }, (tasks) => {
        const earlier = tasks.find((candidate) => candidate.requestId === task.requestId);
        added = earlier ?? task;
        return earlier === undefined ? pruned([...tasks, task]) : tasks;
    });
    return added;
};

/** A task book over the lists one file keeps. */
export const taskBookOf = (file: TaskFile): TaskBook => ({
    task: async (originId, key) =>
        (await file.lists())
            .find((list) => list.id === originId)
            ?.tasks.find(
                (task) =>
                    (key.requestId !== undefined && task.requestId === key.requestId) || (key.conversationId !== undefined && task.conversationId === key.conversationId),
            ),
    addTask: ({ id }, task, now = Date.now()) => filedOnce(file, id, filedTask(task, now)),
    stopUnasked: ({ id }, { requestId, conversationId }, now = Date.now()) =>
        filedOnce(file, id, { requestId, conversationId, hops: 0, state: "stopped", unasked: true, version: 1, askedAt: now, updatedAt: now }),
    moveTask: async (originId, conversationId, move, now = Date.now(), when = () => true) => {
        let moved: StoredLinkTask | undefined;
        await file.change({ id: originId }, (tasks) =>
            tasks.map((task) => {
                if (task.conversationId !== conversationId || !when(task)) {
                    return task;
                }
                moved = movedTask(task, move, now);
                return moved;
            }),
        );
        if (moved !== undefined) {
            wakeLinkTaskStatus(conversationId);
        }
        return moved;
    },
    ownerOf: async (conversationId) => {
        for (const { id, tasks } of await file.lists()) {
            const task = tasks.find((candidate) => candidate.conversationId === conversationId);
            if (task !== undefined) {
                return { id, task };
            }
        }
        return undefined;
    },
    lists: file.lists,
});
