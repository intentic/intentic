import type { NoticeModel } from "@intentic/ui/async";
import { t } from "@intentic/ui/i18n";
import {
    type Undertaking,
    type UndertakingClaim,
    type UndertakingClaimAnswer,
    type UndertakingFailure,
    type UndertakingOutcome,
    type UndertakingReport,
    type Undertakings,
    type UndertakingSettle,
    UNDERTAKING_LEASE_MAX_MS,
    UNDERTAKING_LEASE_MIN_MS,
    undertakingWithin,
} from "@intentic/sandbox-contract/schemas/undertakings";
import { noticeOf, type OperationFailure, type RunOptions, sentence, type TaskOutcome } from "./operationRun";

// A RUN THE SANDBOX KEEPS A RECORD OF. A ledger run lives in the windows of one browser: a reload, a window of another
// browser or another computer never heard of it, and offered to start it again. A run whose starter asks for it
// (`RunOptions.record`) is backed by the sandbox's record of the work (schemas/undertakings.ts, the `undertakings`
// routes): the start claims its key there first, so a second computer's start is refused (or joins, or waits its turn,
// as its BusyMode says) instead of running beside it; while the task runs this window renews the claim and reports
// where it got, and it settles the record with the task's end. Every other window follows the record: on a reload, on
// a sandbox brought on screen, and as it is claimed elsewhere while this one watches, each running record under a
// scope something declared (`findRecordsUnder`) is filed as a run whose task waits for the record to settle, showing
// its progress meanwhile, on the daemon's `undertakings` push rather than a timer.
//
// What a record holds travels as JSON: a backed run's value and progress must be plain data, and a run followed from a
// record fails with the notice its claimant ended with (title and detail), in the shape its scope declares.

/** How a run is backed by a record (`RunOptions.record`). */
export interface RecordBacking {
    /**
     * How long the record stays running without hearing from this window before the sandbox lets it go as abandoned;
     * the sandbox's default (30 s) unless said. Name the time the work could still be going without this window: short
     * for work the page drives itself. Work that is one sandbox request names the record on it instead
     * (`report.undertaking`), which holds it for as long as the sandbox serves the request.
     */
    readonly leaseMs?: number | undefined;
    /**
     * The sentence a refusal reads with where the sandbox settles the record itself, the refusal's message its detail:
     * a request naming the record (`report.undertaking`) that was refused. The run's `failed` sentence unless said, else
     * its `what`.
     */
    readonly failed?: string | undefined;
}

/** The sandbox's record doors, by sandbox: the contract's `undertakings` routes, and when its records may have moved. */
export interface RecordDoors {
    readonly claim: (sandboxId: string, input: UndertakingClaim) => Promise<UndertakingClaimAnswer>;
    readonly report: (sandboxId: string, input: UndertakingReport) => Promise<RecordAnswer>;
    readonly settle: (sandboxId: string, input: UndertakingSettle) => Promise<RecordAnswer>;
    readonly list: (sandboxId: string) => Promise<Undertakings>;
    /** Resolves once the sandbox's records may have moved (its push, its coming on screen again), or `signal` aborts. */
    readonly moved: (sandboxId: string, signal: AbortSignal) => Promise<void>;
    /** Whether the sandbox keeps records; where it does not, a backed run is this window's own, as every run was. */
    readonly kept: (sandboxId: string) => boolean;
}

/**
 * What a report or a settle came to: `held`, the claim still holds (or, settled, held to its end); `gone`, it no longer
 * does (settled, abandoned, claimed again, or forgotten by a restart); `unanswered`, the sandbox could not be asked.
 */
export type RecordAnswer = `held` | `gone` | `unanswered`;

type Json = NonNullable<UndertakingClaim[`progress`]>;

/** A run's starting point that does not come from its options: work found again keeps its clock, lines and record. */
export interface RunSeed {
    readonly lines?: readonly string[];
    readonly progress?: unknown;
    readonly startedAt?: number;
    readonly order?: number;
    readonly record?: string;
}

/** A run following a record, ready to be filed: its options and where it starts from. */
export interface Followed<T, F extends OperationFailure, P> {
    readonly options: RunOptions<T, F, P>;
    readonly seed: RunSeed;
}

/**
 * What a backed start's claim came to at the sandbox: its own run, held there (or this window's alone, where the sandbox
 * took no claim), or a run going elsewhere it was refused by or joined, which it follows instead.
 */
export type Claimed<T, F extends OperationFailure, P> = Own | { readonly kind: `refused` | `joined`; readonly follow: Followed<T, F, P> };
interface Own {
    readonly kind: `own`;
    readonly held: RecordHold | undefined;
}
/** A start that is its own run, held nowhere. */
export const OWN = { kind: `own`, held: undefined } as const satisfies Own;

/** What of a run's face a start that gave way to a run going elsewhere takes from that run. */
export interface RunFace {
    readonly what: string;
    readonly tag: string | undefined;
    readonly progress: unknown;
    readonly expectedMs: number | undefined;
    readonly giveUpMs: undefined;
    readonly lines: readonly string[];
    readonly startedAt: number;
    readonly record: string;
}

// THE SCOPES WHOSE RECORDS A WINDOW FOLLOWS, each with the failure shape its runs read, by how many declared it.
/** The notice a record's claimant ended with, as a scope's runs read their failure. */
export type RecordFailure = (notice: { readonly title: string; readonly detail?: string | undefined }) => OperationFailure;
const asNotice: RecordFailure = ({ title, detail }): NoticeModel => ({ tone: `danger`, title, detail });
interface Scope {
    readonly failure: RecordFailure;
    count: number;
}
// allow(module-state): which keys this window looks for in the sandbox's records, declared by families at module scope and by the extension host per extension
const scopes = new Map<string, Scope>();
// allow(module-state): the live looks (`LedgerRecords.find`) to tell of a scope declared once they began, so they read again
const declared = new Set<() => void>();

/**
 * Declares that the sandbox's running records under `scope` (the key itself, and every key below it) are this window's
 * to follow as runs: found on a reload, on a sandbox brought on screen, and as they are claimed elsewhere. `failure`
 * makes a followed run's failure from the notice its claimant ended with; a NoticeModel unless said. Answers its undoing.
 */
export const findRecordsUnder = (scope: string, failure: RecordFailure = asNotice): (() => void) => {
    const held = scopes.get(scope);
    if (held === undefined) {
        scopes.set(scope, { failure, count: 1 });
        for (const look of declared) {
            look();
        }
    } else {
        held.count += 1;
    }
    return () => {
        const now = scopes.get(scope);
        if (now !== undefined && --now.count <= 0) {
            scopes.delete(scope);
        }
    };
};

// The innermost declared scope `key` is under, if any.
const scopeOf = (key: string): Scope | undefined =>
    [...scopes].filter(([scope]) => undertakingWithin(scope, key)).toSorted(([a], [b]) => b.length - a.length)[0]?.[1];

// WHAT A RECORD CARRIES, as plain JSON within the sandbox's bounds: a value that cannot travel travels as nothing.
const PROGRESS_MOST = 16 * 1024;
const VALUE_MOST = 64 * 1024;
const LINE_MOST = 2000;
const jsonOf = <V>(value: V, most: number): Json | undefined => {
    if (value === undefined) {
        return undefined;
    }
    try {
        const text = JSON.stringify(value);
        // SAFETY: what JSON.parse reads back from JSON.stringify is JSON.
        return text === undefined || text.length > most ? undefined : (JSON.parse(text) as Json);
        // allow(silent-catch): a value with a cycle or a BigInt in it is not carried; the run keeps it in this window
    } catch {
        return undefined;
    }
};
const sentFailure = (failure: OperationFailure): UndertakingFailure => {
    const { title, detail } = noticeOf(failure);
    return detail === undefined ? { title: title.slice(0, 500) } : { title: title.slice(0, 500), detail: detail.slice(0, 4000) };
};

/** A task's end as the record settles with it. */
export const outcomeOf = (outcome: TaskOutcome<unknown>): UndertakingOutcome => {
    if (outcome.state === `failed`) {
        return { state: `failed`, failure: sentFailure(outcome.failure) };
    }
    const value = jsonOf(outcome.value, VALUE_MOST);
    return value === undefined ? { state: `done` } : { state: `done`, value };
};

/** What a start tells the sandbox it claims. */
const claimOf = <T, F extends OperationFailure, P>(key: string, options: RunOptions<T, F, P>, join: boolean): UndertakingClaim => {
    const claim: UndertakingClaim = { key, what: options.what.slice(0, 300) };
    const progress = jsonOf(options.progress, PROGRESS_MOST);
    if (progress !== undefined) {
        claim.progress = progress;
    }
    if (options.tag !== undefined) {
        claim.tag = options.tag.slice(0, 300);
    }
    if (options.expectedMs !== undefined) {
        claim.expectedMs = Math.max(1, Math.round(options.expectedMs));
    }
    if (options.giveUpMs !== undefined) {
        claim.giveUpMs = Math.max(1, Math.round(options.giveUpMs));
    }
    const failed = options.record?.failed ?? (sentence(options.failed) ? options.failed : undefined);
    if (failed !== undefined && failed !== ``) {
        claim.failed = failed.slice(0, 500);
    }
    // A lease outside the sandbox's bounds is held to the nearer one, rather than refusing the claim.
    if (options.record?.leaseMs !== undefined) {
        claim.leaseMs = Math.min(UNDERTAKING_LEASE_MAX_MS, Math.max(UNDERTAKING_LEASE_MIN_MS, Math.round(options.record.leaseMs)));
    }
    if (join) {
        claim.join = true;
    }
    return claim;
};

// HOW A FOLLOWED RECORD ENDED, as its run's task throws it.
/** The record a followed run waited on settled with a refusal, or was abandoned by its claimant. */
class RecordEnded extends Error {
    constructor(readonly record: Undertaking) {
        super(record.failure?.detail ?? record.failure?.title ?? record.what);
        this.name = `RecordEnded`;
    }
}
/** The sandbox no longer holds the record a run followed: it restarted, or another claim took the key. */
class RecordLost extends Error {
    constructor(readonly what: string) {
        super(t(`shell.operations.recordLost`));
        this.name = `RecordLost`;
    }
}
// The notice a followed run ends with: its claimant's own, or the run's name and the ledger's word for how it was lost
// sight of (its claimant gone quiet, the sandbox forgetting it, or anything else that stopped the following).
const endedNotice = (error: Error, what: string): UndertakingFailure => {
    if (error instanceof RecordEnded && error.record.state === `failed` && error.record.failure !== undefined) {
        return error.record.failure;
    }
    return { title: what, detail: error instanceof RecordEnded ? t(`shell.operations.abandoned`) : error.message };
};

// THE SANDBOX'S RECORDS AS ONE WINDOW HEARS THEM: one reading per move, whoever listens; undefined, a read that failed.
type Heard = (read: Undertakings | undefined) => void;
class RecordFeed {
    private readonly listeners = new Set<Heard>();
    private stop: AbortController | undefined;
    private kick: (() => void) | undefined;
    // While a reading is told: a listener that begins in one (a run filed from it) starts from it, and needs no read of its own.
    private telling = false;

    constructor(
        private readonly doors: RecordDoors,
        private readonly sandboxId: string,
    ) {}

    /** Reads again now, for whoever listens. */
    again(): void {
        this.kick?.();
    }

    /** Hears every reading from a fresh one on (the newcomer's own), until the answer is called. */
    listen(heard: Heard): () => void {
        this.listeners.add(heard);
        if (this.stop === undefined) {
            this.stop = new AbortController();
            void this.loop(this.stop.signal);
        } else if (!this.telling) {
            this.kick?.();
        }
        return () => {
            this.listeners.delete(heard);
            if (this.listeners.size === 0) {
                this.stop?.abort();
                this.stop = undefined;
            }
        };
    }

    // Reads, tells, and waits for the next move. The wait is armed before the read, so a move during it is not missed.
    private async loop(signal: AbortSignal): Promise<void> {
        while (!signal.aborted) {
            const kicked = new Promise<void>((resolve) => {
                this.kick = resolve;
            });
            const moved = this.doors.moved(this.sandboxId, signal);
            const read = await this.doors.list(this.sandboxId).catch((cause: Error) => {
                console.warn(`operations: could not read the work going in ${this.sandboxId}`, cause);
                return undefined;
            });
            this.telling = true;
            try {
                for (const heard of signal.aborted ? [] : [...this.listeners]) {
                    heard(read);
                }
            } finally {
                this.telling = false;
            }
            await Promise.race([moved, kicked]);
        }
    }
}

// HOLDING A CLAIM: renewing it, telling the sandbox where the work got, and settling it.
// The shortest gap between two reports: a task printing a line a millisecond is one report a second.
const REPORT_MS = 1_000;
const DEFAULT_LEASE_MS = 30_000;

/** This window's claim of a record while its task runs. Never throws: a sandbox that stops answering is told nothing more. */
class RecordHold {
    private lines: string[] = [];
    private progress: { readonly value: Json } | undefined;
    private timer: ReturnType<typeof setTimeout> | undefined;
    private due: number | undefined;
    private lastSent = Date.now();
    private sending: Promise<void> = Promise.resolve();
    private lost = false;
    private ended = false;

    constructor(
        private readonly doors: RecordDoors,
        private readonly sandboxId: string,
        private readonly key: string,
        private readonly lease: string,
        private readonly leaseMs: number,
        /** The lease again where the sandbox serves a record named on a request (its claim answer's `serves`), else undefined. */
        readonly undertaking: string | undefined,
    ) {
        this.renew();
    }

    /** One line of the work's output. */
    line(text: string): void {
        this.lines.push(text.slice(0, LINE_MOST));
        this.soon();
    }

    /** Where the work is now. */
    progressed<V>(value: V): void {
        const json = jsonOf(value, PROGRESS_MOST);
        if (json !== undefined) {
            this.progress = { value: json };
            this.soon();
        }
    }

    /** The task ended: what was heard goes first, then its end. */
    async settle(outcome: UndertakingOutcome): Promise<void> {
        this.ended = true;
        clearTimeout(this.timer);
        await this.flush();
        if (this.lost) {
            return;
        }
        if ((await this.doors.settle(this.sandboxId, { key: this.key, lease: this.lease, outcome })) !== `held`) {
            console.warn(`operations: could not tell the sandbox how ${this.key} ended; it lets the record go once its lease runs out`);
        }
    }

    private soon(): void {
        this.arm(this.lastSent + REPORT_MS);
    }

    // A report with nothing new in it still renews the lease, a third of it before it runs out.
    private renew(): void {
        this.arm(this.lastSent + this.leaseMs / 3);
    }

    private arm(at: number): void {
        if (this.ended || this.lost || (this.due !== undefined && this.due <= at)) {
            return;
        }
        clearTimeout(this.timer);
        this.due = at;
        // allow(product-polling): a claim's renewal, armed only while this window's own task runs, and its reports folded to one a second
        this.timer = setTimeout(
            () => {
                this.due = undefined;
                void this.flush();
                this.renew();
            },
            Math.max(0, at - Date.now()),
        );
    }

    private flush(): Promise<void> {
        const lines = this.lines.splice(0);
        const progress = this.progress;
        this.progress = undefined;
        this.lastSent = Date.now();
        this.sending = this.sending.then(() => this.send(lines, progress));
        return this.sending;
    }

    private async send(lines: readonly string[], progress: { readonly value: Json } | undefined): Promise<void> {
        if (this.lost) {
            return;
        }
        const report: UndertakingReport = { key: this.key, lease: this.lease };
        if (lines.length > 0) {
            report.lines = [...lines];
        }
        if (progress !== undefined) {
            report.progress = progress.value;
        }
        const answer = await this.doors.report(this.sandboxId, report);
        if (answer === `gone`) {
            this.lost = true;
            clearTimeout(this.timer);
            console.warn(`operations: the sandbox no longer holds this window's claim of ${this.key}; the work goes on here untold`);
        }
    }
}

// FOLLOWING RECORDS, for one ledger.
/** The ledger's side of the sandbox's records: claiming, holding, following one, and finding the ones going. */
export class LedgerRecords {
    private readonly feeds = new Map<string, RecordFeed>();

    constructor(private readonly doors: RecordDoors) {}

    /** Whether a run in `sandboxId` asking for a record gets one; where not, it runs as this window's own. */
    keeps(sandboxId: string | undefined): sandboxId is string {
        return sandboxId !== undefined && this.doors.kept(sandboxId);
    }

    // Claims `key` for a start; undefined where the sandbox could not take the claim, and the run is this window's own.
    private async claim<T, F extends OperationFailure, P>(
        sandboxId: string,
        key: string,
        options: RunOptions<T, F, P>,
        join: boolean,
    ): Promise<UndertakingClaimAnswer | undefined> {
        try {
            return await this.doors.claim(sandboxId, claimOf(key, options, join));
        } catch (cause) {
            console.warn(`operations: could not claim ${key} in ${sandboxId}; it runs as this window's own`, cause);
            return undefined;
        }
    }

    /**
     * Claims `key` for a start, as its BusyMode says to meet a run going elsewhere: claimed, the run is its own and held
     * there; refused or joined (`coalesce`), it takes that run's face (`retell`) and follows it; `queue` waits that run
     * out and claims again. Where the sandbox takes no claim, the run is this window's own, as every run was.
     */
    async claimFor<T, F extends OperationFailure, P>(
        sandboxId: string,
        key: string,
        options: RunOptions<T, F, P>,
        retell: (face: RunFace | { readonly record: string }) => void,
    ): Promise<Claimed<T, F, P>> {
        const busy = options.busy ?? `refuse`;
        for (;;) {
            const answer = await this.claim(sandboxId, key, options, busy === `coalesce`);
            if (answer === undefined) {
                return OWN;
            }
            const { undertaking } = answer;
            if (answer.claim === `claimed`) {
                retell({ record: undertaking.id });
                const lease = answer.lease ?? ``;
                const held = new RecordHold(
                    this.doors,
                    sandboxId,
                    key,
                    lease,
                    options.record?.leaseMs ?? DEFAULT_LEASE_MS,
                    answer.serves === true ? lease : undefined,
                );
                return { kind: `own`, held };
            }
            if (busy !== `queue`) {
                const follow = this.follow<T, F, P>(sandboxId, undertaking, undertaking.updatedAt);
                const { what, tag, progress, expectedMs } = follow.options;
                retell({
                    what,
                    tag,
                    progress,
                    expectedMs,
                    giveUpMs: undefined,
                    lines: undertaking.lines,
                    startedAt: follow.seed.startedAt ?? Date.now(),
                    record: undertaking.id,
                });
                return { kind: answer.claim, follow };
            }
            // Its turn comes once the run going elsewhere has settled, however it settles.
            await this.until(sandboxId, undertaking).catch((cause: Error) =>
                console.warn(`operations: lost sight of ${key} while waiting its turn`, cause),
            );
        }
    }

    /**
     * Waits for `record` to settle, telling `heard` each reading of it on the way. Resolves with it settled; rejects with
     * RecordLost once a reading taken after the last one it was seen in holds it no more, or holds another claim.
     */
    until(
        sandboxId: string,
        record: Undertaking,
        heard: (record: Undertaking) => void = () => undefined,
        signal?: AbortSignal,
    ): Promise<Undertaking> {
        return new Promise((resolve, reject) => {
            let known = record;
            const end = (finish: () => void): void => {
                stop();
                signal?.removeEventListener(`abort`, aborted);
                finish();
            };
            const aborted = (): void => end(() => reject(signal?.reason));
            const stop = this.feed(sandboxId).listen((read) => {
                // A reading that failed, or one from before the last one this record was seen in, says nothing of it.
                if (read === undefined || read.now < known.updatedAt) {
                    return;
                }
                const now = read.undertakings.find((each) => each.key === known.key);
                if (now === undefined || now.id !== known.id) {
                    end(() => reject(new RecordLost(known.what)));
                    return;
                }
                known = now;
                heard(now);
                if (now.state !== `running`) {
                    end(() => resolve(now));
                }
            });
            signal?.addEventListener(`abort`, aborted, { once: true });
        });
    }

    /**
     * A run following `record`, someone else's or this window's from before a reload, as read at `readAt` on the sandbox's
     * clock. Its types are its key's: the record's claimant started the same family's run, and settled it with a value and
     * a failure of that family's (`findRecordsUnder` names how a scope's runs read a failure).
     */
    follow<T, F extends OperationFailure, P>(sandboxId: string, record: Undertaking, readAt: number): Followed<T, F, P> {
        const failure = scopeOf(record.key)?.failure ?? asNotice;
        let lines = record.lines;
        // SAFETY: a record's progress, value and failure are the ones its claimant's run of this key reported (see above).
        const progressOf = (value: Undertaking[`progress`]): P | undefined => value as P | undefined;
        const options: RunOptions<T, F, P> = {
            what: record.what,
            tag: record.tag,
            progress: progressOf(record.progress),
            expectedMs: record.expectedMs,
            // Somebody else's: its end shows where it was started. One's own found again ends with a receipt like any run.
            quiet: !record.mine,
            // SAFETY: as above, the scope's failure shape is the family's.
            failed: (error) => failure(endedNotice(error instanceof Error ? error : new RecordLost(record.what), record.what)) as F,
            task: async (report) => {
                const ended = await this.until(sandboxId, record, (now) => {
                    for (const line of newLines(lines, now.lines)) {
                        report.line(line);
                    }
                    lines = now.lines;
                    const progress = progressOf(now.progress);
                    if (progress !== undefined) {
                        report.progress(progress);
                    }
                });
                if (ended.state === `done`) {
                    // SAFETY: as above, the value its claimant's run of this key ended with.
                    return ended.value as T;
                }
                throw new RecordEnded(ended);
            },
        };
        return { options, seed: { lines: record.lines, startedAt: Date.now() - Math.max(0, readAt - record.startedAt), record: record.id } };
    }

    /**
     * Files (`file`) every running record under a declared scope in `sandboxId`: once and answered (`once`, answered too
     * when the read fails), or on every move until `signal` aborts. Nothing is read while no scope is declared; a scope
     * declared while it looks on is read for at once.
     */
    find(sandboxId: string, signal: AbortSignal, file: (record: Undertaking, readAt: number) => void, once: boolean): Promise<void> {
        if (signal.aborted || (once && scopes.size === 0)) {
            return Promise.resolve();
        }
        return new Promise((resolve) => {
            const feed = this.feed(sandboxId);
            let stop: (() => void) | undefined;
            const heard: Heard = (read) => {
                for (const record of read?.undertakings ?? []) {
                    if (read !== undefined && record.state === `running` && scopeOf(record.key) !== undefined) {
                        file(record, read.now);
                    }
                }
                if (once) {
                    done();
                }
            };
            const look = (): void => {
                if (stop !== undefined) {
                    feed.again();
                } else if (scopes.size > 0) {
                    stop = feed.listen(heard);
                }
            };
            const done = (): void => {
                stop?.();
                declared.delete(look);
                signal.removeEventListener(`abort`, done);
                resolve();
            };
            if (!once) {
                declared.add(look);
            }
            signal.addEventListener(`abort`, done, { once: true });
            look();
        });
    }

    private feed(sandboxId: string): RecordFeed {
        const known = this.feeds.get(sandboxId);
        if (known !== undefined) {
            return known;
        }
        const made = new RecordFeed(this.doors, sandboxId);
        this.feeds.set(sandboxId, made);
        return made;
    }
}

// The lines a record holds that a follower has not been told: what is left of the newest window past its longest start
// that `told` ends with. A line alone does not say where that is: a build prints the same one twice.
const newLines = (told: readonly string[], now: readonly string[]): readonly string[] => {
    let known = Math.min(told.length, now.length);
    while (known > 0 && !now.slice(0, known).every((line, at) => line === told[told.length - known + at])) {
        known -= 1;
    }
    return now.slice(known);
};
