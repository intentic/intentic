import type { ComputedRef, MaybeRefOrGetter } from "vue";
import type { Disposable } from "../disposable.js";

// WORK THAT OUTLIVES THE VIEW IT WAS STARTED IN (`api.operations`, 2.76.0). A press whose work takes a while (a runner
// registration, a push that runs a hook) used to be followed by the view it was pressed in, or by a store each extension
// wrote for itself. Closing the view lost the answer, a view opened again offered the press as if nothing ran, and a
// second window ran it twice. The host files such work in the editor's own operations ledger instead: one run per key,
// kept per sandbox, seen in every window, and answered with a receipt when it ends while no view watches it.
//
// Every key is the extension's own. The host files it under the extension's namespace, so no extension reads or starts
// another's runs or the editor's, and every key an extension is handed back is its own again.
//
// A run kept by the window alone ends with the page: a reload, another browser or another computer never heard of it.
// Work that takes minutes asks the sandbox to keep a record of it as well (`record`, 2.77.0): see OperationRecord. Where
// that work is one sandbox request, the task names the record on it (`report.undertaking`, 2.79.0), and the sandbox
// settles the record with the request's answer or refusal whatever became of the page.

// How a run that failed reads: the app's own sentence, and the cause where it says more. The receipt raised for a run
// nobody watched end says these two.
export interface OperationNotice {
    readonly title: string;
    readonly detail?: string | undefined;
}

// What a run fails with: a notice, or a richer shape of the extension's own that carries one (`{ notice, command }`).
export type OperationFailure = OperationNotice | { readonly notice: OperationNotice };

export type OperationState = "running" | "done" | "failed";

// One run, running or ended, as every reader of its key is handed it. Replaced whole on every change, so a computed
// that reads it follows it.
export interface OperationRun<T = unknown, F extends OperationFailure = OperationNotice, P = string> {
    // The extension's own key, as it was started under.
    readonly key: string;
    // Present tense: "Adding runner omen". Says what runs where a list of runs is drawn.
    readonly what: string;
    // The starter's own word for which of its acts this is, where one subject takes several (the branch a push was for).
    readonly tag: string | undefined;
    readonly state: OperationState;
    // The work's own output as it streamed, kept after a failure as the record of how far it got; the newest 500.
    readonly lines: readonly string[];
    // Where it is now, for work that reports a step rather than, or beside, a log.
    readonly progress: P | undefined;
    readonly value: T | undefined;
    readonly failure: F | undefined;
    readonly startedAt: number;
    readonly endedAt: number | undefined;
    // How long it should take and when the host gives up on it, as its starter declared.
    readonly expectedMs: number | undefined;
    readonly giveUpMs: number | undefined;
}

// What a run's task is handed, in place of a component's own refs.
export interface OperationReport<P = string> {
    // Appends one line of the work's own output.
    readonly line: (text: string) => void;
    // Replaces where it is now, or folds the next step into it.
    readonly progress: (next: P | ((previous: P | undefined) => P)) => void;
    // The lines heard so far.
    readonly lines: () => readonly string[];
    // Aborted when the host gives up on the run (`giveUpMs`): work that can stop, stops.
    readonly signal: AbortSignal;
    // The run's record (`record`, 2.79.0), for the one sandbox request whose answer is the work's own: pass it with
    // `recordedCall(report.undertaking)` as that call's options. The sandbox then holds the record while it serves the
    // request and settles it with the answer, or with the refusal under `failed`'s sentence, so a page reloaded
    // meanwhile reads how it ended; the page's own end changes nothing meanwhile, and the call waits for its answer
    // however long the work takes. Undefined where the run has no record, or the host or sandbox serves none: the call
    // goes out as any other.
    readonly undertaking?: string | undefined;
}

// A sandbox call's options naming the record whose work it does (`OperationReport.undertaking`, 2.79.0):
// `api.sandbox.rpc.system.registerDeviceCiRunner(input, recordedCall(report.undertaking))`. With no record, no options
// that change the call. A route that serves records holds and settles it; any other leaves it unread, so naming it on a
// request that is only part of the work settles nothing early.
export const recordedCall = (undertaking: string | undefined): { readonly context?: Record<never, never> } => {
    const context = { undertaking };
    return undertaking === undefined ? {} : { context };
};

// A run the sandbox keeps a record of (`OperationOptions.record`, 2.77.0). The start claims its key in the sandbox
// first, so the same key started from a reload, another browser or another computer meets this run as busy (its BusyMode
// says what then happens) instead of running beside it. While the task runs the window renews the claim and tells the
// sandbox its progress and lines; its end settles the record. Every other window of the extension, a reloaded page
// included, is handed the run as running, with that progress and those lines, and its end once the record settles.
//
// Such a run's value and progress travel as plain JSON (a value that cannot is kept by its own window only). A run
// handed over from a record fails with the notice its starter's failure carried (`{ title, detail }`): a richer failure
// shape stays with the window that ran the task. A host or sandbox that keeps no records runs it as the window's own.
export interface OperationRecord {
    // How long the record stays running once its window stops renewing it (a reload, a closed lid) before the sandbox
    // lets it go as abandoned and the key can be started again; 30 seconds unless said, 5 seconds to 30 minutes
    // (OPERATION_RECORD_LEASE_MS). Name
    // how long the work could still be going without the page: short for work the page drives step by step, up to the
    // work's own ceiling for one request the sandbox serves to its end whether or not the page is there. Since 2.79.0
    // such a request names the record instead (`report.undertaking`), which holds it for as long as it is served.
    readonly leaseMs?: number | undefined;
    // The sentence a refusal reads with where the sandbox settles the record itself (2.79.0): a request naming it
    // (`report.undertaking`) that was refused, its message the detail. The run's `failed` sentence where that is one,
    // else its `what`.
    readonly failed?: string | undefined;
}

// The bounds the sandbox holds a record's lease to (`OperationRecord.leaseMs`, 2.77.0): what it takes unless told, and
// the least and the most it takes. The host holds a lease said outside them to the nearer bound. They are the sandbox's
// own (UNDERTAKING_LEASE_* in @intentic/sandbox-contract/schemas/undertakings).
export const OPERATION_RECORD_LEASE_MS = { default: 30_000, least: 5_000, most: 30 * 60_000 } as const;

// What a start does when a run under its key is already going, in this window or another.
// refuse: nothing starts, and the start answers `refused` with the run in its way. The default.
// queue: runs once the run going, and every start queued before it, has ended.
// coalesce: is the same work. It joins the run going and answers with its end, or takes the place of a start already
// waiting behind it (the latest wins), and both answer with the end of the run this one becomes.
export type BusyMode = "refuse" | "queue" | "coalesce";

export interface OperationOptions<T, F extends OperationFailure = OperationNotice, P = string> {
    // Present tense, for a list of runs while it runs and the receipt's fallback after: "Adding runner omen".
    readonly what: string;
    readonly tag?: string | undefined;
    // Where it starts, for progress drawn from the first moment ("Adding omen: this takes a few minutes").
    readonly progress?: P | undefined;
    // The sentence for a failure (the run's failure is then `{ title, detail }`, the cause's message as its detail), or a
    // function making the extension's own shape from what the task threw and the lines it printed. A throw of something
    // that is not an Error arrives as one, its text the message.
    readonly failed: ((error: Error, lines: readonly string[]) => F) | (OperationNotice extends F ? string : never);
    // The work. What it answers is the run's value; what it throws is made its failure. Runs to its end whether or not a
    // view is open: it belongs to the window, not to the view.
    readonly task: (report: OperationReport<P>) => Promise<T>;
    // Past tense, for the receipt raised when it ends with no view watching: "Runner omen added". Undefined falls back to
    // `what` said as done.
    readonly done?: ((value: T) => string | undefined) | undefined;
    // No receipt: for work whose end shows itself where the reader is anyway.
    readonly quiet?: boolean | undefined;
    // No receipt for this outcome: the work went on somewhere that tells its own end, or was let go.
    readonly quietWhen?: ((value: T) => boolean) | undefined;
    // Kept until put away by hand (`dismiss`), even once read: for an answer that can never be asked for again.
    readonly keep?: boolean | undefined;
    // What happens when a run under the key is already going; `refuse` unless said.
    readonly busy?: BusyMode | undefined;
    // How long it should take, for a progress readout; undefined where nothing can say.
    readonly expectedMs?: number | undefined;
    // When the host stops waiting: the task's signal aborts and the run fails with `failed`'s answer.
    readonly giveUpMs?: number | undefined;
    // Kept by the sandbox as well as the window, so a reload or another computer finds it still going (2.77.0).
    readonly record?: OperationRecord | undefined;
}

// What a start came to. Every answer but `refused` comes once the run it names has ended.
export type OperationStart<T = unknown, F extends OperationFailure = OperationNotice, P = string> =
    // Its own task ran (at once, or after the runs ahead of it), and ended so.
    | { readonly kind: "ran"; readonly run: OperationRun<T, F, P> }
    // `coalesce`: another start's run answered for it; its own task never ran.
    | { readonly kind: "joined"; readonly run: OperationRun<T, F, P> }
    // `refuse`: a run under the key was going, here or in another window. Nothing started.
    | { readonly kind: "refused"; readonly running: OperationRun<T, F, P> };

declare const RUN_TYPES: unique symbol;

interface RunTypes<T, F, P> {
    readonly value: T;
    readonly failure: F;
    readonly progress: P;
}

// One key, carrying the types of every run filed under it, so the starter and every reader of the key name the same
// ones. Made by `operationKey`; a plain string works everywhere a typed key does.
export interface OperationKey<T = unknown, F extends OperationFailure = OperationNotice, P = string> {
    readonly key: string;
    // Never present: it only makes a key for one run's types unassignable to a key for another's.
    readonly [RUN_TYPES]?: (run: RunTypes<T, F, P>) => RunTypes<T, F, P>;
}

export type AnyOperationKey<T = unknown, F extends OperationFailure = OperationNotice, P = string> = string | OperationKey<T, F, P>;

/**
 * Declares a family of keys whose runs hold a `T`, fail with an `F` and report a `P`, each key built from `path`'s
 * parameters. The empty first call lets the types be written while the parameters are inferred:
 *
 *     export const PUSH = operationKey<PushRun>()((repo: string) => `push/${repo}`);
 *     api.operations.use(() => PUSH(repo.value))   // its run is an OperationRun<PushRun>
 *
 * A key is a path: `under("push")` reads every run whose key is `push` or starts with `push/`.
 */
export const operationKey =
    <T, F extends OperationFailure = OperationNotice, P = string>() =>
    <A extends readonly unknown[]>(path: (...args: A) => string): ((...args: A) => OperationKey<T, F, P>) =>
    (...args: A): OperationKey<T, F, P> => ({ key: path(...args) });

// A view's door to the one run behind a key (`operations.use`), watching it for as long as the view lives.
export interface OperationView<T, F extends OperationFailure = OperationNotice, P = string> {
    // The run, running or ended and not yet put away.
    readonly run: ComputedRef<OperationRun<T, F, P> | undefined>;
    readonly busy: ComputedRef<boolean>;
    readonly lines: ComputedRef<readonly string[]>;
    readonly progress: ComputedRef<P | undefined>;
    readonly failure: ComputedRef<F | undefined>;
    // The answer of a run that ended well, until it is put away.
    readonly value: ComputedRef<T | undefined>;
    // Starts the run under the view's key; what the start came to, once the run it names has ended.
    readonly start: (options: OperationOptions<T, F, P>) => Promise<OperationStart<T, F, P>>;
    readonly dismiss: () => void;
}

// `api.operations`: the extension's runs on the sandbox on screen. Every read is reactive inside a computed.
//
// A run that ends while a view watches its key is seen there, and is put away once the last view watching it goes. One
// that ends with no view watching, in any window, raises a receipt (unless `quiet`) and waits for the next view that
// watches it. Running work is never put away.
export interface OperationsApi {
    // Starts `options.task` under `key`, unless a run under it is already going (here or in another window), in which
    // case it does what `options.busy` says. Never throws: a failure is kept as the run's outcome.
    start<T, F extends OperationFailure = OperationNotice, P = string>(
        key: AnyOperationKey<T, F, P>,
        options: OperationOptions<T, F, P>,
    ): Promise<OperationStart<T, F, P>>;
    // The run behind `key`, running or ended and not yet put away.
    at<T = unknown, F extends OperationFailure = OperationNotice, P = string>(key: AnyOperationKey<T, F, P>): OperationRun<T, F, P> | undefined;
    // Every run under `scope` (the key itself and every key below `<scope>/`), oldest first.
    under<T = unknown, F extends OperationFailure = OperationNotice, P = string>(scope: string): readonly OperationRun<T, F, P>[];
    // Whether anything under `scope` is running.
    running(scope: string): boolean;
    // Puts an ended run away, in every window. A running one stays: closing a notice does not stop the work.
    dismiss(key: AnyOperationKey): void;
    // Watches `scope` (a key, and every key below it): call it where a view sets up, and it watches until the view goes.
    // Called outside one, it watches until disposed, and at the latest until the extension is switched off.
    watch(scope: MaybeRefOrGetter<string>): Disposable;
    // A view's door to the one run behind `key`, watched for as long as the view lives. Call it where a view sets up.
    use<T = void, F extends OperationFailure = OperationNotice, P = string>(key: MaybeRefOrGetter<AnyOperationKey<T, F, P>>): OperationView<T, F, P>;
}
