import { errorMessage } from "@intentic/base/errors";
import type {
    AnyOperationKey,
    AutosaveRecord,
    Disposable,
    IntenticApi,
    OperationFailure as ExtensionFailure,
    OperationKey,
    OperationNotice,
    OperationOptions,
    OperationRun,
    OperationStart as ExtensionStart,
    Receipt,
} from "@intentic/extension-api";
import { type NoticeModel, noticeFrom } from "@intentic/ui/async";
import { computed, effectScope, getCurrentScope, type MaybeRefOrGetter, toValue } from "vue";
import { type AutosaveRecord as HostRecord, autosave, autosaveOf, flushAutosave, forgetAutosave } from "../workbench/autosave/autosave";
import { navigation } from "../workbench/navigation/navigation";
import type { NotificationInput } from "../workbench/notifications/notifications";
import { useNotifications } from "../workbench/notifications/notifications";
import {
    dismissOperation,
    findRecordsUnder,
    type Operation,
    type OperationStart,
    operationAt,
    operationRunning,
    operationsUnder,
    type RunOptions,
    runOperation,
    useOperation,
    useOperations,
} from "../workbench/operations/operations";

// THE SESSION PRIMITIVES AN EXTENSION REACHES (`api.operations`, `api.autosave`, `api.notify`, extension API 2.76.0): the
// editor's own operations ledger, autosave queue and receipt lane, which its views keep work and saves in, through a door
// that namespaces every key. An extension names its keys as it likes; the host files them under `ext/<extension id>/`,
// so no extension reads, starts, waits on or saves over another's or the editor's, and hands each back as the extension
// named it. Everything else is the ledger's and the queue's own: a run outlives the view, is busy in every window, and
// raises a receipt when it ends with no view watching; a save waits out its delay, is sent on pagehide, and keeps its
// failure per sandbox. A run whose options ask for a record (`record`, 2.77.0) is backed by the sandbox's record of it
// as the editor's own are (operationRecords.ts): its key is claimed there under the same root, and the runs under the
// root are found again on a reload and on another computer, failing with the notice their starter's failure carried.

/** Where an extension's runs and saves are filed: `ext/<extension id>`, the root of every key it names. */
export const extensionKeyRoot = (extensionId: string): string => `ext/${extensionId}`;

// A failure as the ledger files an extension's: the notice it words a receipt with, and the extension's own shape, which
// is what the extension reads back.
interface HostFailure {
    readonly notice: NoticeModel;
    readonly own: ExtensionFailure;
}

// An extension's run as it reads it, its types erased; handed out under its own key only (`typed`).
type Run = OperationRun<unknown, ExtensionFailure, unknown>;

const isTyped = <T, F extends ExtensionFailure, P>(key: AnyOperationKey<T, F, P>): key is OperationKey<T, F, P> => typeof key !== `string`;
const keyOf = <T, F extends ExtensionFailure, P>(key: AnyOperationKey<T, F, P>): string => (isTyped(key) ? key.key : key);
const sentence = <T, F extends ExtensionFailure, P>(failed: OperationOptions<T, F, P>[`failed`]): failed is OperationNotice extends F ? string : never =>
    typeof failed === `string`;
const noticeOf = (failure: ExtensionFailure): OperationNotice => (`notice` in failure ? failure.notice : failure);

// SAFETY: a run is only read back under the key it was filed under, and the extension's starter and every reader of one
// key name the same types (a typed key makes them); a plain string key is as typed as its caller says, as in the ledger.
const typed = <T, F extends ExtensionFailure, P>(run: Run): OperationRun<T, F, P> => run as OperationRun<T, F, P>;

// The ledger's failure for one the extension words: its own shape kept whole, and the notice the receipt reads.
const hostFailure = (own: ExtensionFailure): HostFailure => {
    const { title, detail } = noticeOf(own);
    return { notice: { tone: `danger`, title, detail }, own };
};

// An extension's options as the ledger takes them. Its `failed` gets an Error whatever the task threw, and a sentence is
// made a notice the way the editor's own are (`noticeFrom`: the cause as its detail where it says more).
const ledgerOptions = <T, F extends ExtensionFailure, P>(options: OperationOptions<T, F, P>): RunOptions<T, HostFailure, P> => {
    const { failed } = options;
    // The extension's own sentence, for a refusal the sandbox settles the run's record with (`record.failed`, 2.79.0).
    const record = options.record === undefined || !sentence(failed) ? options.record : { ...options.record, failed: options.record.failed ?? failed };
    return {
        ...options,
        record,
        failed: (error, lines) => {
            if (sentence(failed)) {
                const notice = noticeFrom(error, failed);
                return { notice, own: { title: notice.title, detail: notice.detail } };
            }
            return hostFailure(failed(error instanceof Error ? error : new Error(errorMessage(error)), lines));
        },
    };
};

/** The doors `createExtensionApi` hands one extension: `operations`, `autosave` and `notify`, all under its own keys. */
export const extensionSessionApi = (
    extensionId: string,
    track: (disposable: Disposable) => Disposable,
): Pick<IntenticApi, "operations" | "autosave" | "notify"> => {
    const root = extensionKeyRoot(extensionId);
    track({ dispose: findRecordsUnder(root, hostFailure) });
    const inward = (key: string): string => (key === `` ? root : `${root}/${key}`);
    const outward = (key: string): string => (key === root ? `` : key.slice(root.length + 1));
    // A ledger run as the extension reads it: under its own key, failed with its own shape.
    const runOf = <T, F extends ExtensionFailure, P>(entry: Operation<T, HostFailure, P>): OperationRun<T, F, P> =>
        typed({
            key: outward(entry.key),
            what: entry.what,
            tag: entry.tag,
            state: entry.state,
            lines: entry.lines,
            progress: entry.progress,
            value: entry.value,
            failure: entry.failure?.own,
            startedAt: entry.startedAt,
            endedAt: entry.endedAt,
            expectedMs: entry.expectedMs,
            giveUpMs: entry.giveUpMs,
        });
    const found = <T, F extends ExtensionFailure, P>(entry: Operation<T, HostFailure, P> | undefined): OperationRun<T, F, P> | undefined =>
        entry === undefined ? undefined : runOf(entry);
    const answered = <T, F extends ExtensionFailure, P>(start: OperationStart<T, HostFailure, P>): ExtensionStart<T, F, P> =>
        start.kind === `refused` ? { kind: `refused`, running: runOf(start.running) } : { kind: start.kind, run: runOf(start.run) };
    // A receipt's way back: the page the work was started from, as a view's own start offers it.
    const backFromHere = (): (() => void) => {
        const from = navigation().currentRoute.value.fullPath;
        return () => void navigation().push(from);
    };
    // The keys this extension saved under, so a flush of all of them leaves every other extension's and the editor's.
    const saved = new Set<string>();

    return {
        operations: {
            start: <T, F extends ExtensionFailure, P>(key: AnyOperationKey<T, F, P>, options: OperationOptions<T, F, P>) =>
                runOperation(inward(keyOf(key)), ledgerOptions(options), { back: backFromHere() }).then((start) => answered<T, F, P>(start)),
            at: <T, F extends ExtensionFailure, P>(key: AnyOperationKey<T, F, P>) => found<T, F, P>(operationAt<T, HostFailure, P>(inward(keyOf(key)))),
            under: <T, F extends ExtensionFailure, P>(scope: string) => operationsUnder<T, HostFailure, P>(inward(scope)).map((entry) => runOf<T, F, P>(entry)),
            running: (scope) => operationRunning(inward(scope)),
            dismiss: (key) => dismissOperation(inward(keyOf(key))),
            watch: (scope) => {
                // A child of the view's scope where there is one, so it ends with the view; else the extension's.
                const watching = effectScope();
                watching.run(() => useOperations(() => inward(toValue(scope))));
                const held = { dispose: () => watching.stop() };
                return getCurrentScope() === undefined ? track(held) : held;
            },
            use: <T, F extends ExtensionFailure, P>(key: MaybeRefOrGetter<AnyOperationKey<T, F, P>>) => {
                const view = useOperation<T, HostFailure, P>(() => inward(keyOf(toValue(key))));
                const run = computed(() => found<T, F, P>(view.operation.value));
                return {
                    run,
                    busy: view.busy,
                    lines: view.lines,
                    progress: view.progress,
                    failure: computed(() => run.value?.failure),
                    value: view.value,
                    start: (options: OperationOptions<T, F, P>) => view.start(ledgerOptions(options)).then((start) => answered<T, F, P>(start)),
                    dismiss: view.dismiss,
                };
            },
        },
        autosave: {
            save: (key, value, write, delayMs) => {
                saved.add(key);
                autosave(inward(key), value, write, delayMs);
            },
            flush: async (key) => {
                await Promise.all((key === undefined ? [...saved] : [key]).map((each) => flushAutosave(inward(each))));
            },
            forget: (key) => forgetAutosave(inward(key)),
            of: (key) => recordOf(autosaveOf(inward(key))),
        },
        notify: {
            report: (receipt) => useNotifications().report(receiptInput(receipt)),
            queue: (receipt) => useNotifications().queue(receiptInput(receipt)),
        },
    };
};

// A save's record as an extension reads it: a refusal is an Error, whatever the write threw. A write that landed over a
// change made elsewhere (`clashed`, which the editor's own pages say) has landed, which is all an extension is told: its
// write is handed no note to name fields by, so none of its keys is left so.
const recordOf = (record: HostRecord | undefined): AutosaveRecord | undefined => {
    if (record?.state === `failed`) {
        return { state: `failed`, error: record.error instanceof Error ? record.error : new Error(errorMessage(record.error)) };
    }
    return record?.state === `clashed` ? undefined : record;
};

// An extension's receipt in the lane's words: done unless it says otherwise, and its one press.
const receiptInput = (receipt: Receipt): Omit<NotificationInput, "kind"> => ({
    tone: receipt.tone ?? `done`,
    title: receipt.title,
    detail: receipt.detail,
    actions: receipt.action === undefined ? undefined : [receipt.action],
});
