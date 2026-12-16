import { errorMessage } from "@intentic/base/errors";
import { computed, effectScope, type MaybeRefOrGetter, onScopeDispose, shallowReactive, toValue, watch } from "vue";
import type { IntenticApi } from "../api.js";
import type { AutosaveApi, AutosaveRecord } from "./autosave.js";
import type { Disposable } from "../disposable.js";
import type { Receipt } from "./notify.js";
import type {
    AnyOperationKey,
    OperationFailure,
    OperationKey,
    OperationNotice,
    OperationOptions,
    OperationReport,
    OperationRun,
    OperationStart,
    OperationsApi,
} from "./operations.js";
import { sandboxScopeGuard, sandboxShallowRef, sandboxValue } from "../scope.js";
import { endedNotice, type FakeJson, type FakeRecord, type FakeRecords, type RecordClaim, RecordEnded, recordStoreOf, sentence } from "./fake-records.js";

export { type FakeJson, type FakeRecord, type FakeRecords, type FakeRecordState, fakeRecords } from "./fake-records.js";

// THE SESSION PRIMITIVES ON A LEDGER A SUITE DRIVES (`fakeSessionApi`, 2.76.0): `api.operations`, `api.autosave` and
// `api.notify` as the editor's host keeps them for one window, without the editor. A run is filed per sandbox scope
// (`resetSandboxScope` opens a new one, as a switch does), busy by its key, seen by a watching view, put away when the
// last view watching it goes, and answered with a receipt where it ended with none watching; a save waits out its delay
// per key and is sent on `pagehide`. Hand `api` to the extension's host beside whatever else the suite stubs, and read
// `receipts`. One window only: what another window would see is the host's to test. Sessions made over one
// `fakeRecords()` (2.77.0) share the sandbox's record of long work, so a second one stands for a reloaded page or another
// computer for the runs that ask for a record (fake-records.ts).

/** What a session is made over: the sandbox's record store it shares with others, and whose session it is. */
export interface FakeSessionOptions {
    readonly records?: FakeRecords | undefined;
    // Who started what this session starts; a run handed over from another's record raises no receipt. `owner` unless said.
    readonly actor?: string | undefined;
}

export interface FakeSession {
    // What to bind as the host's session members: `bindHost(unstubbed<IntenticApi>("host", { ...session.api, sandbox }))`.
    readonly api: Pick<IntenticApi, "operations" | "autosave" | "notify">;
    // Every receipt raised, oldest first: the extension's own and those its runs raised ending with no view watching.
    readonly receipts: Receipt[];
    // The page going: whatever waits to be saved is sent now, as the host's pagehide sends it.
    readonly pagehide: () => Promise<void>;
    // The page gone for good, as a reload leaves it (2.79.0): its claims say nothing more to the sandbox and it is told
    // of no more records. A request it named a record on goes on being served (`FakeRecords.serve`).
    readonly unload: () => void;
}

// Whether the page a session stands for is still there to speak to the sandbox.
interface Page {
    gone: boolean;
}

// A run as the fake files it, its types erased; read back under its own key only (`typed`).
type Run = OperationRun<unknown, OperationFailure, unknown>;
type Start = OperationStart<unknown, OperationFailure, unknown>;

interface Filed {
    readonly run: Run;
    // A view has had the outcome on screen; the last view watching it going puts it away.
    readonly seen: boolean;
    readonly kept: boolean;
}

// A start waiting behind the run going: queued in order, or (coalesced) in the place of the last one waiting.
interface Waiting {
    go: () => Promise<Run>;
    answer: (kind: "ran" | "joined", run: Run) => void;
    readonly joined: ((run: Run) => void)[];
}
interface Lane {
    readonly waiting: Waiting[];
    // Coalesced starts with nothing waiting to take the place of: joined to the run going.
    readonly joiners: ((ended: Run) => void)[];
}

// One sandbox's runs and the views watching them.
interface Ledger {
    readonly filed: Map<string, Filed>;
    readonly watching: Map<string, number>;
    readonly lanes: Map<string, Lane>;
    // The sandbox's record store, as this session reaches it: claims a run asking for a record as it begins.
    readonly records: SessionRecords | undefined;
}

// A session's side of the record store.
interface SessionRecords {
    readonly claim: <T, F extends OperationFailure, P>(key: string, options: OperationOptions<T, F, P>) => RecordClaim | undefined;
    // Files the records going (under `key`, or every one) as runs here, unless one already runs under the same key.
    readonly follow: (book: Ledger, key?: string) => void;
}

const LINES_KEPT = 500;

const within = (scope: string, key: string): boolean => scope === `` || key === scope || key.startsWith(`${scope}/`);
const isTyped = <T, F extends OperationFailure, P>(key: AnyOperationKey<T, F, P>): key is OperationKey<T, F, P> => typeof key !== `string`;
const keyOf = <T, F extends OperationFailure, P>(key: AnyOperationKey<T, F, P>): string => (isTyped(key) ? key.key : key);
const noticeOf = (failure: OperationFailure): OperationNotice => (`notice` in failure ? failure.notice : failure);
const isText = <T>(value: T): value is T & string => typeof value === `string`;
const folds = <P>(next: P | ((previous: P | undefined) => P)): next is (previous: P | undefined) => P => typeof next === `function`;

// SAFETY: a run is only read back under the key it was filed under, and the starter and every reader of one key name the
// same types (a typed key makes them); a plain string key is as typed as its caller says, as it is in the host.
const typed = <T, F extends OperationFailure, P>(run: Run): OperationRun<T, F, P> => run as OperationRun<T, F, P>;

const startOf = <T, F extends OperationFailure, P>(start: Start): OperationStart<T, F, P> =>
    start.kind === `refused` ? { kind: `refused`, running: typed(start.running) } : { kind: start.kind, run: typed(start.run) };

// How a task ended: its answer, or the failure its `failed` made of what it threw.
type Outcome<T> = { readonly state: `done`; readonly value: T } | { readonly state: `failed`; readonly failure: OperationFailure };

// The receipt a run raises when it ends with no view watching, worded as the host words it.
const receiptOf = <T, F extends OperationFailure, P>(outcome: Outcome<T>, options: OperationOptions<T, F, P>): Receipt | undefined => {
    if (outcome.state === `failed`) {
        const notice = noticeOf(outcome.failure);
        return { tone: `problem`, title: notice.title, detail: notice.detail };
    }
    const { value } = outcome;
    if (options.quietWhen?.(value) === true) {
        return undefined;
    }
    const title = options.done?.(value);
    const said = isText(value) && value !== `` ? value : undefined;
    return { tone: `done`, title: title ?? `${options.what} — done`, detail: title === undefined ? said : undefined };
};

// Runs the task to its outcome, raced against its give-up; never throws.
const outcomeOf = async <T, F extends OperationFailure, P>(
    options: OperationOptions<T, F, P>,
    report: OperationReport<P>,
    abort: AbortController,
): Promise<Outcome<T>> => {
    let deadline: ReturnType<typeof setTimeout> | undefined;
    const { giveUpMs, failed } = options;
    const gaveUp =
        giveUpMs === undefined
            ? undefined
            : new Promise<never>((_, reject) => {
                  deadline = setTimeout(() => {
                      const error = new Error(`Stopped waiting after ${Math.round(giveUpMs / 1000)} seconds.`);
                      abort.abort(error);
                      reject(error);
                  }, giveUpMs);
              });
    try {
        const value = await (gaveUp === undefined ? options.task(report) : Promise.race([options.task(report), gaveUp]));
        return { state: `done`, value };
    } catch (thrown) {
        // A throw of something that is not an Error arrives as one, its text the message.
        const error = thrown instanceof Error ? thrown : new Error(errorMessage(thrown));
        if (!sentence(failed)) {
            return { state: `failed`, failure: failed(error, report.lines()) };
        }
        // The sentence, with the cause as its detail where it says more.
        // allow(dependency-text): drops a detail that is empty or repeats the extension's own sentence, as the host's noticeFrom does; it reads no other program's wording.
        return { state: `failed`, failure: { title: failed, detail: error.message === `` || error.message === failed ? undefined : error.message } };
    } finally {
        clearTimeout(deadline);
    }
};

// Whether a view watches `key`, by the key itself or a prefix above it.
const watched = (book: Ledger, key: string): boolean => [...book.watching.keys()].some((scope) => within(scope, key));

// The run at `key` is no longer running: the starts joined to it hear its end, then the first queued one begins.
const advance = (book: Ledger, key: string): void => {
    const lane = book.lanes.get(key);
    const now = book.filed.get(key)?.run;
    if (lane === undefined || now?.state === `running`) {
        return;
    }
    for (const join of lane.joiners.splice(0)) {
        if (now !== undefined) {
            join(now);
        }
    }
    const next = lane.waiting.shift();
    if (lane.waiting.length === 0) {
        book.lanes.delete(key);
    }
    void next?.go().then((ran) => {
        next.answer(`ran`, ran);
        next.joined.forEach((join) => join(ran));
    });
};

// Runs `options.task` under `key` from now (or on from where a record handed over had got, `from`), and answers its
// end. Never throws.
const begin = async <T, F extends OperationFailure, P>(
    book: Ledger,
    key: string,
    options: OperationOptions<T, F, P>,
    receipts: Receipt[],
    from?: FakeRecord,
): Promise<Run> => {
    let run: Run = {
        key,
        what: options.what,
        tag: options.tag,
        state: `running`,
        lines: from?.lines ?? [],
        progress: options.progress,
        value: undefined,
        failure: undefined,
        startedAt: from?.startedAt ?? Date.now(),
        endedAt: undefined,
        expectedMs: options.expectedMs,
        giveUpMs: options.giveUpMs,
    };
    const kept = options.keep === true;
    const mine = (): boolean => book.filed.get(key)?.run === run;
    book.filed.set(key, { run, seen: false, kept });
    const claim = options.record === undefined || from !== undefined ? undefined : book.records?.claim(key, options);
    // A report lands only while this run is the one filed there.
    const update = (patch: Partial<Run>): void => {
        const filed = mine();
        run = { ...run, ...patch };
        if (filed) {
            book.filed.set(key, { run, seen: false, kept });
        }
    };
    let progress = options.progress;
    const abort = new AbortController();
    const report: OperationReport<P> = {
        line: (text) => {
            update({ lines: [...run.lines, text].slice(-LINES_KEPT) });
            claim?.line(text);
        },
        progress: (next) => {
            progress = folds(next) ? next(progress) : next;
            update({ progress });
            claim?.progress(progress);
        },
        lines: () => run.lines,
        signal: abort.signal,
        undertaking: claim?.undertaking,
    };
    const outcome = await outcomeOf(options, report, abort);
    claim?.settle(outcome);
    const filed = mine();
    run = { ...run, ...outcome, endedAt: Date.now() };
    const seen = watched(book, key);
    if (filed) {
        book.filed.set(key, { run, seen, kept });
        advance(book, key);
    }
    const receipt = seen || options.quiet === true ? undefined : receiptOf(outcome, options);
    if (receipt !== undefined) {
        receipts.push(receipt);
    }
    return run;
};

// A start under a busy key that does not turn away: queued behind the run going, or joined to it.
const behind = <T, F extends OperationFailure, P>(book: Ledger, key: string, options: OperationOptions<T, F, P>, queue: boolean, receipts: Receipt[]): Promise<Start> =>
    new Promise((resolve) => {
        const lane = book.lanes.get(key) ?? { waiting: [], joiners: [] };
        book.lanes.set(key, lane);
        const go = (): Promise<Run> => begin(book, key, options, receipts);
        const answer = (kind: `ran` | `joined`, run: Run): void => resolve({ kind, run });
        const last = lane.waiting.at(-1);
        if (queue) {
            lane.waiting.push({ go, answer, joined: [] });
        } else if (last === undefined) {
            lane.joiners.push((ended) => answer(`joined`, ended));
        } else {
            // The latest coalesced start takes the waiting one's place, which then answers with the run this one becomes.
            const replaced = last.answer;
            last.joined.push((run) => replaced(`joined`, run));
            Object.assign(last, { go, answer });
        }
    });

const startIn = <T, F extends OperationFailure, P>(book: Ledger, key: string, options: OperationOptions<T, F, P>, receipts: Receipt[]): Promise<OperationStart<T, F, P>> => {
    // A run going elsewhere under the key is busy here too, whatever this session last heard.
    if (options.record !== undefined) {
        book.records?.follow(book, key);
    }
    const current = book.filed.get(key)?.run;
    if (current?.state !== `running`) {
        return begin(book, key, options, receipts).then((run) => ({ kind: `ran`, run: typed(run) }));
    }
    const how = options.busy ?? `refuse`;
    if (how === `refuse`) {
        return Promise.resolve({ kind: `refused`, running: typed(current) });
    }
    return behind(book, key, options, how === `queue`, receipts).then((answered) => startOf<T, F, P>(answered));
};

const dismissIn = (book: Ledger, key: string): void => {
    if (book.filed.get(key)?.run.state !== `running` && book.filed.delete(key)) {
        advance(book, key);
    }
};

// One view over `scope` in `book`: what already ended there is seen now; once the last view over it goes, the
// outcomes read there are put away. Running work stays, unseen too.
const hold = (book: Ledger, scope: string): Disposable => {
    book.watching.set(scope, (book.watching.get(scope) ?? 0) + 1);
    for (const [key, filed] of book.filed) {
        if (within(scope, key) && filed.run.state !== `running` && !filed.seen) {
            book.filed.set(key, { ...filed, seen: true });
        }
    }
    return {
        dispose: () => {
            const left = (book.watching.get(scope) ?? 1) - 1;
            if (left > 0) {
                book.watching.set(scope, left);
                return;
            }
            book.watching.delete(scope);
            for (const [key, filed] of book.filed) {
                if (within(scope, key) && filed.run.state !== `running` && filed.seen && !filed.kept && !watched(book, key)) {
                    book.filed.delete(key);
                    advance(book, key);
                }
            }
        },
    };
};

// Tells a run handed over from a record what the record says that it was not told yet; answers how many lines it has been.
const retell = <P>(report: OperationReport<P | FakeJson>, now: FakeRecord, told: number): number => {
    for (const line of now.lines.slice(told)) {
        report.line(line);
    }
    if (now.progress !== undefined) {
        report.progress(now.progress);
    }
    return now.lines.length;
};

// A record going in the sandbox, as a run that waits for it to settle: its lines and progress as they come, its value,
// or the notice it ended with. Another's is handed over quietly; one's own (a reload's) ends with a receipt like any run.
const followed = (record: FakeRecord, listen: (heard: (now: FakeRecord) => void) => () => void, actor: string): OperationOptions<unknown, OperationFailure, unknown> => ({
    what: record.what,
    tag: record.tag,
    progress: record.progress,
    expectedMs: record.expectedMs,
    quiet: record.actor !== actor,
    failed: (error) => (error instanceof RecordEnded ? error.notice : { title: error.message }),
    task: (report) =>
        new Promise((resolve, reject) => {
            let told = record.lines.length;
            const stop = listen((now) => {
                if (now.key !== record.key || now.id !== record.id) {
                    return;
                }
                told = retell(report, now, told);
                if (now.state === `running`) {
                    return;
                }
                stop();
                if (now.state === `done`) {
                    resolve(now.value);
                } else {
                    reject(new RecordEnded(endedNotice(now)));
                }
            });
        }),
});

// A claim as its page holds it: silent once the page is gone.
const heldBy = (claim: RecordClaim, page: Page): RecordClaim => ({
    undertaking: claim.undertaking,
    line: (text) => {
        if (!page.gone) {
            claim.line(text);
        }
    },
    progress: (value) => {
        if (!page.gone) {
            claim.progress(value);
        }
    },
    settle: (outcome) => {
        if (!page.gone) {
            claim.settle(outcome);
        }
    },
});

// The session's side of the store `records`, filing what goes there into whichever ledger is current, as it is claimed.
const sessionRecords = (records: FakeRecords | undefined, made: FakeSessionOptions, page: Page, receipts: Receipt[], current: () => Ledger): SessionRecords | undefined => {
    const store = records === undefined ? undefined : recordStoreOf(records);
    if (store === undefined) {
        return undefined;
    }
    const actor = made.actor ?? `owner`;
    const file = (book: Ledger, record: FakeRecord): void => {
        if (!page.gone && record.state === `running` && book.filed.get(record.key)?.run.state !== `running`) {
            void begin(book, record.key, followed(record, store.listen, actor), receipts, record);
        }
    };
    store.listen((record) => file(current(), record));
    return {
        claim: (key, options) => {
            const claim = store.claim(key, options, actor);
            return claim === undefined ? undefined : heldBy(claim, page);
        },
        follow: (book, key) => {
            for (const record of store.running()) {
                if (key === undefined || record.key === key) {
                    file(book, record);
                }
            }
        },
    };
};

// The ledger, one per sandbox, behind the api an extension holds.
const fakeOperations = (receipts: Receipt[], made: FakeSessionOptions, page: Page): OperationsApi => {
    // Every record going is this session's to show from its first read of the ledger: a reload finds them.
    const records = sessionRecords(made.records, made, page, receipts, () => ledger.value);
    const ledger = sandboxShallowRef<Ledger>(() => {
        const book: Ledger = { filed: shallowReactive(new Map()), watching: new Map(), lanes: new Map(), records };
        records?.follow(book);
        return book;
    });

    // A view's watch: it moves with its scope and with the sandbox, and ends with the effect scope it was made in.
    const follow = (scope: () => string): Disposable => {
        const effect = effectScope();
        effect.run(() => {
            let held: Disposable | undefined;
            watch(
                () => [ledger.value, scope()] as const,
                ([book, at]) => {
                    held?.dispose();
                    held = hold(book, at);
                },
                { immediate: true },
            );
            onScopeDispose(() => held?.dispose());
        });
        return { dispose: () => effect.stop() };
    };

    const at = <T, F extends OperationFailure, P>(key: string): OperationRun<T, F, P> | undefined => {
        const run = ledger.value.filed.get(key)?.run;
        return run === undefined ? undefined : typed(run);
    };

    return {
        start: <T, F extends OperationFailure, P>(key: AnyOperationKey<T, F, P>, options: OperationOptions<T, F, P>) => startIn(ledger.value, keyOf(key), options, receipts),
        at: <T, F extends OperationFailure, P>(key: AnyOperationKey<T, F, P>) => at<T, F, P>(keyOf(key)),
        under: <T, F extends OperationFailure, P>(scope: string) =>
            [...ledger.value.filed]
                .flatMap(([key, filed]) => (within(scope, key) ? [typed<T, F, P>(filed.run)] : []))
                .toSorted((a, b) => a.startedAt - b.startedAt),
        running: (scope) => [...ledger.value.filed].some(([key, filed]) => within(scope, key) && filed.run.state === `running`),
        dismiss: (key) => dismissIn(ledger.value, keyOf(key)),
        watch: (scope) => follow(() => toValue(scope)),
        use: <T, F extends OperationFailure, P>(key: MaybeRefOrGetter<AnyOperationKey<T, F, P>>) => {
            const here = (): string => keyOf(toValue(key));
            follow(here);
            const run = computed(() => at<T, F, P>(here()));
            return {
                run,
                busy: computed(() => run.value?.state === `running`),
                lines: computed(() => run.value?.lines ?? []),
                progress: computed(() => run.value?.progress),
                failure: computed(() => run.value?.failure),
                value: computed(() => (run.value?.state === `done` ? run.value.value : undefined)),
                start: (options: OperationOptions<T, F, P>) => startIn(ledger.value, here(), options, receipts),
                dismiss: () => dismissIn(ledger.value, here()),
            };
        },
    };
};

// A key's waiting write: the newest change not yet sent, its timer, and whether a write is on its way.
interface Slot {
    next: (() => Promise<void>) | undefined;
    timer: ReturnType<typeof setTimeout> | undefined;
    busy: boolean;
    sending: Promise<void>;
    readonly same: () => boolean;
    readonly records: Map<string, AutosaveRecord>;
}

const fakeAutosave = (): AutosaveApi & { readonly flushAll: () => Promise<void> } => {
    const slots = sandboxValue(
        () => new Map<string, Slot>(),
        (left) => {
            for (const slot of left.values()) {
                clearTimeout(slot.timer);
                slot.timer = undefined;
                slot.next = undefined;
            }
        },
    );
    const records = sandboxShallowRef(() => shallowReactive(new Map<string, AutosaveRecord>()));
    const slotOf = (key: string): Slot => {
        const open = slots.value.get(key) ?? { next: undefined, timer: undefined, busy: false, sending: Promise.resolve(), same: sandboxScopeGuard(), records: records.value };
        slots.value.set(key, open);
        return open;
    };
    // Sends the newest change, then whatever arrived while it was on its way and is past its own delay.
    const drain = async (key: string, slot: Slot): Promise<void> => {
        slot.busy = true;
        try {
            while (slot.next !== undefined && slot.timer === undefined && slot.same()) {
                const write = slot.next;
                slot.next = undefined;
                slot.records.set(key, { state: `saving` });
                try {
                    await write();
                    if (slot.next === undefined) {
                        slot.records.delete(key);
                    }
                } catch (thrown) {
                    if (slot.next === undefined) {
                        slot.records.set(key, { state: `failed`, error: thrown instanceof Error ? thrown : new Error(errorMessage(thrown)) });
                    }
                }
            }
        } finally {
            slot.busy = false;
        }
    };
    const send = (key: string, slot: Slot): Promise<void> => {
        clearTimeout(slot.timer);
        slot.timer = undefined;
        if (!slot.busy) {
            slot.sending = drain(key, slot);
        }
        return slot.sending;
    };
    const flush = async (key?: string): Promise<void> => {
        const open = [...slots.value].filter(([at, slot]) => (key === undefined || at === key) && (slot.timer !== undefined || slot.busy));
        await Promise.all(open.map(([at, slot]) => send(at, slot)));
    };
    return {
        save: (key, value, write, delayMs) => {
            const slot = slotOf(key);
            slot.next = async () => {
                await write(value);
            };
            clearTimeout(slot.timer);
            slot.timer = setTimeout(() => void send(key, slot), delayMs);
            slot.records.set(key, { state: `waiting` });
        },
        flush,
        forget: (key) => {
            const slot = slots.value.get(key);
            if (slot !== undefined) {
                clearTimeout(slot.timer);
                slot.timer = undefined;
                slot.next = undefined;
            }
            records.value.delete(key);
        },
        of: (key) => records.value.get(key),
        flushAll: () => flush(),
    };
};

/** The session primitives on a ledger the suite drives; a fresh one for each test. See the top of this file. */
export const fakeSessionApi = (made: FakeSessionOptions = {}): FakeSession => {
    const receipts: Receipt[] = [];
    const { flushAll, ...autosave } = fakeAutosave();
    const page: Page = { gone: false };
    return {
        api: {
            operations: fakeOperations(receipts, made, page),
            autosave,
            notify: { report: (receipt) => void receipts.push(receipt), queue: (receipt) => void receipts.push(receipt) },
        },
        receipts,
        pagehide: flushAll,
        unload: () => {
            page.gone = true;
        },
    };
};
