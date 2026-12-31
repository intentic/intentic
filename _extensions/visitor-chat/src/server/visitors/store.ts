import { createHash } from "node:crypto";
import { readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import type { ExtensionServerApi, ServerDocument } from "@intentic/extension-api";
import { VISITORS_DIR } from "../../wire.js";
import type { FilesStore } from "../files/files.js";
import { outboxKeyOf } from "../outbox.js";
import { type VisitorThread, VisitorThreadSchema } from "./thread.js";

/* EVERY VISITOR'S CONVERSATION, one file each under `.intentic/records/visitor-chats/`: a message rewrites its own thread and
   not two thousand, and each write tells an open Contacts page to read again (the manifest's `contributes.files`). This
   backend is their one writer; what the gateway takes for a visitor reaches them through the outbox (outbox.ts). */

// How long a conversation nobody wrote in is kept, and how many at once; past it the least recently spoken go first.
const KEPT_MS = 90 * 24 * 60 * 60 * 1000;
const THREADS_MAX = 2_000;
// Files opened at once as they are all read.
const READ_AT_ONCE = 32;

export interface VisitorsStore {
    readonly get: (id: string) => Promise<VisitorThread | undefined>;
    readonly list: () => Promise<readonly (readonly [id: string, thread: VisitorThread])[]>;
    /** Read-change-write of one thread, one change at a time; `undefined` from `change` leaves it as it is. */
    readonly change: (id: string, change: (thread: VisitorThread | undefined) => VisitorThread | undefined) => Promise<VisitorThread | undefined>;
    readonly remove: (id: string) => Promise<void>;
}

/** The id a thread is known by everywhere: what the outbox and the daemon's notices call it too. */
const threadIdOf = (thread: Pick<VisitorThread, `chat` | `conversation`>): string => outboxKeyOf(thread.chat, thread.conversation);

// A visitor names their own conversation, so its file is named by a hash of it.
const fileOf = (id: string): string => `${createHash(`sha256`).update(id).digest(`hex`).slice(0, 40)}.json`;

export const visitorsStore = (api: Pick<ExtensionServerApi, `workspace` | `workspaceRoot` | `log`>, files: Pick<FilesStore, `removeAll`>, now: () => number): VisitorsStore => {
    const dir = join(api.workspaceRoot, VISITORS_DIR);
    const documentOf = (file: string): ServerDocument<VisitorThread | undefined> =>
        api.workspace.document<VisitorThread | undefined>(`${VISITORS_DIR}/${file}`, { parse: (raw) => VisitorThreadSchema.safeParse(raw).data, fallback: () => undefined });
    const documents = new Map<string, ServerDocument<VisitorThread | undefined>>();
    const documentFor = (id: string): ServerDocument<VisitorThread | undefined> => {
        const held = documents.get(id) ?? documentOf(fileOf(id));
        documents.set(id, held);
        return held;
    };

    const threads = new Map<string, VisitorThread>();
    const read = async (): Promise<void> => {
        // no visitor has written yet
        const names = (await readdir(dir).catch((): string[] => [])).filter((name) => name.endsWith(`.json`));
        for (let at = 0; at < names.length; at += READ_AT_ONCE) {
            const some = await Promise.all(names.slice(at, at + READ_AT_ONCE).map((file) => documentOf(file).read()));
            for (const thread of some) {
                if (thread !== undefined) {
                    threads.set(threadIdOf(thread), thread);
                }
            }
        }
        await prune();
    };

    const drop = async (id: string): Promise<void> => {
        threads.delete(id);
        documents.delete(id);
        await rm(join(dir, fileOf(id)), { force: true });
        await files.removeAll(id);
    };
    const prune = async (): Promise<void> => {
        const past = [...threads].filter(([, thread]) => now() - thread.lastAt > KEPT_MS);
        const rest = [...threads].filter(([, thread]) => now() - thread.lastAt <= KEPT_MS);
        const over = rest.length <= THREADS_MAX ? [] : rest.toSorted(([, a], [, b]) => a.lastAt - b.lastAt).slice(0, rest.length - THREADS_MAX);
        for (const [id] of [...past, ...over]) {
            await drop(id).catch((error: Error) => api.log(`a visitor's conversation past its time could not be removed: ${error.message}`));
        }
    };
    const ready = read();
    // said where it is used: every door below waits for it
    ready.catch(() => undefined);

    return {
        get: async (id) => {
            await ready;
            return threads.get(id);
        },
        list: async () => {
            await ready;
            return [...threads];
        },
        change: async (id, change) => {
            await ready;
            const before = threads.has(id);
            // The file's own value, never the map's: a write that failed must not be built on.
            const written = await documentFor(id).update((current) => change(current) ?? current);
            if (written !== undefined) {
                threads.set(id, written);
            }
            if (!before) {
                await prune();
            }
            return written;
        },
        remove: async (id) => {
            await ready;
            await drop(id);
        },
    };
};
