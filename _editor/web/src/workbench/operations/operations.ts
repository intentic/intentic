import type { NoticeModel } from "@intentic/ui/async";
import { computed, type ComputedRef, getCurrentInstance, hasInjectionContext, type MaybeRefOrGetter, onScopeDispose, toValue, watch } from "vue";
import { reloadOnHotUpdate } from "../../app/hotReload";
import type { Progress } from "../../components/progress/progress";
import { useProgress } from "../../components/progress/useProgress";
import { uuid } from "../../lib/uuid";
import { windowRole } from "../../lib/windows/windowRole";
import { injectHubSection } from "./hubSection";
import { forgetQueuedReceipts } from "../notifications/notifications";
import { type AnyOperationKey, keyText } from "./operationKeys";
import { ACCOUNT_SCOPE, type LedgerEntry, OperationLedger, placeOf, showsOn, within } from "./operationLedger";
import { forgetRestarts } from "./operationRestarts";
import type { RunFacts } from "./operationFacts";
import type { Operation, OperationFailure, OperationReport, OperationStart, RunOptions, StartContext } from "./operationRun";
import { shareLedgerAcrossWindows } from "./operationWindows";
import type { RecordDoors } from "./operationRecords";
import { sandboxRecordDoors } from "./recordDoors";

// Keep long-running work by subject key outside views, sharing progress/logs/results across navigation within its originating sandbox.
// account/ keys use ACCOUNT_SCOPE across sandboxes. Retain outcomes until seen and left; unseen completions raise receipts linking back.
// Mounted hub views badge their rows while running; what else a run does (the machines it works on, the restart it ends in:
// operationFacts.ts) is read off it by the surfaces that say so. expectedMs/giveUpMs feed the shared progress model.
// At giveUpMs abort the task signal and settle failed with the starter's failure, regardless of later task activity.
// A key is a string or a typed family's (operationKeys.ts); a start under a busy key does what its BusyMode says, in this
// window or against a run in another (operationWindows.ts); families that can find their work again are asked to at the
// session's start (`startOperationReattach`). A run that asks for it (`record`) is backed by the sandbox's record of the
// work, which a reload, another window and another computer follow under the scopes `findRecordsUnder` declares
// (operationRecords.ts).

export { ACCOUNT_SCOPE };
export { type MachineWork, type RestartEnding, type RestartQuiet, RestartUnsettled } from "./operationFacts";
export { OperationGaveUp } from "./operationRun";
export type { BusyMode, Operation, OperationFailure, OperationReport, OperationStart, RunOptions } from "./operationRun";
export { operationKey } from "./operationKeys";
export type { AnyOperationKey, ReattachContext } from "./operationKeys";
export { findRecordsUnder } from "./operationRecords";

// this window's ledger: work in flight and its outcomes, each stamped with the sandbox it began on, outliving every view
const ledger = new OperationLedger(uuid());
shareLedgerAcrossWindows(ledger, windowRole);
ledger.keepRecords(sandboxRecordDoors);

/** The run behind `key` on the sandbox on screen, running or ended and not yet put away. */
export const operationAt = <T = unknown, F extends OperationFailure = NoticeModel, P = string>(
    key: AnyOperationKey<T, F, P>,
): Operation<T, F, P> | undefined => ledger.entries.get(placeOf(keyText(key)).address) as Operation<T, F, P> | undefined;

/** Every run under `scope` on the sandbox on screen, oldest first. */
export const operationsUnder = <T = unknown, F extends OperationFailure = NoticeModel, P = string>(scope: string): readonly Operation<T, F, P>[] => {
    const { address } = placeOf(scope);
    return ([...ledger.entries.entries()].filter(([at]) => within(address, at)).map(([, entry]) => entry) as Operation<T, F, P>[]).toSorted(
        (a, b) => a.order - b.order,
    );
};

/** Whether anything under `scope` (the key itself, or any key below `<scope>/`) is running on the sandbox on screen. */
export const operationRunning = (scope: string): boolean => {
    const { address } = placeOf(scope);
    return [...ledger.entries.entries()].some(([at, entry]) => entry.state === `running` && within(address, at));
};

/** A run going, as the surfaces that only mark it read it: what it is and what it does beyond itself, no lines or progress. */
export type RunGoing = Pick<LedgerEntry, `key` | `what` | `tag` | `sandboxId` | `startedAt` | `hub` | `machines` | `endsInRestart`>;

const sameGoing = (a: RunGoing, b: RunGoing | undefined): boolean =>
    b !== undefined &&
    a.key === b.key &&
    a.what === b.what &&
    a.tag === b.tag &&
    a.sandboxId === b.sandboxId &&
    a.startedAt === b.startedAt &&
    a.hub === b.hub &&
    a.machines === b.machines &&
    a.endsInRestart === b.endsInRestart;

// The runs going, kept the same array while only their lines and progress move, so a build printing a hundred lines a
// second redraws no rail.
// this window's ledger read for its marks, over the ledger's own reactive map
const going = computed<readonly RunGoing[]>((before) => {
    const now = [...ledger.entries.values()].filter((entry) => entry.state === `running`).toSorted((a, b) => a.order - b.order);
    const facts = now.map(({ key, what, tag, sandboxId, startedAt, hub, machines, endsInRestart }) => ({
        key,
        what,
        tag,
        sandboxId,
        startedAt,
        hub,
        machines,
        endsInRestart,
    }));
    return before !== undefined && before.length === facts.length && facts.every((each, at) => sameGoing(each, before[at])) ? before : facts;
});

/** Every run going, in whichever window its task runs, oldest first; `sandboxId`'s and the account's alone where one is named. */
export const operationsGoing = (sandboxId?: string): readonly RunGoing[] =>
    sandboxId === undefined ? going.value : going.value.filter((run) => showsOn(run.sandboxId, sandboxId));

/** Puts an ended run's outcome away, in every window. A running one stays: the work has not stopped because a notice was closed. */
export const dismissOperation = <T, F extends OperationFailure, P>(key: AnyOperationKey<T, F, P>): void =>
    ledger.dismiss(placeOf(keyText(key)).address);

/**
 * Starts `options.task` under `key`, unless a run under that key is already going (here or in another window), in which
 * case it does what `options.busy` says: `refuse` (the default), `queue` or `coalesce`. Never throws: a failure is kept
 * as the run's outcome. Answers what the start came to (OperationStart), once the run it names has ended.
 */
export const runOperation = <T, F extends OperationFailure = NoticeModel, P = string>(
    key: AnyOperationKey<T, F, P>,
    options: RunOptions<T, F, P>,
    context: StartContext = {},
): Promise<OperationStart<T, F, P>> => ledger.start(placeOf(keyText(key)), options, context, (started) => started);

/**
 * runOperation as it answered before busy modes: the ended run, or undefined when it was refused. Answered in the
 * microtask the run is filed as ended in, as runOperation is.
 */
export const startOperation = <T, F extends OperationFailure = NoticeModel, P = string>(
    key: AnyOperationKey<T, F, P>,
    options: RunOptions<T, F, P>,
    context: StartContext = {},
): Promise<Operation<T, F, P> | undefined> =>
    ledger.start(placeOf(keyText(key)), options, context, (started) => (started.kind === `refused` ? undefined : started.run));

/** A run whose end is something its holder sees happen, not a call answering (holdOperation). */
export interface HeldOperation {
    readonly facts: OperationReport[`facts`];
    /** Ends it, well or with the error it failed with. Ending twice ends it once. */
    readonly end: (error?: Error) => void;
}

/**
 * Files a run that goes until its holder ends it: work somebody else performs (the sandbox updating itself, the platform
 * building), which this window only watches. Refused where one goes under the key already, and then holds nothing. Its
 * holder says how it went, so it raises no receipt.
 */
export const holdOperation = (
    key: AnyOperationKey<void>,
    options: Pick<RunOptions<void, NoticeModel>, `what` | keyof RunFacts>,
    context: StartContext = {},
): HeldOperation => {
    const over = Promise.withResolvers<void>();
    let report: OperationReport | undefined;
    const task = (told: OperationReport): Promise<void> => {
        report = told;
        return over.promise;
    };
    void runOperation(key, { ...options, failed: options.what, quiet: true, task }, context);
    return { facts: (next) => report?.facts(next), end: (error) => (error === undefined ? over.resolve() : over.reject(error)) };
};

/**
 * Asks every family that can find its work again (operationKey's `reattach`) what still goes in the sandbox on screen.
 * Follows new records under the declared scopes for the runner's lifetime. Starts after the sandbox's hello so each
 * family can check whether its routes are available.
 */
export const startOperationReattach = (sandboxId: string): (() => void) => {
    const look = new AbortController();
    void ledger.reattach(sandboxId, look.signal);
    void ledger.followRecords(sandboxId, look.signal);
    return () => look.abort();
};

// The app's router as the component's app holds it, read rather than imported: this ledger is workbench and knows no
// route, and an import would bind every suite that stubs vue-router to re-export what this reads. Absent outside an app.
interface Navigator {
    readonly currentRoute: { readonly value: { readonly fullPath: string } };
    readonly push: (to: string) => unknown;
}
const routerOf = (): Navigator | undefined =>
    (getCurrentInstance()?.appContext.config.globalProperties as { $router?: Navigator } | undefined)?.$router;

export interface Operations<T, F extends OperationFailure, P = string> {
    /** The run under `<scope>/<sub>` (or the scope itself), running or ended. */
    readonly at: (sub?: string) => Operation<T, F, P> | undefined;
    /** Every run under the scope, oldest first: the newest is the one a surface with one answer line speaks for. */
    readonly all: ComputedRef<readonly Operation<T, F, P>[]>;
    /** Whether anything under the scope runs: one flow at a time is the usual rule on one subject. */
    readonly busy: ComputedRef<boolean>;
    /** Starts under `<scope>/<sub>`; the ended run, or undefined when refused (`start` says more). */
    readonly run: (sub: string | undefined, options: RunOptions<T, F, P>) => Promise<Operation<T, F, P> | undefined>;
    /** Starts under `<scope>/<sub>`, answering what the start came to (runOperation). */
    readonly start: (sub: string | undefined, options: RunOptions<T, F, P>) => Promise<OperationStart<T, F, P>>;
    readonly dismiss: (sub?: string) => void;
}

/**
 * A view's door to the work under one scope, for a surface with several subjects (a row per device, a button per
 * container). Watching the scope for as long as the view is mounted is what makes an outcome ended in its absence
 * wait for it, and one read in its presence go with it.
 */
export const useOperations = <T = void, F extends OperationFailure = NoticeModel, P = string>(
    scope: MaybeRefOrGetter<string>,
): Operations<T, F, P> => {
    const hub = hasInjectionContext() ? injectHubSection() : undefined;
    const router = routerOf();
    const keyOf = (sub: string | undefined): string => (sub === undefined ? toValue(scope) : `${toValue(scope)}/${sub}`);
    const contextOf = (): StartContext => {
        const from = router?.currentRoute.value.fullPath;
        return { hub: hub?.value, back: router === undefined || from === undefined ? undefined : () => void router.push(from) };
    };

    // Moves with the scope (another device's page reusing this component) and with the sandbox on screen. The address
    // being watched is held as it was, not asked for again on the way out: a scope ends inside its parent's render, and
    // a computed read there makes that render depend on it, keeping the view that just left for as long as the parent is.
    let watched: string | undefined;
    watch(
        () => placeOf(toValue(scope)).address,
        (next) => {
            if (watched !== undefined) {
                ledger.unwatch(watched);
            }
            watched = next;
            ledger.watch(next);
        },
        { immediate: true },
    );
    onScopeDispose(() => {
        if (watched !== undefined) {
            ledger.unwatch(watched);
        }
    });

    return {
        at: (sub) => operationAt<T, F, P>(keyOf(sub)),
        all: computed(() => operationsUnder<T, F, P>(toValue(scope))),
        busy: computed(() => operationRunning(toValue(scope))),
        run: (sub, options) => startOperation(keyOf(sub), options, contextOf()),
        start: (sub, options) => runOperation(keyOf(sub), options, contextOf()),
        dismiss: (sub) => dismissOperation(keyOf(sub)),
    };
};

/**
 * How far along a run is, in the one progress model, while it runs: its own clock, and the expectation and give-up its
 * starter declared. Undefined once it has ended, or with none. The only way a ledger run reaches a progress readout.
 */
export const useOperationProgress = (
    operation: MaybeRefOrGetter<Pick<Operation, `state` | `startedAt` | `expectedMs` | `giveUpMs`> | undefined>,
): ComputedRef<Progress | undefined> =>
    useProgress(
        () => {
            const run = toValue(operation);
            return run?.state === `running` ? run.startedAt : undefined;
        },
        () => {
            const run = toValue(operation);
            return { expectedMs: run?.expectedMs, giveUpMs: run?.giveUpMs };
        },
    );

export interface OperationView<T, F extends OperationFailure, P = string> {
    readonly operation: ComputedRef<Operation<T, F, P> | undefined>;
    readonly busy: ComputedRef<boolean>;
    /** How far along it is while it runs (useOperationProgress), for a <ProgressMeter>. */
    readonly meter: ComputedRef<Progress | undefined>;
    readonly lines: ComputedRef<readonly string[]>;
    readonly progress: ComputedRef<P | undefined>;
    readonly failure: ComputedRef<F | undefined>;
    /** The answer of a run that ended well, until it is put away. */
    readonly value: ComputedRef<T | undefined>;
    /** Starts the run; the ended run, or undefined when refused (`start` says more). */
    readonly run: (options: RunOptions<T, F, P>) => Promise<Operation<T, F, P> | undefined>;
    /** Starts the run, answering what the start came to (runOperation). */
    readonly start: (options: RunOptions<T, F, P>) => Promise<OperationStart<T, F, P>>;
    readonly dismiss: () => void;
}

/** A view's door to the one run behind `key`: `useAsyncAction`'s busy-and-notice, kept beyond the view. */
export const useOperation = <T = void, F extends OperationFailure = NoticeModel, P = string>(
    key: MaybeRefOrGetter<AnyOperationKey<T, F, P>>,
): OperationView<T, F, P> => {
    const family = useOperations<T, F, P>(() => keyText(toValue(key)));
    const operation = computed(() => family.at());
    return {
        operation,
        busy: computed(() => operation.value?.state === `running`),
        meter: useOperationProgress(operation),
        lines: computed(() => operation.value?.lines ?? []),
        progress: computed(() => operation.value?.progress),
        failure: computed(() => operation.value?.failure),
        value: computed(() => (operation.value?.state === `done` ? operation.value.value : undefined)),
        run: (options) => family.run(undefined, options),
        start: (options) => family.start(undefined, options),
        dismiss: () => family.dismiss(),
    };
};

/** Test seam: the ledger is module state, and a run left in it would follow one test into the next. */
export const forgetOperations = (): void => {
    ledger.forget();
    forgetRestarts();
    ledger.keepRecords(sandboxRecordDoors);
    forgetQueuedReceipts();
};

/** Test seam: a suite's stand-in for the sandboxes' record doors (recordDoors.ts), until `forgetOperations`. */
export const keepOperationRecords = (doors: RecordDoors): void => ledger.keepRecords(doors);

// One ledger per window: a hot update must not leave a second one talking to the other windows beside the first.
reloadOnHotUpdate(import.meta.hot);
