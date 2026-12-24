import type { NoticeModel } from "@intentic/ui/async";
import { t } from "@intentic/ui/i18n";
import type { Expectation } from "../../components/progress/progress";
import { RestartUnsettled, type RunFacts } from "./operationFacts";
import type { RecordBacking } from "./operationRecords";
import { useNotifications } from "../notifications/notifications";

// ONE RUN: what a starter hands the ledger (RunOptions), what any reader is handed back (Operation), what a start came to
// (OperationStart), and the task itself raced against its give-up. Where runs are filed, and in which window, is the
// ledger's (operationLedger.ts).

export type OperationState = `running` | `done` | `failed`;

/** The app's own sentence for a failure, or a view's richer shape that carries one. */
export type OperationFailure = NoticeModel | { readonly notice: NoticeModel };

export interface Operation<T = unknown, F extends OperationFailure = NoticeModel, P = string> extends RunFacts {
    readonly key: string;
    /** Present tense, as a hub row says it: "Adding runner omen". */
    readonly what: string;
    /** The starter's own word for which of its acts this is, where one subject takes several (a container's verbs). */
    readonly tag: string | undefined;
    readonly state: OperationState;
    /** The work's own output, as it streamed; kept after a failure as the record of how far it got. */
    readonly lines: readonly string[];
    /** Where it is now, for work that reports a step (a line, a stage card) rather than, or beside, a log. */
    readonly progress: P | undefined;
    readonly value: T | undefined;
    readonly failure: F | undefined;
    readonly startedAt: number;
    readonly endedAt: number | undefined;
    /** How long it should take, as its starter declared; undefined where nothing can say. */
    readonly expectedMs: number | undefined;
    /** When the ledger stops waiting on it and ends it as failed; undefined for work that never gives up by itself. */
    readonly giveUpMs: number | undefined;
    /** Start order across the ledger: two runs begun in one millisecond still have a newer one. */
    readonly order: number;
}

/** The error a run's `failed` is handed when the ledger gave up on it: its message says after how long. */
export class OperationGaveUp extends Error {
    constructor(readonly afterMs: number) {
        super(t(`shell.operations.gaveUp`, { seconds: Math.round(afterMs / 1000) }));
    }
}

/** What the task is handed to report through, in place of a component's own refs. */
export interface OperationReport<P = string> {
    /** Appends one line of the work's own output. */
    readonly line: (text: string) => void;
    /** Replaces where it is now, or folds the next step into it. */
    readonly progress: (next: P | ((previous: P | undefined) => P)) => void;
    /** The lines heard so far. */
    readonly lines: () => readonly string[];
    /** Replaces what the run says of itself (its `what`, operationFacts.ts), where that changes as it goes: only what is named. */
    readonly facts: (next: RunFacts & { readonly what?: string }) => void;
    /** Aborted when the ledger gives up on the run (RunOptions.giveUpMs): work that can stop, stops. */
    readonly signal: AbortSignal;
    /**
     * The run's record (RunOptions.record), for the one sandbox request whose answer is the work's own to name
     * (`SandboxCallContext.undertaking`): the daemon then holds the record while it serves that request and settles it
     * with the answer or refusal, so a window that reloaded meanwhile reads how it ended. Undefined where the run has no
     * record, or the sandbox serves none.
     */
    readonly undertaking?: string | undefined;
}

/** What a start does when a run under its key is already going, in this window or another. */
export type BusyMode =
    /** Turned away: nothing starts, and the start answers `refused` with the run in its way. The default. */
    | `refuse`
    /** Waits its turn: runs once the run going, and every start queued before it, has ended. */
    | `queue`
    /**
     * Is the same work: joins the run going and answers with its end, or, where a start already waits behind it, takes
     * that start's place (the latest wins), and both answer with the end of the run this one becomes.
     */
    | `coalesce`;

export interface RunOptions<T, F extends OperationFailure, P = string> extends Expectation, RunFacts {
    /** Present tense, for the hub row while it runs and the receipt after: "Adding runner omen". */
    readonly what: string;
    readonly tag?: string;
    /** Where it starts, for progress drawn from the first moment (a stage card on its first step). */
    readonly progress?: P;
    /** The app's sentence for a failure (made a notice with the cause as its detail), or a view's own shape. */
    readonly failed: ((error: unknown, lines: readonly string[]) => F) | (NoticeModel extends F ? string : never);
    readonly task: (report: OperationReport<P>) => Promise<T>;
    /** Past tense, for the receipt raised when it ends unwatched: "Runner omen added". Undefined falls back to `what`. */
    readonly done?: (value: T) => string | undefined;
    /** No receipt: for work whose end shows itself where the reader is anyway (a list row, the chat). */
    readonly quiet?: boolean;
    /** No receipt for this outcome: the work went on somewhere that tells its own end (a move of the page's own sandbox). */
    readonly quietWhen?: (value: T) => boolean;
    /**
     * Kept until put away by hand, even once read: for an answer that can never be asked for again (a minted token,
     * recovery codes, a link to pass on), which a reader who looked away to fetch a password manager must still find.
     */
    readonly keep?: boolean;
    /** What happens when a run under the key is already going (BusyMode); `refuse` unless said. */
    readonly busy?: BusyMode;
    /**
     * Backs the run with the sandbox's record of it (operationRecords.ts): the start claims its key there first, so a
     * start on another computer meets it as a run going here does (`busy`), and a reload or another window follows it
     * under a scope declared with `findRecordsUnder`. Its value and progress then travel as JSON. Where its work is one
     * sandbox request, the task names the record on it (`report.undertaking`), and the record ends as that request ends.
     */
    readonly record?: RecordBacking;
}

/** What a start came to. Every answer but `refused` comes once the run it names has ended. */
export type OperationStart<T = unknown, F extends OperationFailure = NoticeModel, P = string> =
    /** Its own task ran (at once, or after the runs ahead of it), and ended so. */
    | { readonly kind: `ran`; readonly run: Operation<T, F, P> }
    /** `coalesce`: another start's run answered for it; its own task never ran. */
    | { readonly kind: `joined`; readonly run: Operation<T, F, P> }
    /** `refuse`: a run under the key was going, here or in another window. Nothing started. */
    | { readonly kind: `refused`; readonly running: Operation<T, F, P> };

export interface StartContext {
    /** The hub row to mark while it runs. */
    readonly hub?: string;
    /** Takes the reader back to where it was started, offered on the receipt. */
    readonly back?: () => void;
}

/** How a task ended: its answer, or the failure made of what it threw. */
export type TaskOutcome<T> = { readonly state: `done`; readonly value: T } | { readonly state: `failed`; readonly failure: OperationFailure };

/**
 * What a run still says of itself once it has ended: nothing but a restart still to come (operationRestarts.ts), after a
 * task that ended at the ask (`untilAnswered`) or could not tell whether it happened (`thrown`, RestartUnsettled).
 */
export const factsAfter = (facts: RunFacts, thrown: unknown): RunFacts => {
    const toCome = thrown === undefined ? facts.endsInRestart?.untilAnswered === true : thrown instanceof RestartUnsettled;
    return { machines: undefined, endsInRestart: toCome ? facts.endsInRestart : undefined };
};

/** Whether a run says its failure in the app's sentence, rather than in a view's own shape. */
export const sentence = <F extends OperationFailure>(
    failed: RunOptions<unknown, F, unknown>[`failed`],
): failed is NoticeModel extends F ? string : never => typeof failed === `string`;

const isText = <T>(value: T): value is T & string => typeof value === `string`;

/** Whether a report's progress is a step to fold into the last one rather than where the run is now. */
export const folds = <P>(next: P | ((previous: P | undefined) => P)): next is (previous: P | undefined) => P => typeof next === `function`;

// The give-up raced against a run's task: rejects with OperationGaveUp at `afterMs`, aborting the task's signal first.
interface GiveUp {
    readonly at: Promise<never> | undefined;
    readonly clear: () => void;
}
const giveUpAfter = (afterMs: number | undefined, abort: AbortController): GiveUp => {
    if (afterMs === undefined) {
        return { at: undefined, clear: () => undefined };
    }
    let deadline: ReturnType<typeof setTimeout> | undefined;
    const at = new Promise<never>((_, reject) => {
        deadline = setTimeout(() => {
            const error = new OperationGaveUp(afterMs);
            abort.abort(error);
            reject(error);
        }, afterMs);
    });
    return { at, clear: () => clearTimeout(deadline) };
};

/** A run's task under way, raced against its give-up: whichever ends first is the outcome; the other is never heard. */
export interface TaskRace<T> {
    readonly run: Promise<T>;
    /** Stops the give-up's clock, once the race is over. */
    readonly clear: () => void;
}

/**
 * Starts `options.task` (its first steps run now, as they always have) against its give-up. The ledger awaits `run`
 * itself, so a run is filed as ended in the very microtask its task settles in, and its starter hears so in that one:
 * a view, and a suite stepping through ticks, sees the outcome as soon as the work is done.
 */
export const raceTask = <T, F extends OperationFailure, P>(
    options: RunOptions<T, F, P>,
    report: OperationReport<P>,
    abort: AbortController,
): TaskRace<T> => {
    // The task first: one that throws at once leaves no give-up clock behind it.
    const run = options.task(report);
    const givenUp = giveUpAfter(options.giveUpMs, abort);
    return { run: givenUp.at === undefined ? run : Promise.race([run, givenUp.at]), clear: givenUp.clear };
};

/** The sentence a failure carries, whichever of its two shapes it has. */
export const noticeOf = (failure: OperationFailure): NoticeModel => (`notice` in failure ? failure.notice : failure);

/**
 * A receipt for work that ended with nobody watching: the reader learns it ended wherever they are, with a way back.
 * It waits its turn behind a receipt already showing, so two that end in one moment both reach the reader.
 */
export const announce = <T, F extends OperationFailure, P>(
    ended: Operation<T, F, P>,
    options: RunOptions<T, F, P>,
    back: (() => void) | undefined,
): void => {
    const actions = back === undefined ? undefined : [{ label: t(`shell.operations.show`), run: back }];
    if (ended.state === `failed` && ended.failure !== undefined) {
        const notice = noticeOf(ended.failure);
        useNotifications().queue({ tone: `problem`, title: notice.title, detail: notice.detail, actions });
        return;
    }
    // SAFETY: a run that ended `done` holds its own task's answer, a T.
    const value = ended.value as T;
    if (options.quietWhen?.(value) === true) {
        return;
    }
    const said = isText(value) && value !== `` ? value : undefined;
    const title = options.done?.(value);
    useNotifications().queue({
        tone: `done`,
        title: title ?? t(`shell.operations.finished`, { what: ended.what }),
        detail: title === undefined ? said : undefined,
        actions,
    });
};
