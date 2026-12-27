import { lstat, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { createBackoff, sleep } from "@intentic/base/async";
import { errorMessage, undefinedIfMissing } from "@intentic/base/errors";
import type { Logger } from "pino";
import type { CopyKind, Placed } from "../../kind.js";
import type { Inventory } from "../inventory.js";
import { itemWords } from "../item-words.js";
import { slots, type Slots } from "../slots.js";
import { CopyRefusal } from "../wire/asks.js";
import { bringItem, stagedAt, STREAMS, type Volume } from "./bring.js";
import { DiskFullError, type DiskRoom } from "./disk-room.js";
import type { JobStore } from "./job-store.js";
import { isEnded, type LiveItem, type LiveJob, placedIn } from "./live-job.js";
import { SourceSilentError } from "./link.js";

/* THE ITEMS OF A COPY, EACH TAKEN THROUGH: brought here by several at once, then put in place in the order of their kinds,
 * what others rest on first. That order is right for a kind and may be wrong for one item of it (an extension that needs a
 * connection), so one that could not be put in place is tried once more after the rest. An item's own trouble ends that item and nothing else. The source not answering ends none: all
 * of the copy waits for it together (`outage`) and goes on where it was. */

export interface RunDeps {
    readonly inventory: Inventory;
    readonly store: JobStore;
    readonly room: DiskRoom;
    // Shared by every copy here: the streams that fetch, and the place a kind puts one thing at a time.
    readonly streams: Slots;
    readonly placing: (kind: CopyKind) => Slots;
    readonly changed: () => void;
    readonly now: () => number;
    readonly logger: Pick<Logger, "info" | "warn">;
    readonly backoff?: { readonly floorMs: number; readonly capMs: number };
}

// How many items are packed and fetched side by side. More than one, since a hundred small ones each wait on a round trip.
const BRING_AT_ONCE = 4;
const PLACE_AT_ONCE = 4;
export const copyStreams = (): Slots => slots(STREAMS);

/** One kind's place: one item at a time for a kind that says so, a few otherwise. */
export const placingSlots = (): ((kind: CopyKind) => Slots) => {
    const byKind = new Map<string, Slots>();
    return (kind) => {
        const held = byKind.get(kind.kind) ?? slots(kind.oneAtATime === true ? 1 : PLACE_AT_ONCE);
        byKind.set(kind.kind, held);
        return held;
    };
};

const awayNote = (name: string): string => `${name} does not answer. The copy goes on by itself when it does.`;

// Waits until the source answers again, once for the whole job however many of its items found it silent.
const outageOf = (deps: RunDeps, job: LiveJob, why: SourceSilentError): Promise<void> => {
    job.outage ??= (async () => {
        const { signal } = job.ending;
        const backoff = createBackoff({ floorMs: 1000, capMs: 60_000, stableMs: 0, ...deps.backoff });
        deps.logger.info({ job: job.id, why: why.message }, "copies: the other sandbox does not answer, waiting");
        try {
            for (let tries = 1; ; tries += 1) {
                await sleep(backoff.next(), { signal });
                signal.throwIfAborted();
                try {
                    // An ask that changes nothing over there: any answer is an answer.
                    for await (const _ of job.link.lines({ ask: "release", pack: "-" }, signal)) {
                        // heard.
                    }
                    return;
                } catch (error) {
                    signal.throwIfAborted();
                    if (!(error instanceof SourceSilentError)) {
                        // It answers, and says no: each item hears it for itself.
                        return;
                    }
                }
                // A blink is not worth a word.
                if (tries === 1) {
                    job.stored.phase = "paused";
                    job.stored.note = awayNote(job.stored.from.name).slice(0, 300);
                    job.stored.updatedAt = deps.now();
                    await job.save();
                    deps.changed();
                }
            }
        } finally {
            job.outage = undefined;
            if (job.stored.phase === "paused" && !signal.aborted) {
                job.stored.phase = "running";
                delete job.stored.note;
                job.stored.updatedAt = deps.now();
                void job.save();
                deps.changed();
            }
        }
    })();
    return job.outage;
};

const moved = (deps: RunDeps, job: LiveJob, item: LiveItem, change: Partial<LiveItem["stored"]>): void => {
    Object.assign(item.stored, change);
    job.stored.updatedAt = deps.now();
    deps.changed();
};

const bring = async (deps: RunDeps, job: LiveJob, n: number, item: LiveItem): Promise<void> => {
    const { signal } = job.ending;
    for (;;) {
        signal.throwIfAborted();
        if (job.refused !== undefined) {
            throw new CopyRefusal(job.refused, "failed");
        }
        try {
            await job.outage;
            moved(deps, job, item, { phase: "copying" });
            const brought = await bringItem(
                { link: job.link, streams: deps.streams, room: deps.room },
                {
                    job: job.id,
                    id: item.stored.id,
                    folder: (volume) => deps.store.folder(job.id, n, volume),
                    signal,
                    onProgress: (progress) => {
                        item.progress = progress;
                        item.stored.bytes = progress.total;
                        deps.changed();
                    },
                },
            );
            await deps.store.note(job.id, n, "document", brought.document);
            moved(deps, job, item, { staged: true, trees: [...brought.trees] });
            if (brought.trees.length > 0) {
                // On the disk before anything is moved out of the stage: a run after a crash then puts in place what is
                // here rather than fetching it over what already went in.
                await job.save();
            }
            return;
        } catch (error) {
            signal.throwIfAborted();
            if (error instanceof SourceSilentError) {
                await outageOf(deps, job, error);
                continue;
            }
            if (error instanceof CopyRefusal && error.code === "refused") {
                job.refused = error.message;
            }
            throw error;
        }
    }
};

const place = async (deps: RunDeps, job: LiveJob, n: number, item: LiveItem, kind: CopyKind): Promise<Placed> => {
    const document = await deps.store.readNote(job.id, n, "document");
    const staged = new Map<string, string>();
    for (const { name, onto } of item.stored.trees ?? []) {
        const at = stagedAt(deps.store.folder(job.id, n, onto), name);
        if ((await lstat(at).catch(undefinedIfMissing)) !== undefined) {
            staged.set(name, at);
        }
    }
    return await kind.place({
        id: item.stored.id,
        document,
        tree: (name) => staged.get(name),
        credentials: job.stored.credentials,
        replaces: item.stored.replaces === true,
        buildSteps: item.stored.buildSteps === true,
        keep: async (volume: Volume) => {
            const at = join(deps.store.folder(job.id, n, volume), "keep");
            await mkdir(at, { recursive: true, mode: 0o700 });
            return at;
        },
        say: ({ detail, progress }) => {
            item.detail = detail ?? item.detail;
            item.progress = progress ?? item.progress;
            deps.changed();
        },
        signal: job.ending.signal,
    });
};

const ended = async (
    deps: RunDeps,
    job: LiveJob,
    n: number,
    item: LiveItem,
    change: Partial<LiveItem["stored"]>,
    dropStage: boolean,
): Promise<void> => {
    item.detail = undefined;
    moved(deps, job, item, change);
    // Written first: a stage taken away under an item the disk still calls staged would leave nothing to put in place.
    await job.save();
    if (dropStage) {
        await deps.store.dropStage(job.id, n);
    }
};

// The items of the kinds before one, by kind, each done when all of its items ended.
type Before = ReadonlyMap<string, Promise<void>>;

const runItem = async (deps: RunDeps, job: LiveJob, n: number, bringing: Slots, turn: Promise<void>, before: Before): Promise<void> => {
    const item = job.items[n];
    if (item === undefined) {
        return;
    }
    const { signal } = job.ending;
    let placing = false;
    try {
        const kind = deps.inventory.kindOf(item.stored.id);
        if (kind === undefined) {
            throw new CopyRefusal("This sandbox does not know this kind of thing.", "failed");
        }
        if (item.stored.staged !== true) {
            await bringing.run(async () => await bring(deps, job, n, item), signal);
        }
        // Here, and not its turn yet.
        moved(deps, job, item, { phase: "waiting" });
        await turn;
        const after = (await kind.after?.(item.stored.id, await deps.store.readNote(job.id, n, "document"))) ?? [];
        await Promise.all(after.map(async (name) => await before.get(name)));
        const placed = await deps.placing(kind).run(async () => {
            item.detail = undefined;
            moved(deps, job, item, { phase: "setting-up" });
            placing = true;
            return await place(deps, job, n, item, kind);
        }, signal);
        delete item.stored.error;
        if (placed.undo !== undefined) {
            await deps.store.note(job.id, n, "undo", placed.undo);
        }
        if (kind.settle !== undefined) {
            job.stored.unsettled = [...new Set([...(job.stored.unsettled ?? []), kind.kind])];
        }
        const order = placedIn(job) + 1;
        const fields = { phase: "done" as const, undoable: placed.undo !== undefined && kind.undo !== undefined, order };
        await ended(
            deps,
            job,
            n,
            item,
            { ...fields, ...(placed.next === undefined ? {} : { next: placed.next }), ...(placed.app === undefined ? {} : { app: placed.app }) },
            true,
        );
    } catch (error) {
        if (signal.aborted) {
            if (job.cancelling) {
                await ended(deps, job, n, item, { phase: "cancelled", staged: false }, true);
            }
            // On the way out of this process it stays as the disk has it, for the next one.
            return;
        }
        deps.logger.warn({ err: error, job: job.id, item: item.stored.id }, "copies: an item did not make it");
        // What a full disk holds of it is given back; anything else stays for the next try.
        const full = error instanceof DiskFullError;
        const words = itemWords(error, "here");
        if (placing && !full && item.stored.again === undefined) {
            item.progress = undefined;
            item.detail = "Tried again after the others";
            moved(deps, job, item, { phase: "waiting", error: words, again: placedIn(job) });
            await job.save();
            return;
        }
        await ended(deps, job, n, item, { phase: "failed", error: words, ...(full ? { staged: false } : {}) }, full);
    }
};

/** What the kinds of a job share, brought in step once their items went in or out. */
export const settleKind = async (deps: RunDeps, job: LiveJob, name: string): Promise<void> => {
    if (job.stored.unsettled?.includes(name) !== true) {
        return;
    }
    const kind = deps.inventory.kindOf(`${name}:`);
    try {
        await (kind === undefined ? undefined : deps.placing(kind).run(async () => await kind.settle?.()));
    } catch (error) {
        deps.logger.warn({ err: error, job: job.id, kind: name }, "copies: settling a kind failed");
        job.stored.note = errorMessage(error).slice(0, 300);
    }
    job.stored.unsettled = job.stored.unsettled.filter((held) => held !== name);
    await job.save();
};

/** Takes the named items through, and answers once each of them ended. */
export const runItems = async (deps: RunDeps, job: LiveJob, numbers: readonly number[]): Promise<void> => {
    const waits = (n: number): boolean => job.items[n]?.stored.again !== undefined;
    await inOrder(
        deps,
        job,
        numbers.filter((n) => !waits(n)),
    );
    const again: number[] = [];
    for (const n of numbers.filter(waits)) {
        const item = job.items[n];
        if (item === undefined || isEnded(item)) {
            continue;
        }
        if (job.ending.signal.aborted || placedIn(job) > (item.stored.again ?? 0)) {
            again.push(n);
        } else {
            // Nothing went in since, so nothing would be different.
            await ended(deps, job, n, item, { phase: "failed" }, false);
        }
    }
    await inOrder(deps, job, again);
};

const inOrder = async (deps: RunDeps, job: LiveJob, numbers: readonly number[]): Promise<void> => {
    const bringing = slots(BRING_AT_ONCE);
    const byRank = new Map<number, number[]>();
    for (const n of numbers) {
        const item = job.items[n];
        if (item !== undefined && !isEnded(item)) {
            const rank = deps.inventory.rankOf(item.stored.id);
            byRank.set(rank, [...(byRank.get(rank) ?? []), n]);
        }
    }
    let before: Promise<void> = Promise.resolve();
    const groups = new Map<string, Promise<void>>();
    for (const [, group] of [...byRank].toSorted(([a], [b]) => a - b)) {
        const kind = deps.inventory.kindOf(job.items[group[0] ?? 0]?.stored.id ?? "");
        const turn = kind?.independent === true ? Promise.resolve() : before;
        // As it stands now: a kind waits for those before it alone, so none waits for one that waits for it.
        const earlier = new Map(groups);
        const all = Promise.all(group.map(async (n) => runItem(deps, job, n, bringing, turn, earlier))).then(async () => {
            if (kind !== undefined && !(job.ending.signal.aborted && !job.cancelling)) {
                await settleKind(deps, job, kind.kind);
            }
        });
        groups.set(kind?.kind ?? "", all);
        if (kind?.independent !== true) {
            before = Promise.all([before, all]).then(() => undefined);
        }
    }
    await Promise.all(groups.values());
};
