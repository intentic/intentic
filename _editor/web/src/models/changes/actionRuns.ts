import { sandboxRef, sandboxScopeGuard, sandboxShallowRef } from "@intentic/extension-api";
import type { PushRun } from "@intentic/sandbox-contract/schemas/git/git";
import type { Undertaking } from "@intentic/sandbox-contract/schemas/undertakings";
import { messageOr, type NoticeModel } from "@intentic/ui/async";
import { t } from "@intentic/ui/i18n";
import { onScopeDispose } from "vue";
import { scopeKey, scopeSegment, type ViewScope } from "../../app/workspaceScope";
import { accessWords } from "../../client/sandbox/access/accessWords";
import { sandboxScopeOf } from "../../client/sandbox/scope/sandboxScopeOf";
import { supportsRouteAt } from "../../client/sandbox/useDaemonRoutes";
import { useTier } from "../../client/sandbox/useTier";
import { dismissOperation, operationAt, operationRunning, operationsUnder, runOperation } from "../../workbench/operations/operations";
import type { AgentFix } from "../fixes/agentFix";
import { PushRefused } from "../workspace/push/refusalSummary";

// THE GIT ACTIONS' RUNS, AND THE FAILURES THEY LEAVE. Every git verb of the Changes panel (fetch, pull, push,
// discard, stage, commit…) runs as a batch of per-repository tasks under one busy span, each failing on its own. Each task
// is a run in the operations ledger under `changes/git/<copy>/<scope>`, where `scope` is its repository (or COMMIT_SCOPE),
// so what it leaves is every window's: another window holds its presses while one goes and shows the same failure on the
// same row, and closing the window that pressed takes neither away. A failure stays until it is put away (`dismissFailure`)
// or the next run of its scope replaces it.
//
// The slow verbs a reader walks away from (fetch, pull, discard, commit) are backed by the sandbox's record of the run
// too (operationRecords.ts), which the sandbox keeps for some minutes once it ends: a reload brings back the failures it
// still records (`startRecordedFailures`), and putting one away replaces its record with one that went, so a reload does
// not bring that one back.

/** A git action that failed, as the panels show it: on its repository's row, or under COMMIT_SCOPE in the commit box. */
export interface ActionFailure {
    // The verb that failed, in the user's terms ("Fetch failed", "Discard failed").
    readonly action: string;
    // git's own account of why, verbatim.
    readonly detail: string;
    // The settled push run, when the verb was a push; absent for every other verb, which fails inside its own request.
    readonly run?: PushRun | undefined;
    // What a Fix with agent press asks (gitFixes.ts), for a failure only judgment settles: a sync that conflicts, a push
    // or commit refused. Absent for the verbs a retry or a reread answers (stage, discard, fetch).
    readonly fix?: AgentFix | undefined;
}

// As the ledger keeps one: the notice every run's failure carries, which is all a record of it holds.
interface ActionFailed extends ActionFailure {
    readonly notice: NoticeModel;
}

/** The commit box spans every repo, so its failures cannot belong to any one of them. */
export const COMMIT_SCOPE = `commit`;

/** One repository's part of a batch. */
export interface ScopedTask {
    readonly scope: string;
    // Which part of its scope this is where several tasks share one: each repository a commit records in.
    readonly part?: string;
    readonly action: string;
    readonly run: () => Promise<void>;
    // The fix a failure of this task asks for, from git's own reason and the push run when there was one.
    readonly fix?: (reason: string, run: PushRun | undefined) => AgentFix | undefined;
    // Backed by the sandbox's record of it, so its failure outlives a reload: the slow verbs a reader walks away from.
    readonly recorded?: boolean;
}

// Every git action's run in the sandbox on screen, every copy's, as one scope.
const GIT_ACTIONS = `changes/git`;
const copyScope = (view: ViewScope): string => `${GIT_ACTIONS}/${scopeSegment(view)}`;
// A segment each, encoded, so a repository's keys never sit under another's whose id is a prefix of it.
const actionKey = (view: ViewScope, scope: string, part?: string): string =>
    `${copyScope(view)}/${encodeURIComponent(scope)}${part === undefined ? `` : `/${encodeURIComponent(part)}`}`;
// The scope a run under `view` was filed for, read back off its key.
const scopeOfKey = (key: string, view: ViewScope): string | undefined => {
    const segment = key.slice(copyScope(view).length + 1).split(`/`)[0];
    return segment === undefined || segment === `` ? undefined : decodeURIComponent(segment);
};

// The copies a batch of this window's runs over now, from its first task to its settling; and the keys whose runs the
// sandbox records (run here so, or brought back from its records), which putting a failure away must replace there too.
const batches = sandboxRef(() => new Set<string>());
const recorded = sandboxRef(() => new Set<string>());
// Signed-in member's tier on the active sandbox, read once for the module; a batch checks it before sending.
const { canShip } = useTier();

const failed = (failure: ActionFailure): ActionFailed => ({ ...failure, notice: { tone: `danger`, title: failure.action, detail: failure.detail } });

// A failure filed without running anything (refused before it was sent, heard from elsewhere, or brought back): a run
// under its key that ends so at once. A run going there says how it ends itself.
const fileAt = async (key: string, failure: ActionFailed, what = failure.action): Promise<void> => {
    await runOperation<void, ActionFailed>(key, {
        what,
        failed: () => failure,
        quiet: true,
        keep: true,
        task: () => Promise.reject(new Error(failure.detail)),
    });
};

/** Files `failure` against `scope` in `view`, as a task that failed there would be: the same row, words and fix. */
export const fileFailure = (view: ViewScope, scope: string, failure: ActionFailure): Promise<void> => fileAt(actionKey(view, scope), failed(failure));

// This window's index moves over a copy (a chip lit or cleared, a row staged), the newest of the line they stand in, and
// whether it went. Not an action that holds the presses: a move is done in a fraction of a second, whatever is pressed
// next takes its place behind it, and the panel already shows what it will have done (indexMoves.ts).
const moving = sandboxShallowRef<ReadonlyMap<string, Promise<boolean>>>(() => new Map());

/** Resolves once this window's index moves over `view` are done: false when the last of them failed or was not sent. */
export const indexMoved = (view: ViewScope): Promise<boolean> => moving.value.get(scopeKey(view)) ?? Promise.resolve(true);

/** Whether a git action runs over `view`'s repos now, here or in another window. Reactive. */
export const actionBusyIn = (view: ViewScope): boolean => {
    const copy = scopeKey(view);
    // A move of this window's own is what runs there while one stands: nothing else is let start beside it (runBatch).
    return batches.value.has(copy) || (!moving.value.has(copy) && operationRunning(copyScope(view)));
};

/** The failures filed over `view`'s repos, by repo (or COMMIT_SCOPE): every window's, the newest of each scope. Reactive. */
export const actionFailuresIn = (view: ViewScope): ReadonlyMap<string, ActionFailure> => {
    const newest = new Map<string, { readonly order: number; readonly failure: ActionFailure }>();
    for (const run of operationsUnder<void, ActionFailed | NoticeModel>(copyScope(view))) {
        const scope = scopeOfKey(run.key, view);
        const failure = run.failure;
        if (run.state !== `failed` || failure === undefined || scope === undefined || (newest.get(scope)?.order ?? -1) > run.order) {
            continue;
        }
        // A run followed from another computer's record ends with its notice alone.
        newest.set(scope, { order: run.order, failure: `notice` in failure ? failure : { action: failure.title, detail: failure.detail ?? `` } });
    }
    return new Map([...newest].map(([scope, { failure }]) => [scope, failure]));
};

// Puts one run's outcome away, and where the sandbox records it, its record too: a run under the key that goes at once
// replaces it, so a reload does not bring the failure back.
const putAway = (key: string, what: string): void => {
    dismissOperation(key);
    if (!recorded.value.delete(key)) {
        return;
    }
    void runOperation<void, NoticeModel>(key, { what, failed: what, quiet: true, record: {}, task: () => Promise.resolve() }).then((started) => {
        if (started.kind === `ran` && operationAt(key) === started.run) {
            dismissOperation(key);
        }
    });
};

// Puts away what `scope`'s runs over `view` left. One whose key is about to run again (`rerun`) is only taken off its row:
// that run's record replaces the failed one, and a run standing in for it would hold the key and turn the new one away.
const clearFailures = (scope: string, view: ViewScope, rerun: ReadonlySet<string>): void => {
    for (const run of operationsUnder(actionKey(view, scope))) {
        if (run.state === `running`) {
            continue;
        }
        if (rerun.has(run.key)) {
            dismissOperation(run.key);
        } else {
            putAway(run.key, run.what);
        }
    }
};

/** Puts away what `scope`'s runs over `view` left: the failure on its row, here, in every window, and in the sandbox's records. */
export const dismissFailure = (scope: string, view: ViewScope): void => clearFailures(scope, view, new Set());

// One task as its run: a failure is kept until put away; a run that went leaves nothing behind. Answers whether it went.
const runTask = async (key: string, task: ScopedTask): Promise<boolean> => {
    // The sandbox's it began in: its end may find another one open.
    const kept = recorded.value;
    // A verb that keeps no record of its own replaces the one a failure before it left under the same key.
    const record = task.recorded === true || kept.has(key) ? {} : undefined;
    if (record !== undefined) {
        kept.add(key);
    }
    const started = await runOperation<void, ActionFailed>(key, {
        what: task.action,
        failed: (error) => {
            const detail = messageOr(error, t(`workspace.useChanges.gitGaveNoReason`));
            const run = error instanceof PushRefused ? error.run : undefined;
            return failed({ action: task.action, detail, run, fix: task.fix?.(detail, run) });
        },
        quiet: true,
        keep: true,
        record,
        task: task.run,
    });
    const went = started.kind === `ran` && started.run.state === `done`;
    if (went) {
        kept.delete(key);
        if (operationAt(key) === started.run) {
            dismissOperation(key);
        }
    }
    return went;
};

/**
 * Runs per-scope tasks concurrently under one busy span over `view`; a failure is filed per scope without cancelling the
 * rest. `settle` runs unawaited, since holding busy across a slow rescan would freeze the panel with no explanation. A
 * batch over a copy something already runs over, here or in another window, is not sent; one pressed while this window's
 * index moves run is, once they are done.
 */
export const runBatch = async (tasks: readonly ScopedTask[], settle: () => Promise<readonly void[] | void>, view: ViewScope): Promise<void> => {
    if (actionBusyIn(view)) {
        return;
    }
    const copy = scopeKey(view);
    const current = sandboxScopeGuard();
    // Held from the press, the wait for a move included, so nothing else is pressed in between.
    batches.value.add(copy);
    try {
        await indexMoved(view);
        if (current()) {
            await runTasks(tasks, settle, view);
        }
    } finally {
        if (current()) {
            batches.value.delete(copy);
        }
    }
};

/**
 * Runs an index move's tasks as a batch that holds no press (`indexMoved`): behind the moves already in line, and not at
 * all while an action runs over the copy. Resolves once it is done; answers whether every task went.
 */
export const runIndexMove = async (tasks: readonly ScopedTask[], settle: () => Promise<readonly void[] | void>, view: ViewScope): Promise<boolean> => {
    if (actionBusyIn(view)) {
        return false;
    }
    const copy = scopeKey(view);
    const current = sandboxScopeGuard();
    const run = indexMoved(view).then(() => (current() ? runTasks(tasks, settle, view) : false));
    moving.value = new Map([...moving.value, [copy, run]]);
    try {
        return await run;
    } finally {
        if (current() && moving.value.get(copy) === run) {
            moving.value = new Map([...moving.value].filter(([key]) => key !== copy));
        }
    }
};

// A batch's tasks, each filing its own failure, then its settling. Answers whether every one of them went.
const runTasks = async (tasks: readonly ScopedTask[], settle: () => Promise<readonly void[] | void>, view: ViewScope): Promise<boolean> => {
    // Two tasks of one scope with no part of their own each get one, so neither turns the other away.
    const shared = new Set(tasks.filter((task, index) => tasks.findIndex((other) => other.scope === task.scope) !== index).map((task) => task.scope));
    const keyed = tasks.map((task, index) => ({ task, key: actionKey(view, task.scope, task.part ?? (shared.has(task.scope) ? String(index) : undefined)) }));
    const rerun = new Set(keyed.map(({ key }) => key));
    // Clears every scope up front, not per task, so a second repo committing under COMMIT_SCOPE doesn't erase the
    // first's failure.
    for (const scope of new Set(tasks.map((task) => task.scope))) {
        clearFailures(scope, view, rerun);
    }
    // A member below maintainer tier is refused here, before anything is sent, filed as an ordinary per-scope failure in
    // the words every access refusal uses. The panel offers them none of these presses (ReviewPanel.vue).
    if (!canShip.value) {
        const note = accessWords({ kind: `tier`, floor: `maintainer` }).note;
        await Promise.all(keyed.map(({ task, key }) => fileAt(key, failed({ action: task.action, detail: note }))));
        return false;
    }
    // A batch outlasting a switch settles nothing: its busy span and its settling (dropping buffers, rescanning) were the
    // outgoing sandbox's. Its runs end in that sandbox's ledger, where its failures wait for the reader's return.
    const current = sandboxScopeGuard();
    const went = await Promise.all(keyed.map(({ task, key }) => runTask(key, task)));
    if (current()) {
        void settle();
    }
    return went.every(Boolean);
};

/**
 * Brings back the failures of the reader's own git actions the sandbox still records in `sandboxId` (for some minutes
 * after each ended), once, as the reader arrives: a reload, or the sandbox coming back on screen, does not forget a
 * refusal nobody has answered. A failure already filed here stands as it is.
 */
export const restoreRecordedFailures = (records: readonly Undertaking[]): void => {
    for (const record of records) {
        if (record.state !== `failed` || !record.mine || record.failure === undefined || operationAt(record.key) !== undefined) {
            continue;
        }
        recorded.value.add(record.key);
        void fileAt(record.key, failed({ action: record.failure.title, detail: record.failure.detail ?? `` }), record.what);
    }
};

/** Reads the sandbox's records of git actions on arrival, for as long as the runner's scope lives (restoreRecordedFailures). */
export const startRecordedFailures = (sandboxId: string): void => {
    let gone = false;
    onScopeDispose(() => {
        gone = true;
    });
    if (!supportsRouteAt(sandboxId, `undertakings.list`)) {
        return;
    }
    sandboxScopeOf(sandboxId)
        .rpc.undertakings.list({ under: GIT_ACTIONS })
        .then(
            ({ undertakings }) => {
                if (!gone) {
                    restoreRecordedFailures(undertakings);
                }
            },
            (cause: unknown) => console.warn(`changes: could not read the git actions the sandbox records`, cause),
        );
};
