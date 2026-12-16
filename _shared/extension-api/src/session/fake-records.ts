import { errorMessage } from "@intentic/base/errors";
import type { OperationFailure, OperationNotice, OperationOptions } from "./operations.js";

// THE SANDBOX'S RECORD OF LONG WORK, AS A SUITE STANDS FOR IT (`fakeRecords`, 2.77.0). One store shared by every
// `fakeSessionApi({ records })` made over it, so a second session is a reloaded page or another computer. A run whose
// options ask for a record (`record`) claims its key here as it starts, reports its progress and lines as it goes and
// settles the record with its end; every other session over the store is handed the run as running, and its end. A
// claim never lapses by itself: `lapse` is its window going quiet for its lease, and lets the record go as abandoned.
// `serve` (2.79.0) is the sandbox serving the request a task named its record on (`report.undertaking`): the record
// holds while it runs, whatever its window does, and settles as it ends.

export type FakeRecordState = "running" | "done" | "failed" | "abandoned";

/** What a record carries: plain JSON. */
export type FakeJson = string | number | boolean | null | readonly FakeJson[] | { readonly [key: string]: FakeJson };

/** One record as the sandbox holds it, under the extension's own key. */
export interface FakeRecord {
    readonly key: string;
    // Which claim of the key this is: a key started again is a new record.
    readonly id: number;
    readonly what: string;
    readonly tag: string | undefined;
    readonly state: FakeRecordState;
    readonly progress: FakeJson | undefined;
    readonly lines: readonly string[];
    readonly value: FakeJson | undefined;
    readonly failure: OperationNotice | undefined;
    readonly startedAt: number;
    readonly expectedMs: number | undefined;
    readonly leaseMs: number | undefined;
    // Who claimed it (`fakeSessionApi({ actor })`): a session hands over another's run quietly, its own with a receipt.
    readonly actor: string;
    // The sentence a refusal the sandbox settles it with reads as (2.79.0): `record.failed`, the run's `failed`
    // sentence, or its `what`.
    readonly failed: string;
    // A request naming it is being served (2.79.0): it holds with no lease, so `lapse` leaves it running.
    readonly served: boolean;
}

/** The store a suite reads and drives. */
export interface FakeRecords {
    // The record under `key`, running or settled; undefined where none was ever claimed.
    readonly at: (key: string) => FakeRecord | undefined;
    // The claim of `key` lapses, as a lease nobody renews runs out: the record is let go as abandoned. A record a request
    // holds (`serve`) does not lapse.
    readonly lapse: (key: string) => void;
    // The sandbox serving a request a task named its record on (`report.undertaking`, 2.79.0), whose work is `work`: the
    // record holds while it runs and settles with its answer, or with its refusal (the record's `failed` sentence, the
    // error's message the detail where it says more), as the daemon does for a route that serves records. Naming no
    // running record, `work` runs as any other request.
    readonly serve: <T>(undertaking: string | undefined, work: Promise<T>) => Promise<T>;
}

/** A session's hold on the record it claimed while its task runs. Silent once the record is no longer its own. */
export interface RecordClaim {
    // The lease the claim was answered with, which the task names its request with (`report.undertaking`).
    readonly undertaking: string;
    readonly line: (text: string) => void;
    readonly progress: <P>(value: P) => void;
    readonly settle: <T>(outcome: { readonly state: "done"; readonly value: T } | { readonly state: "failed"; readonly failure: OperationFailure }) => void;
}

// What a session over the store reaches (fake-session.ts), beside what a suite does.
interface RecordStore {
    readonly claim: <T, F extends OperationFailure, P>(key: string, options: OperationOptions<T, F, P>, actor: string) => RecordClaim | undefined;
    readonly running: () => readonly FakeRecord[];
    // Hears every record claimed or moved, until the answer is called.
    readonly listen: (heard: (record: FakeRecord) => void) => () => void;
}

/** The notice a run handed over from a record ends with, as the host words it: its starter's own, or its going quiet. */
export class RecordEnded extends Error {
    constructor(readonly notice: OperationNotice) {
        super(notice.title);
        this.name = `RecordEnded`;
    }
}
export const endedNotice = (record: FakeRecord): OperationNotice =>
    record.failure ?? { title: record.what, detail: `No word came from where it was started, so how it ended is not known.` };

// What a record carries travels as JSON, as the host sends it: what cannot travel, travels as nothing.
const jsonOf = <V>(value: V): FakeJson | undefined => {
    try {
        const text = JSON.stringify(value);
        // SAFETY: what JSON.parse reads back from JSON.stringify is JSON.
        return text === undefined ? undefined : (JSON.parse(text) as FakeJson);
        // allow(silent-catch): a value with a cycle or a BigInt in it is not carried, as the host does not carry it
    } catch {
        return undefined;
    }
};
const noticeOf = (failure: OperationFailure): OperationNotice => (`notice` in failure ? failure.notice : failure);
/** Whether a run fails with a sentence of its own, rather than a function of the error. */
export const sentence = <T, F extends OperationFailure, P>(failed: OperationOptions<T, F, P>[`failed`]): failed is OperationNotice extends F ? string : never =>
    typeof failed === `string`;
// The lease a claim is answered with, by which a request names its record.
const leaseOf = (id: number): string => `fake-lease-${id}`;

const stores = new WeakMap<FakeRecords, RecordStore>();

// The sandbox serving a request named on a record in `held` (`FakeRecords.serve`), moving it through `change`.
const serving =
    (held: ReadonlyMap<string, FakeRecord>, change: (key: string, patch: Partial<FakeRecord>) => void): FakeRecords[`serve`] =>
    async (undertaking, work) => {
        const record = [...held.values()].find((one) => one.state === `running` && leaseOf(one.id) === undertaking);
        if (record === undefined) {
            return await work;
        }
        const { key, id } = record;
        change(key, { served: true });
        // Its first end settles it; a record its window already settled, or one claimed again, stays as it is.
        const end = (patch: Partial<FakeRecord>): void => {
            const now = held.get(key);
            if (now?.id === id && now.state === `running`) {
                change(key, patch);
            }
        };
        try {
            const value = await work;
            end({ state: `done`, value: jsonOf(value) });
            return value;
        } catch (error) {
            const message = errorMessage(error);
            end({ state: `failed`, failure: message === `` || message === record.failed ? { title: record.failed } : { title: record.failed, detail: message } });
            throw error;
        }
    };

/** A sandbox's record store for one suite: hand it to every `fakeSessionApi({ records })` that stands for a window. */
export const fakeRecords = (): FakeRecords => {
    const held = new Map<string, FakeRecord>();
    const listeners = new Set<(record: FakeRecord) => void>();
    let made = 0;
    const change = (key: string, patch: Partial<FakeRecord>): void => {
        const now = held.get(key);
        if (now === undefined) {
            return;
        }
        const moved = { ...now, ...patch };
        held.set(key, moved);
        for (const heard of listeners) {
            heard(moved);
        }
    };
    const store: RecordStore = {
        claim: (key, options, actor) => {
            if (held.get(key)?.state === `running`) {
                return undefined;
            }
            made += 1;
            const id = made;
            held.set(key, {
                key,
                id,
                what: options.what,
                tag: options.tag,
                state: `running`,
                progress: jsonOf(options.progress),
                lines: [],
                value: undefined,
                failure: undefined,
                startedAt: Date.now(),
                expectedMs: options.expectedMs,
                leaseMs: options.record?.leaseMs,
                actor,
                failed: options.record?.failed ?? (sentence(options.failed) ? options.failed : options.what),
                served: false,
            });
            change(key, {});
            const mine = (): FakeRecord | undefined => {
                const now = held.get(key);
                return now?.id === id && now.state === `running` ? now : undefined;
            };
            return {
                undertaking: leaseOf(id),
                line: (text) => {
                    const now = mine();
                    if (now !== undefined) {
                        change(key, { lines: [...now.lines, text] });
                    }
                },
                progress: (value) => {
                    if (mine() !== undefined) {
                        change(key, { progress: jsonOf(value) });
                    }
                },
                // While a request naming the record is served, its end settles it, not the page's.
                settle: (outcome) => {
                    if (mine()?.served === false) {
                        change(key, outcome.state === `done` ? { state: `done`, value: jsonOf(outcome.value) } : { state: `failed`, failure: noticeOf(outcome.failure) });
                    }
                },
            };
        },
        running: () => [...held.values()].filter((record) => record.state === `running`),
        listen: (heard) => {
            listeners.add(heard);
            return () => listeners.delete(heard);
        },
    };
    const face: FakeRecords = {
        at: (key) => held.get(key),
        lapse: (key) => {
            const record = held.get(key);
            if (record?.state === `running` && !record.served) {
                change(key, { state: `abandoned` });
            }
        },
        serve: serving(held, change),
    };
    stores.set(face, store);
    return face;
};

/** The store behind `records`, for the sessions made over it. */
export const recordStoreOf = (records: FakeRecords): RecordStore | undefined => stores.get(records);
