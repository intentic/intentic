import type { LinkTerms } from "@intentic/sandbox-contract/schemas/links";
import { z } from "zod";
import type { Caller } from "../auth/auth.js";
import { opt } from "../opt.js";
import { wakeLinkTaskStatus } from "./link-task-status-wait.js";

/* THE TASKS OTHER SANDBOXES HANDED THIS ONE, filed. Every way a task comes in keeps the same record and moves it by the
 * same rules, so a status reads the same whichever way it came: a contact's (contacts/contact-tasks-store.ts), an older
 * sandbox's link's (inbound-links.ts), and one an older sandbox routed here as one of its people (person-tasks-store.ts).
 * Each keeps one list per origin, the whole of what that origin's calls reach here, so none ever reaches another's task;
 * what differs between the three is only the file the lists are in. */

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
    // A link's as its owner wrote them, or a contact's `task` grant under the same names.
    readonly terms: LinkTerms;
    // A contact's (2026-11-27): its address, and its id here while it takes messages from this sandbox, which is where the
    // task's own conversation sends files back (contacts/task-of-turn.ts binds them to the task).
    readonly contact?: { readonly address: string; readonly replyTo?: string | undefined } | undefined;
    // The person it acts for, as this sandbox's roster admits them now: a person's own contact, or an older sandbox routing
    // as them. Absent, it is a program's work, under the terms alone.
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
    readonly forgetTask?: true;
}

// One origin's tasks. `label`: its name, for a book whose origins have no record of their own to read it from.
export interface TaskList {
    readonly id: string;
    readonly label?: string;
    readonly tasks: readonly StoredLinkTask[];
}

type OriginRef = Pick<TaskList, "id" | "label">;

export interface TaskBook {
    // The task this origin opened under that request id or conversation id; undefined for any other: its whole reach.
    readonly task: (originId: string, key: { readonly requestId?: string; readonly conversationId?: string }) => Promise<StoredLinkTask | undefined>;
    // Asked twice under one request id, the first ask stands and nothing is filed again. Undefined when the origin is gone.
    readonly addTask: (origin: OriginRef, task: NewLinkTask, now?: number) => Promise<StoredLinkTask | undefined>;
    readonly moveTask: (originId: string, conversationId: string, move: LinkTaskMove, now?: number) => Promise<StoredLinkTask | undefined>;
    // Tasks filed under another origin that became this one (upgrade/), whole: each keeps its state and version, and one
    // already filed here under its request id stands.
    readonly adopt: (originId: string, tasks: readonly StoredLinkTask[]) => Promise<void>;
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
        version: task.version + 1,
        updatedAt: now,
    };
};

/** An origin's tasks with another's added: what `adopt` files, and what a boot step moving a whole list writes. */
export const withAdopted = (held: readonly StoredLinkTask[], adopted: readonly StoredLinkTask[]): StoredLinkTask[] => {
    const known = new Set(held.map((task) => task.requestId));
    return pruned([...held, ...adopted.filter((task) => !known.has(task.requestId))]);
};

/** A task filed to run whose first turn was never said: the daemon stopped between filing it and starting it. */
export const isUnstarted = (task: StoredLinkTask): boolean => task.state === "running" && task.task !== undefined;

/** A task book over the lists one file keeps: `change` writes one origin's list anew, or nothing when that origin is gone. */
export const taskBookOf = (file: {
    readonly lists: () => Promise<readonly TaskList[]>;
    readonly change: (origin: OriginRef, edit: (tasks: readonly StoredLinkTask[]) => readonly StoredLinkTask[]) => Promise<void>;
}): TaskBook => ({
    task: async (originId, key) =>
        (await file.lists())
            .find((list) => list.id === originId)
            ?.tasks.find(
                (task) =>
                    (key.requestId !== undefined && task.requestId === key.requestId) || (key.conversationId !== undefined && task.conversationId === key.conversationId),
            ),
    addTask: async ({ id, label }, task, now = Date.now()) => {
        let added: StoredLinkTask | undefined;
        await file.change({ id, ...opt("label", label) }, (tasks) => {
            const earlier = tasks.find((candidate) => candidate.requestId === task.requestId);
            added = earlier ?? filedTask(task, now);
            return earlier === undefined ? pruned([...tasks, added]) : tasks;
        });
        return added;
    },
    moveTask: async (originId, conversationId, move, now = Date.now()) => {
        let moved: StoredLinkTask | undefined;
        await file.change({ id: originId }, (tasks) =>
            tasks.map((task) => {
                if (task.conversationId !== conversationId) {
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
    adopt: async (originId, tasks) => {
        if (tasks.length > 0) {
            await file.change({ id: originId }, (held) => withAdopted(held, tasks));
        }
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
