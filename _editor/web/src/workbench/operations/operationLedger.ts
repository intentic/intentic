import { noticeFrom } from "@intentic/ui/async";
import { shallowReactive, toRaw } from "vue";
import { activeSandboxId } from "../../app/storage/activeSandbox";
import { type OperationKey, type ReattachLook, reattachLooks } from "./operationKeys";
import { type Claimed, LedgerRecords, OWN, outcomeOf, type RecordDoors, type RunSeed } from "./operationRecords";
import { mirrorRestart } from "./operationRestarts";
import {
    announce,
    factsAfter,
    folds,
    type Operation,
    type OperationFailure,
    type OperationReport,
    type OperationStart,
    raceTask,
    type RunOptions,
    sentence,
    type StartContext,
    type TaskOutcome,
    type TaskRace,
} from "./operationRun";

// THE LEDGER ITSELF: one per window, holding the work started in it and the work other windows told it about. Each run
// has one writer, the window whose task runs it (`owner`); every other window holds a copy it only reads, replaced as
// the owner says what changed (operationWindows.ts), so a run is busy in every window and none can start it twice. What
// a start does when its key is busy is the starter's to say (BusyMode), and what it was answered says which happened
// (OperationStart). operations.ts is the door the app uses: this window's ledger, read through views.

/** A run as the ledger files it. */
export interface LedgerEntry extends Operation<unknown, OperationFailure, unknown> {
    readonly sandboxId: string | undefined;
    /** Somebody has had the outcome on screen here; the last of its views to close takes it away. */
    readonly seen: boolean;
    /** Put away only by hand (RunOptions.keep). */
    readonly kept: boolean;
    /** The window whose task runs it, and so the only one that writes it. */
    readonly owner: string;
    /** Which run this is, in every window: its owner's id and order there. */
    readonly id: string;
    /** The sandbox's record of the work (operationRecords.ts) this run holds or follows, by its id there. */
    readonly record: string | undefined;
    /** The hub row it marks while it runs (StartContext.hub). */
    readonly hub: string | undefined;
}

/** A run as it travels between windows; its `seen` is the sender's, which no receiver reads. */
export type SharedRun = LedgerEntry & { readonly address: string };

/** What a ledger tells the other windows (operationWindows.ts), as it happens. */
export interface LedgerTalk {
    /** One of this window's runs began, reported or ended; `urgent` for a beginning or an end. */
    readonly ran: (run: SharedRun, urgent: boolean) => void;
    /** An outcome has been on screen here. */
    readonly seen: (address: string, id: string) => void;
    /** An outcome was put away by hand. */
    readonly away: (address: string, id: string) => void;
    /** A run taken over from a closed window had nothing to follow it, and went with that window. */
    readonly gone: (address: string, id: string) => void;
    /** The scopes this window's views watch now. */
    readonly watching: (scopes: readonly string[]) => void;
}

/** Where a run is filed: the sandbox it is stamped with, its key, and the address the two make. */
export interface Place {
    readonly stamp: string | undefined;
    readonly key: string;
    readonly address: string;
}

const SEPARATOR = `\u0000`;
/**
 * The first segment of a key that is the account's rather than a sandbox's (a plan change, an account export): filed
 * once for every sandbox, so billing reached from any of them reads the same move and none of them can start a second.
 */
export const ACCOUNT_SCOPE = `account`;
const ACCOUNT_STAMP = `\u0001${ACCOUNT_SCOPE}`;
const accountKey = (key: string): boolean => key === ACCOUNT_SCOPE || key.startsWith(`${ACCOUNT_SCOPE}/`);

/** Where `key` is filed for `sandboxId`, by default the sandbox on screen. */
export const placeOf = (
    key: string,
    // A run is stamped with the sandbox the reader started it on, unless its starter names one
    sandboxId: string | undefined = activeSandboxId.value,
): Place => {
    const stamp = accountKey(key) ? ACCOUNT_STAMP : sandboxId;
    return { stamp, key, address: `${stamp ?? ``}${SEPARATOR}${key}` };
};

/** Whether a run stamped `stamp` is `sandboxId`'s to show: begun on it, or the account's, which is on every sandbox. */
export const showsOn = (stamp: string | undefined, sandboxId: string): boolean => stamp === sandboxId || stamp === ACCOUNT_STAMP;

/** Whether `address` is `scope` or under it. */
export const within = (scope: string, address: string): boolean => address === scope || address.startsWith(`${scope}/`);

// The sandbox to look in for the work a run stands for: an account run's is whichever the reader is on.
// An account-wide run belongs to no sandbox, so its work is looked for on the one on screen
const sandboxOf = (stamp: string | undefined): string | undefined => (stamp === ACCOUNT_STAMP ? activeSandboxId.value : stamp);
// The sandbox that keeps the record of a run stamped so: its own. An account's run belongs to no sandbox, and has none.
const recordSandbox = (stamp: string | undefined): string | undefined => (stamp === ACCOUNT_STAMP ? undefined : stamp);

// The most of a run's output kept: a build that prints for an hour must not grow a view's memory for an hour.
const LINES_KEPT = 500;

// SAFETY: a run is only ever read back under the key it was filed under, and a typed key (operationKeys.ts) makes every
// starter and reader of one key name the same types; a plain string key is as typed as the caller says, as it always was.
const typed = <T, F extends OperationFailure, P>(entry: LedgerEntry): Operation<T, F, P> => entry as Operation<T, F, P>;

// What a start came to, its types erased, as the ledger answers its lanes.
type Start = OperationStart<unknown, OperationFailure, unknown>;
// The run a start's answer names, whichever it was.
// SAFETY: every run a ledger's start answers with is one of its own entries, typed for its starter on the way out.
const runOfStart = (start: Start): LedgerEntry => (start.kind === `refused` ? start.running : start.run) as LedgerEntry;

// A start waiting behind the run going, in its lane.
interface Waiting {
    /** Begins its run, answering once it ends; a later `coalesce` start that takes its place replaces this. */
    go: () => Promise<Start>;
    /** Answers its starter with what its own start came to. */
    answer: (start: Start) => void;
    /** Answers its starter `joined`, should another start take its place. */
    join: (run: LedgerEntry) => void;
    /** The starters whose place it took. */
    readonly joined: ((run: LedgerEntry) => void)[];
}

// What waits on one address: queued starts in order, and coalesced ones waiting on the run going.
interface Lane {
    readonly waiting: Waiting[];
    /** Handed the run's end, or undefined where it went with no end (its window closed, nothing to follow it). */
    readonly joiners: ((ended: LedgerEntry | undefined) => void)[];
}

// What a starter is handed, made of what its start came to where the run ends: a start answers in the very microtask
// its run is filed as ended, as it always has, rather than some ticks later through a chain of `then`s.
type Answer<T, F extends OperationFailure, P, R> = (start: OperationStart<T, F, P>) => R;

// How a start that does not turn away waits: in order, in the place of the last one waiting, or (work found again) only
// ever joined to the run going.
type Behind = `queue` | `coalesce` | `follow`;

// A run as it is first filed: from now, or on from where work found again had got (`seed`).
const firstEntry = <T, F extends OperationFailure, P>(place: Place, options: RunOptions<T, F, P>, hub: string | undefined, owner: string, order: number, seed: RunSeed): LedgerEntry => ({
    key: place.key,
    what: options.what,
    tag: options.tag,
    state: `running`,
    lines: seed.lines ?? [],
    progress: options.progress ?? seed.progress,
    value: undefined,
    failure: undefined,
    startedAt: seed.startedAt ?? Date.now(),
    endedAt: undefined,
    expectedMs: options.expectedMs,
    giveUpMs: options.giveUpMs,
    order: seed.order ?? order,
    sandboxId: place.stamp,
    seen: false,
    kept: options.keep === true,
    owner,
    id: `${owner}:${order}`,
    record: seed.record,
    hub,
    machines: options.machines,
    endsInRestart: options.endsInRestart,
});

// SAFETY: a start's answer names a run filed under the key its starter named, whose types that starter's key fixes.
const typedStart = <T, F extends OperationFailure, P>(start: Start): OperationStart<T, F, P> => start as OperationStart<T, F, P>;

/** A window's ledger. operations.ts holds this window's; a suite makes several to stand for several windows. */
export class OperationLedger {
    /** Keyed `<sandbox>\0<key>`. Each entry is replaced whole on every change, so a reader tracks the map, not the entry. */
    readonly entries = shallowReactive(new Map<string, LedgerEntry>());
    // How many mounted views watch each scope (a key, and every key under `<key>/`). Not reactive: read only when a run ends.
    private readonly watching = new Map<string, number>();
    private readonly lanes = new Map<string, Lane>();
    // Runs taken over from a closed window, shown running while this window looks for their work to follow.
    private readonly adopting = new Map<string, LedgerEntry>();
    private order = 0;
    private talk: LedgerTalk | undefined;
    private elsewhere: (address: string) => boolean = () => false;
    private records: LedgerRecords | undefined;

    /** `window` is this window's id. */
    constructor(readonly window: string) {}

    /**
     * Starts `options.task` under `place`, or, with a run already going there, does what `options.busy` says. Answers
     * what the start came to, made into what its starter takes (`answer`), once the run it names has ended, or at once
     * when refused. Never throws.
     */
    start<T, F extends OperationFailure, P, R>(place: Place, options: RunOptions<T, F, P>, context: StartContext, answer: Answer<T, F, P, R>): Promise<R> {
        return this.arrange(place, options, context, false, answer);
    }

    /** Puts an ended run's outcome away. A running one stays: the work has not stopped because a notice was closed. */
    dismiss(address: string): void {
        const here = this.entries.get(address);
        if (here !== undefined && here.state !== `running`) {
            this.drop(address);
            this.talk?.away(address, here.id);
        }
    }

    /** A view comes onto the screen over `address` (a key, and every key under it): what already ended there is now seen. */
    watch(address: string): void {
        const count = this.watching.get(address) ?? 0;
        this.watching.set(address, count + 1);
        if (count === 0) {
            this.talk?.watching([...this.watching.keys()]);
        }
        for (const [at, entry] of this.entries) {
            if (within(address, at) && entry.state !== `running` && !entry.seen) {
                this.markSeen(at, entry);
            }
        }
    }

    /** A view leaves: once nobody watches a scope, the outcomes read there are put away. Running work stays, unseen too. */
    unwatch(address: string): void {
        const left = (this.watching.get(address) ?? 1) - 1;
        if (left > 0) {
            this.watching.set(address, left);
            return;
        }
        this.watching.delete(address);
        this.talk?.watching([...this.watching.keys()]);
        // Read without following: a view leaves inside its parent's render, which would otherwise draw again on every run
        // anywhere from here on.
        for (const [at, entry] of toRaw(this.entries)) {
            if (within(address, at) && entry.state !== `running` && entry.seen && !entry.kept && !this.watchedHere(at)) {
                this.drop(at);
            }
        }
    }

    /** Asks every family that can find its work again (operationKeys.ts) what still goes in `sandboxId`, and follows it. */
    async reattach(sandboxId: string, signal: AbortSignal): Promise<void> {
        const follow = <T, F extends OperationFailure, P>(key: OperationKey<T, F, P>, options: RunOptions<T, F, P>): void => {
            void this.arrange(placeOf(key.key, sandboxId), options, {}, true, (start) => start);
        };
        // Each family's look is its own: one that fails, however it fails, keeps none of the others from following theirs.
        const ask = async (look: (look: ReattachLook) => Promise<void>): Promise<void> => {
            try {
                await look({ sandboxId, signal, follow });
            } catch (cause) {
                console.warn(`operations: could not look for work going in ${sandboxId}`, cause);
            }
        };
        await Promise.all([...reattachLooks().map(ask), this.findRecords(sandboxId, signal, true)]);
    }

    /** Backs the runs that ask for it with the sandbox's records, through `doors` (operationRecords.ts). */
    keepRecords(doors: RecordDoors): void {
        this.records = new LedgerRecords(doors);
    }

    /**
     * Files every running record under a declared scope in `sandboxId` as a run, as it is claimed, until `signal` aborts:
     * work started on another computer is busy here too. For the session's runner, beside `reattach`.
     */
    followRecords(sandboxId: string, signal: AbortSignal): Promise<void> {
        return this.findRecords(sandboxId, signal, false);
    }

    /** Test seam: everything filed and waited on, gone. */
    forget(): void {
        this.entries.clear();
        this.watching.clear();
        this.lanes.clear();
        this.adopting.clear();
    }

    // THE OTHER WINDOWS' SIDE (operationWindows.ts).

    /** Where this ledger says what changes. */
    tellWindows(talk: LedgerTalk, watchedElsewhere: (address: string) => boolean): void {
        this.talk = talk;
        this.elsewhere = watchedElsewhere;
    }

    /** This window's own runs, for a window that has just arrived. */
    own(): readonly SharedRun[] {
        return [...this.entries].filter(([, entry]) => entry.owner === this.window).map(([address, entry]) => ({ ...entry, address }));
    }

    scopes(): readonly string[] {
        return [...this.watching.keys()];
    }

    /** Another window's run, as that window last said it. */
    heard(run: SharedRun): void {
        const { address } = run;
        const here = this.entries.get(address);
        // This window's own run is the one it shows; an older run than the one shown is news of nothing.
        const ours = here?.owner === this.window && here.state === `running` && !this.adopting.has(address);
        if (ours || (here !== undefined && here.id !== run.id && here.order > run.order)) {
            return;
        }
        this.order = Math.max(this.order, run.order);
        this.adopting.delete(address);
        const seen = here?.id === run.id && here.seen;
        // The owner mirrors its run's restart; what this window keeps of it is only one left expected as the run ended.
        if (here?.state === `running` && run.state !== `running`) {
            mirrorRestart(here, run, false);
        }
        this.entries.set(address, { ...run, seen });
        if (run.state !== `running` && !seen && this.watchedHere(address)) {
            this.markSeen(address, run);
        }
        this.advance(address);
    }

    /** An outcome was on screen in another window. Seen there is seen: a copy no view here shows has nothing to wait for. */
    seenElsewhere(address: string, id: string): void {
        const here = this.entries.get(address);
        if (here?.id !== id || here.state === `running`) {
            return;
        }
        if (!here.kept && !this.watchedHere(address)) {
            this.drop(address);
        } else if (!here.seen) {
            this.entries.set(address, { ...here, seen: true });
        }
    }

    /** An outcome put away by hand in another window, or a run that went with its window: put away here too. */
    putAway(address: string, id: string, running: boolean): void {
        const here = this.entries.get(address);
        if (here?.id === id && (running || here.state !== `running`)) {
            this.drop(address);
        }
    }

    /** `window` closed: its running runs pass to `adopter` to follow, or, with none, go with it. */
    left(window: string, adopter: string | undefined): void {
        const theirs = [...this.entries].filter(([, entry]) => entry.owner === window && entry.state === `running`);
        for (const [address, entry] of theirs) {
            if (adopter === undefined) {
                this.drop(address);
                continue;
            }
            const orphan = { ...entry, owner: adopter };
            this.entries.set(address, orphan);
            if (adopter === this.window) {
                this.adopting.set(address, orphan);
            }
        }
        if (adopter === this.window && theirs.length > 0) {
            void this.adopt(theirs.map(([address]) => address));
        }
    }

    // THE WORKINGS.

    private watchedHere(address: string): boolean {
        return [...this.watching.keys()].some((scope) => within(scope, address));
    }

    // Every change to what a run is goes through here: filed, told to the other windows if it is this window's, and
    // whatever waits on its address moved on if it is no longer running.
    private file(address: string, entry: LedgerEntry, urgent: boolean): void {
        const before = this.entries.get(address);
        if (before?.endsInRestart !== entry.endsInRestart || before?.state !== entry.state) {
            mirrorRestart(before, entry, entry.state === `running`);
        }
        this.entries.set(address, entry);
        if (entry.owner === this.window) {
            this.talk?.ran({ ...entry, address }, urgent);
        }
        this.advance(address);
    }

    private drop(address: string): void {
        this.entries.delete(address);
        this.adopting.delete(address);
        this.advance(address);
    }

    private markSeen(address: string, entry: LedgerEntry): void {
        this.entries.set(address, { ...entry, seen: true });
        this.talk?.seen(address, entry.id);
    }

    private arrange<T, F extends OperationFailure, P, R>(
        place: Place,
        options: RunOptions<T, F, P>,
        context: StartContext,
        follow: boolean,
        answer: Answer<T, F, P, R>,
        seed?: RunSeed,
    ): Promise<R> {
        const current = this.entries.get(place.address);
        const orphan = this.adopting.get(place.address);
        // A closed window's run found again: followed from here on, keeping its clock and what it printed.
        if (follow && orphan !== undefined && current === orphan) {
            this.adopting.delete(place.address);
            return this.begin(place, options, context, answer, orphan);
        }
        if (current?.state !== `running`) {
            return this.begin(place, options, context, answer, seed);
        }
        // Work found again is never followed twice, nor put in the place of a start that waits.
        const how = follow ? `follow` : (options.busy ?? `refuse`);
        if (how === `refuse`) {
            return Promise.resolve(answer({ kind: `refused`, running: typed(current) }));
        }
        return new Promise((resolve) => {
            const go = (): Promise<Start> => this.begin(place, options, context, (start) => start);
            const again = (): Promise<OperationStart<T, F, P>> => this.arrange(place, options, context, follow, (start) => start, seed);
            this.behind(place.address, how, go, again, (start) => resolve(answer(start)));
        });
    }

    // A start under a busy key that does not turn away: queued behind the run going, or joined to it.
    private behind<T, F extends OperationFailure, P>(
        address: string,
        how: Behind,
        go: () => Promise<Start>,
        again: () => Promise<OperationStart<T, F, P>>,
        answer: (start: OperationStart<T, F, P>) => void,
    ): void {
        const lane = this.lanes.get(address) ?? { waiting: [], joiners: [] };
        this.lanes.set(address, lane);
        const told = (start: Start): void => answer(typedStart(start));
        const join = (ended: LedgerEntry): void => answer({ kind: `joined`, run: typed(ended) });
        const last = lane.waiting.at(-1);
        if (how === `queue`) {
            lane.waiting.push({ go, answer: told, join, joined: [] });
        } else if (how === `coalesce` && last !== undefined) {
            last.joined.push(last.join);
            Object.assign(last, { go, answer: told, join });
        } else {
            // Joined to the run going; should it go with no end, the start is made again.
            lane.joiners.push((ended) => (ended === undefined ? void again().then(answer) : join(ended)));
        }
    }

    // The run at `address` is no longer running: the starts joined to it hear its end, then the first queued one begins.
    private advance(address: string): void {
        const lane = this.lanes.get(address);
        if (lane === undefined || this.entries.get(address)?.state === `running`) {
            return;
        }
        const ended = this.entries.get(address);
        for (const join of lane.joiners.splice(0)) {
            join(ended);
        }
        // A joiner whose run went with no end may have begun its own just now; the queue waits on that one.
        const next = this.entries.get(address)?.state === `running` ? undefined : lane.waiting.shift();
        if (lane.waiting.length === 0 && lane.joiners.length === 0) {
            this.lanes.delete(address);
        }
        if (next !== undefined) {
            void next.go().then((start) => {
                next.answer(start);
                for (const join of next.joined) {
                    join(runOfStart(start));
                }
            });
        }
    }

    // Runs `options.task` under `place` from now (or on from where a run found again had got, `seed`), and answers what
    // the start came to, made into what its starter takes (`answer`) in the microtask it is known in: a run's end, or at
    // once a refusal by the sandbox's record of a run going elsewhere.
    private begin<T, F extends OperationFailure, P, R>(place: Place, options: RunOptions<T, F, P>, context: StartContext, answer: Answer<T, F, P, R>, seed?: RunSeed): Promise<R> {
        return new Promise((resolve) => {
            void this.run(place, options, context, (start) => resolve(answer(start)), seed);
        });
    }

    // The run itself, telling `say` once what its start came to.
    private async run<T, F extends OperationFailure, P>(
        place: Place,
        options: RunOptions<T, F, P>,
        context: StartContext,
        say: (start: OperationStart<T, F, P>) => void,
        seed?: RunSeed,
    ): Promise<void> {
        const { address } = place;
        this.order += 1;
        let entry = firstEntry(place, options, context.hub, this.window, this.order, seed ?? {});
        this.file(address, entry, true);
        // Writes land only while this run is still the one filed there; one put away by a test seam writes nowhere.
        const update = (patch: Partial<LedgerEntry>, urgent = false): void => {
            if (entry.state !== `running`) {
                return;
            }
            const current = this.entries.get(address) === entry;
            entry = { ...entry, ...patch };
            if (current) {
                this.file(address, entry, urgent);
            }
        };
        // Work the sandbox keeps a record of claims its key there first: whether this start runs its own task, or gives
        // way to the run already going elsewhere, which it follows instead. Only then: the press is held from the first moment.
        // Any other starts its task in this very microtask, as every run did.
        const claiming = seed === undefined ? this.claim(place, options, update) : undefined;
        const claimed = claiming === undefined ? OWN : await claiming;
        const own = claimed.kind === `own` ? options : claimed.follow.options;
        const held = claimed.kind === `own` ? claimed.held : undefined;
        if (claimed.kind === `refused`) {
            say({ kind: `refused`, running: typed(entry) });
        }
        const abort = new AbortController();
        const report: OperationReport<P> = {
            line: (text) => {
                update({ lines: [...entry.lines, text].slice(-LINES_KEPT) });
                held?.line(text);
            },
            progress: (next) => {
                // SAFETY: a run's progress is only ever written through its own report, whose P this is.
                update({ progress: folds(next) ? next(entry.progress as P | undefined) : next });
                held?.progressed(entry.progress);
            },
            lines: () => entry.lines,
            facts: (next) => update(next),
            signal: abort.signal,
            undertaking: held?.undertaking,
        };
        // The task's own promise is awaited here, so its end is filed in the microtask it settles in.
        // A task that throws before its first step answers fails the run like one that rejects.
        let race: TaskRace<T> | undefined;
        let outcome: TaskOutcome<T>;
        let thrown: unknown;
        try {
            race = raceTask(own, report, abort);
            outcome = { state: `done`, value: await race.run };
        } catch (error) {
            thrown = error;
            outcome = { state: `failed`, failure: sentence(own.failed) ? noticeFrom(error, own.failed) : own.failed(error, entry.lines) };
        } finally {
            race?.clear();
        }
        void held?.settle(outcomeOf(outcome));
        // Seen where a view here shows it; a receipt only where no view in any window does.
        const here = this.watchedHere(address);
        update({ ...outcome, ...factsAfter(entry, thrown), endedAt: Date.now(), seen: here }, true);
        if (here) {
            this.talk?.seen(address, entry.id);
        } else if (!this.elsewhere(address) && own.quiet !== true) {
            announce(typed<T, F, P>(entry), own, context.back);
        }
        if (claimed.kind !== `refused`) {
            say({ kind: claimed.kind === `joined` ? `joined` : `ran`, run: typed(entry) });
        }
    }

    // A start's claim of its key in the sandbox's records, where it asks for one and its sandbox keeps them (undefined
    // where not); `retell` takes the face of a run going elsewhere that it gives way to.
    private claim<T, F extends OperationFailure, P>(
        place: Place,
        options: RunOptions<T, F, P>,
        retell: (patch: Partial<LedgerEntry>) => void,
    ): Promise<Claimed<T, F, P>> | undefined {
        const sandboxId = options.record === undefined ? undefined : recordSandbox(place.stamp);
        return this.records?.keeps(sandboxId) === true ? this.records.claimFor(sandboxId, place.key, options, retell) : undefined;
    }

    // Files the running records under the declared scopes in `sandboxId` as runs following them (operationRecords.ts):
    // once (`once`, for a look), or on every move until `signal` aborts. A record this window already shows, running or
    // ended, is left as it is; a closed window's run it stands for is taken up from where that window left it.
    private findRecords(sandboxId: string, signal: AbortSignal, once: boolean): Promise<void> {
        const records = this.records;
        if (records?.keeps(sandboxId) !== true) {
            return Promise.resolve();
        }
        return records.find(
            sandboxId,
            signal,
            (record, readAt) => {
                const place = placeOf(record.key, sandboxId);
                const here = this.entries.get(place.address);
                const orphan = this.adopting.get(place.address);
                if (place.stamp !== sandboxId || (here !== undefined && here !== orphan && (here.state === `running` || here.record === record.id))) {
                    return;
                }
                const { options, seed } = records.follow(sandboxId, record, readAt);
                void this.arrange(place, options, {}, true, (start) => start, seed);
            },
            once,
        );
    }

    // Takes over a closed window's running runs: each family is asked what still goes, and a run none follows goes.
    private async adopt(addresses: readonly string[]): Promise<void> {
        const sandboxes = new Set(addresses.map((address) => sandboxOf(this.entries.get(address)?.sandboxId)));
        const look = new AbortController();
        await Promise.all([...sandboxes].flatMap((id) => (id === undefined ? [] : [this.reattach(id, look.signal)])));
        for (const address of addresses) {
            const orphan = this.adopting.get(address);
            if (orphan !== undefined && this.entries.get(address) === orphan) {
                this.drop(address);
                this.talk?.gone(address, orphan.id);
            }
        }
    }
}
