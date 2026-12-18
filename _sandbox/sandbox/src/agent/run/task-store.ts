import { readdir, realpath } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { undefinedIfMissing } from "@intentic/base/errors";
import { readRegularFile } from "../../store/plain-files/regular-file.js";

// The CLI's own record of a session's checklist, read back on resume: task-checklist.ts's fold starts empty each turn,
// so an update naming last turn's task would be dropped silently. Read before the CLI starts to seed the fold with
// those ids; an unparseable file or missing directory contributes nothing.

const TASK_FILE = /^\d+\.json$/;

// What a task file says that the checklist can use, verbatim off 2.1.x: `id` is a decimal string, `subject` is what
// TaskList prints, `status` is the reducer's vocabulary. Everything else is dropped.
const StoredTaskSchema = z.object({
    id: z.union([z.string().regex(/^\d+$/), z.number().int().nonnegative()]).transform(String),
    subject: z.string().min(1),
    status: z.enum(["pending", "in_progress", "completed"]),
    activeForm: z.string().min(1).optional(),
});
export type StoredTask = z.infer<typeof StoredTaskSchema>;

// The seed a turn carries into its stream: the rows, and the session read for, so the fold adopts them only once the
// stream confirms it is that session.
export interface ChecklistSeed {
    readonly sessionId: string;
    readonly tasks: readonly StoredTask[];
}

// A session id is the store directory's name, the CLI's own UUID; anything else is refused rather than joined.
const SESSION_ID = /^[\w-]+$/;

// `store` is the conversation's own session store (sessions/session-store.ts), not a workspace path: a fenced
// conversation's is outside the workspace entirely.
export const taskStoreDir = (store: string, sessionId: string): string => join(store, "tasks", sessionId);

// A task file as read where the store really is: a fenced or jailed turn writes its own store, so a link there (the
// tasks folder, or a task file) could point the daemon at another conversation's list, which the checklist and the
// next turn's prompt would then carry. Each file is opened without following a link at its name and kept only when the
// opened file really is inside the store (regular-file.ts), asked of the descriptor rather than the name.
const readTask = async (dir: string, name: string, store: string): Promise<StoredTask | undefined> => {
    try {
        const read = await readRegularFile(join(dir, name), { follow: false, roots: [store] });
        const parsed = read === undefined ? undefined : StoredTaskSchema.safeParse(JSON.parse(read.bytes.toString("utf8")));
        return parsed?.success === true ? parsed.data : undefined;
    } catch {
        return undefined;
    }
};

// Every task the session kept in `store`, in id order, the order the CLI lists them and the agent made them. A file
// that can't be read, doesn't parse or lies outside the store is left out rather than failing the read.
export const readTaskStore = async (store: string, sessionId: string): Promise<StoredTask[]> => {
    if (!SESSION_ID.test(sessionId)) {
        return [];
    }
    const real = await realpath(store).catch(undefinedIfMissing);
    if (real === undefined) {
        return [];
    }
    const dir = taskStoreDir(real, sessionId);
    const names = await readdir(dir).catch(() => [] as string[]);
    const tasks = await Promise.all(names.filter((name) => TASK_FILE.test(name)).map((name) => readTask(dir, name, real)));
    return tasks.filter((task): task is StoredTask => task !== undefined).toSorted((a, b) => Number(a.id) - Number(b.id));
};

// The seed for a turn, or nothing: a first turn has no session to read, a hand-built request has no store to read it
// from, and a session that kept no list seeds nothing.
export const checklistSeedOf = async (turn: { readonly sessionId?: string; readonly sessionStore?: string }): Promise<ChecklistSeed | undefined> => {
    if (turn.sessionId === undefined || turn.sessionStore === undefined) {
        return undefined;
    }
    const tasks = await readTaskStore(turn.sessionStore, turn.sessionId);
    return tasks.length === 0 ? undefined : { sessionId: turn.sessionId, tasks };
};
