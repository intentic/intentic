import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { type ActivityEvent, ActivityEventSchema } from "@intentic/sandbox-contract/schemas/activity";
import type { DomainEvents } from "../seams/domain-events.js";
import { publishRuntimeChange } from "../seams/runtime-feed.js";
import { defineDocument } from "../store/evolution/documents.js";
import { openLedger } from "../store/open-document.js";

// The activity log (historyRoot/activity.jsonl): append-only JSONL, written by the daemon, kept outside /work. That
// keeps it out of the workspace, not out of an unfenced agent's reach (it runs as root and can write /history); the
// hash-chained audit trail and its forwarded copy (audit/) are the record to trust. Being its writer, the daemon reads
// it once and keeps it in step with its own appends; a list is then a filter, not a parse of every line.

// One event per line. A document so a change to an event's shape ships with its conversion and the shape check sees it;
// `boot: false` since it is JSON Lines, converted line by line on every read.
export const activityLogDocument = defineDocument({
    root: "history",
    path: "activity.jsonl",
    portability: "carry",
    schema: ActivityEventSchema,
    granularity: "entries",
    boot: false,
});

// Pruned to the newest KEEP_LINES once the file passes MAX_BYTES, and by age by the retention sweep.
const MAX_BYTES = 5_000_000;
const KEEP_LINES = 2_000;

export interface ActivityStore {
    // Fills id + at; the ledger serializes appends, so a prune never interleaves with one.
    readonly append: (event: Omit<ActivityEvent, "id" | "at">) => Promise<void>;
    // Newest first; `before` is an exclusive `at` cursor. `shows` narrows it to what one reader may see, applied before
    // the limit so a narrowed page is still a full one.
    readonly list: (query: {
        provider?: string | undefined;
        before?: number | undefined;
        limit: number;
        shows?: ((event: ActivityEvent) => boolean) | undefined;
    }) => Promise<ActivityEvent[]>;
    // Deletes every entry from before an instant (epoch ms); answers how many went.
    readonly expire: (before: number) => Promise<number>;
    // Conversations deleted for good: their entries stay, saying what happened and when, without the words they carried.
    readonly forget: (conversationIds: readonly string[]) => Promise<void>;
}

// An entry without anything a person or an agent wrote: `extra` is the source's own (attachments, a transcript's path).
const wordless = ({ title: _title, content: _content, extra: _extra, ...rest }: ActivityEvent): ActivityEvent => rest;

export const fileActivityStore = (path: string): ActivityStore => {
    // Strictly monotonic `at`; equal ms-resolution stamps would break newest-first order and the `before` cursor.
    let lastAt = 0;
    // Only an absent log is empty; a torn line (crash mid-append) loses one event, never the log.
    const ledger = openLedger(activityLogDocument, path, { cap: { overBytes: MAX_BYTES, keepLines: KEEP_LINES } });
    // The log as the file holds it, in append order; read on first use, then extended by each append.
    let held: Promise<ActivityEvent[]> | undefined;
    const log = (): Promise<ActivityEvent[]> => {
        held ??= ledger.read();
        return held;
    };
    const rewrite = async (change: (event: ActivityEvent) => ActivityEvent | undefined): Promise<number> => {
        const events = await log();
        const changed = await ledger.rewrite(change);
        if (changed > 0) {
            // In place, since an append under way extends this same array.
            events.splice(0, events.length, ...events.flatMap((event) => change(event) ?? []));
            publishRuntimeChange("activity");
        }
        return changed;
    };
    return {
        append: async (event) => {
            // Read before the first append, so the held log never counts the line it is about to be extended by.
            const events = await log();
            lastAt = Math.max(Date.now(), lastAt + 1);
            const record: ActivityEvent = { id: randomUUID(), at: lastAt, ...event };
            const { pruned } = await ledger.append(record);
            events.push(record);
            if (pruned) {
                events.splice(0, Math.max(0, events.length - KEEP_LINES));
            }
            publishRuntimeChange("activity");
        },
        list: async (query) =>
            (await log())
                .filter(
                    (event) =>
                        (query.provider === undefined || event.provider === query.provider) &&
                        (query.before === undefined || event.at < query.before) &&
                        (query.shows === undefined || query.shows(event)),
                )
                .toSorted((a, b) => b.at - a.at)
                .slice(0, query.limit),
        expire: (before) => rewrite((event) => (event.at < before ? undefined : event)),
        forget: async (conversationIds) => {
            const gone = new Set(conversationIds);
            const wordy = (event: ActivityEvent): boolean => event.title !== undefined || event.content !== undefined || event.extra !== undefined;
            await rewrite((event) => (event.conversationId !== undefined && gone.has(event.conversationId) && wordy(event) ? wordless(event) : event));
        },
    };
};

/** The daemon's record under its history root, which forgets the words of a conversation deleted for good. */
export const openActivity = (historyRoot: string, events: Pick<DomainEvents, "subscribe">): ActivityStore => {
    const activity = fileActivityStore(join(historyRoot, activityLogDocument.path));
    events.subscribe("conversations.forgotten", ({ ids }) => activity.forget(ids));
    return activity;
};
