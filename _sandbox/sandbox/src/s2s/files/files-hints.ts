import { serialLock } from "@intentic/base/async";
import { pathInsideFolder } from "@intentic/sandbox-contract/policy/fence-paths";
import type { Logger } from "pino";
import { areasDocument } from "../../areas/areas-store.js";
import type { ContactRow, ContactsStore } from "../contacts/contacts-store.js";
import type { S2sOutbox } from "../messages/outbox.js";

/* TELLING CONTACTS THE SHARED FILES MOVED (2026-12-14), the sharing side: whenever something changed under a folder a
 * contact's `files` grant names, that contact is sent `files.changed`, which carries nothing but the news, so its mirror
 * asks again (`files.list`) and catches up. At most one waits in the outbox per contact: a burst of changes while one is
 * on its way is covered by it, since the contact lists after it arrives, and so after every change made before it went.
 * Sent through the outbox like any envelope, so a contact asleep hears it when it wakes, or catches up by itself at boot.
 *
 * What counts as a change: a batch of paths from the workspace watcher touching a shared folder (a path inside it, or a
 * folder above it that moved), or an unnamed one (a batch too large to list); and what can change a contact's reach
 * without touching a file: the areas file, or a person's access here (`access.revoked`, for that person's contacts). */

// What moves every contact's reach at once: an area's folders.
const AREAS_FILE = areasDocument.path;

const touches = (row: ContactRow, paths: readonly string[] | undefined): boolean => {
    const folders = row.grants.files?.folders ?? [];
    return paths === undefined || paths.some((path) => folders.some((folder) => pathInsideFolder(folder, path) || pathInsideFolder(path, folder)));
};

// The least time between two notices to one contact: a writer busy in a shared folder costs that contact at most one
// notice in this, never a flood against its per-minute limit (S2S_PER_MINUTE.message), which its messages share.
export const HINT_GAP_MS = 10_000;

export interface FilesHintsDeps {
    readonly contacts: Pick<ContactsStore, "list">;
    readonly outbox: Pick<S2sOutbox, "enqueue" | "list">;
    readonly logger: Pick<Logger, "warn">;
    readonly now?: () => number;
}

export interface FilesHints {
    // A watcher batch: root-relative paths, or empty for one too large to name them.
    readonly changed: (paths: readonly string[]) => Promise<void>;
    // A person's access here changed: their own contacts may reach less (or more) now.
    readonly personChanged: (email: string) => Promise<void>;
    // Drops the notices held back for the gap.
    readonly stop: () => void;
}

export const createFilesHints = (deps: FilesHintsDeps): FilesHints => {
    const now = deps.now ?? Date.now;
    // One at a time, so two batches never both find no notice waiting and both send one.
    const sending = serialLock();
    const sentAt = new Map<string, number>();
    // A notice held back until the gap since the last one passes: it goes then, to the contact's grant as it stands then.
    const held = new Map<string, NodeJS.Timeout>();
    const send = async (row: ContactRow): Promise<void> => {
        const sent = await deps.outbox.enqueue({ contact: row, payload: { kind: "files.changed" } });
        if ("refused" in sent) {
            deps.logger.warn({ contact: row.id, reason: sent.refused }, "contact: could not tell a contact its shared files moved");
            return;
        }
        sentAt.set(row.id, now());
    };
    const tell = (concerned: (row: ContactRow) => boolean): Promise<void> =>
        sending(async () => {
            const rows = (await deps.contacts.list()).filter((row) => row.state === "accepted" && row.grants.files !== undefined && concerned(row));
            if (rows.length === 0) {
                return;
            }
            const waiting = new Set(
                (await deps.outbox.list()).filter((entry) => entry.state === "waiting" && entry.payload.kind === "files.changed").map((entry) => entry.contact),
            );
            for (const row of rows.filter((one) => !waiting.has(one.id) && !held.has(one.id))) {
                const wait = (sentAt.get(row.id) ?? Number.NEGATIVE_INFINITY) + HINT_GAP_MS - now();
                if (wait <= 0) {
                    await send(row);
                    continue;
                }
                const timer = setTimeout(() => {
                    held.delete(row.id);
                    void tell((one) => one.id === row.id).catch((error: Error) => deps.logger.warn({ contact: row.id, err: error }, "contact: telling a contact its shared files moved failed"));
                }, wait);
                timer.unref();
                held.set(row.id, timer);
            }
        });
    return {
        changed: async (paths) => {
            const named = paths.length === 0 || paths.includes(AREAS_FILE) ? undefined : paths;
            await tell((row) => touches(row, named));
        },
        personChanged: async (email) => {
            const wanted = email.toLowerCase();
            await tell((row) => row.scope.kind === "person" && row.scope.person.toLowerCase() === wanted);
        },
        stop: () => {
            for (const timer of held.values()) {
                clearTimeout(timer);
            }
            held.clear();
        },
    };
};
