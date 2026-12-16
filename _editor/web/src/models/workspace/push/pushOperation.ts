import { sleep } from "@intentic/base/async";
import { followCommandRun } from "@intentic/sandbox-contract/policy/command-run";
import type { PushRun } from "@intentic/sandbox-contract/schemas/git/git";
import { type NoticeModel, noticeFrom } from "@intentic/ui/async";
import { t } from "@intentic/ui/i18n";
import { watch } from "vue";
import { SHARED_SCOPE, scopeOfView, scopeSegment, type ViewScope } from "../../../app/workspaceScope";
import { nextRuntimeChange, pushesDomain } from "../../../client/sandbox/daemon/runtimePushes";
import type { SandboxRpc } from "../../../client/sandbox/sandboxRpc";
import { sandboxScopeOf } from "../../../client/sandbox/scope/useSandboxScope";
import { supportsRouteAt } from "../../../client/sandbox/useDaemonRoutes";
import { operationAt, operationKey, type ReattachContext, type RunOptions, runOperation } from "../../../workbench/operations/operations";
import { refusalSummary } from "./refusalSummary";
import type { RunWatcher } from "./runWatcher";

// A PUSH FOUND AGAIN. A push runs the repository's pre-push hook, which can be a whole suite and take minutes, and the
// sandbox runs it whatever the browser does: a reload, or the window that pressed Push closing, leaves it going with
// nothing in the editor following it, so Push is offered again and its verdict is never said. The daemon keeps each
// repository's last push in each copy, and answers them all at once (`git.pushes`). This family is the ledger's way to
// ask: wherever the reader lands on a sandbox, each push going there is a run under `changes/push/<copy>/<repo>`,
// followed to its verdict, whichever copy it was sent from and whatever sent it (a Push in another window or on another
// computer, or backing up by itself, which the push-verdicts runner follows as it starts: `followPushes`).
//
// The worked example of a family that finds its work again (operationKeys.ts `reattach`); the session's runner asks it
// (operations.ts `startOperationReattach`), as it asks any family that declares one.

// Between reads of a push in a sandbox not on screen, whose daemon says nothing to this window when it moves.
const PUSH_POLL_MS = 700;

/** Every push run in the sandbox on screen, every copy's, as one scope: whether any goes, and how each ended. */
export const PUSH_RUNS = `changes/push`;

/** A push that did not go: the app's sentence, and the run as it settled where the daemon said why. */
export interface PushFailure {
    readonly notice: NoticeModel;
    readonly run?: PushRun | undefined;
}

/** Which push a run is: its repository, the copy it was sent from, and the daemon's run as last read (its terminal). */
export interface PushProgress {
    readonly repo: string;
    readonly view: ViewScope;
    readonly run?: PushRun | undefined;
}

// Thrown by a push's task when the daemon settles it refused, so its failure keeps the run.
class RefusedPush extends Error {
    constructor(readonly run: PushRun) {
        super(refusalSummary(run));
    }
}

const pushFailure = (error: unknown): PushFailure => ({
    notice: noticeFrom(error, t(`workspace.useChanges.pushFailed`)),
    run: error instanceof RefusedPush ? error.run : undefined,
});

/** The sandbox a look for pushes asks: its doors, whether it is the one on screen, and whether it answers every copy at once. */
export interface PushSandbox {
    readonly rpc: Pick<SandboxRpc, `git`>;
    readonly onScreen: () => boolean;
    readonly listsPushes: () => boolean;
}

/** One repository's last push in one copy, as the sandbox holds it. */
export interface HeldPush {
    readonly view: ViewScope;
    readonly run: PushRun;
}

/** Every copy's last push the sandbox holds, running or settled. */
export const heldPushes = async (sandbox: PushSandbox): Promise<readonly HeldPush[]> => {
    if (sandbox.listsPushes()) {
        const { pushes } = await sandbox.rpc.git.pushes({});
        return pushes.map((push) => ({ view: scopeOfView(push.view), run: push.run }));
    }
    // compat(daemon<1.454.0): git.pushes; the shared tree's repositories asked one at a time, and no copy's push is found
    const { repos } = await sandbox.rpc.git.repos();
    const reads = await Promise.allSettled(repos.map((repo) => sandbox.rpc.git.pushState({ repo })));
    return reads.flatMap((read, index) => {
        if (read.status === `rejected`) {
            console.warn(`push: could not ask whether ${repos[index]} is pushing`, read.reason);
            return [];
        }
        return read.value.status === `idle` ? [] : [{ view: SHARED_SCOPE, run: read.value }];
    });
};

// Follows one push to its verdict: a push that went is the run's answer, one refused is its failure. Quiet: the push
// flow's runner says how it ended (models/changes/pushVerdicts.ts), a refusal as the same question a push pressed here
// raises. Its progress is the daemon's run as last read, which names the terminal it runs in.
const followPush = (sandbox: PushSandbox, repo: string, view: ViewScope): RunOptions<PushRun, PushFailure, PushProgress> => ({
    what: t(`workspace.usePushRun.pushing`, { repo }),
    progress: { repo, view },
    failed: pushFailure,
    quiet: true,
    task: async (report) => {
        const settled = await followCommandRun(() => sandbox.rpc.git.pushState({ repo }, { context: { gitView: view } }), {
            intervalMs: PUSH_POLL_MS,
            signal: report.signal,
            // The daemon on screen says when a push moves; one in the background is asked again after a pause.
            changed: (signal) => (sandbox.onScreen() && pushesDomain(`git-runs`) ? nextRuntimeChange(`git-runs`, signal) : sleep(PUSH_POLL_MS, { signal })),
            onState: (run) => report.progress({ repo, view, run }),
            onError: (cause) => console.warn(`push: could not read how ${repo}'s push goes, asking again`, cause),
        });
        if (settled === undefined) {
            throw new Error(t(`workspace.usePushRun.lostContact`));
        }
        if (settled.status !== `passed`) {
            throw new RefusedPush(settled);
        }
        return settled;
    },
});

/** Asks the sandbox which pushes go, in every copy, and follows each. */
export const findPushes =
    (sandboxOf: (sandboxId: string) => PushSandbox) =>
    async ({ sandboxId, signal, follow }: ReattachContext<PushRun, PushFailure, PushProgress, [repo: string, view?: ViewScope]>): Promise<void> => {
        const sandbox = sandboxOf(sandboxId);
        for (const { view, run } of await heldPushes(sandbox)) {
            if (run.status === `running` && !signal.aborted) {
                follow([run.repo, view], followPush(sandbox, run.repo, view));
            }
        }
    };

/** The pushes of sandbox `sandboxId`, aimed there whichever sandbox is on screen when they are asked. */
export const pushSandboxOf = (sandboxId: string): PushSandbox => {
    const scope = sandboxScopeOf(sandboxId);
    return { rpc: scope.rpc, onScreen: () => scope.at() === undefined, listsPushes: () => supportsRouteAt(sandboxId, `git.pushes`) };
};

/** One repository's push from one copy, followed to its verdict, wherever it was pressed and whatever became of that window. */
export const PUSH_RUN = operationKey<PushRun, PushFailure, PushProgress>()(
    (repo: string, view: ViewScope = SHARED_SCOPE) => `${PUSH_RUNS}/${scopeSegment(view)}/${repo}`,
    { reattach: findPushes(pushSandboxOf) },
);

/**
 * Follows each push that starts in the sandbox on screen while the reader is on it, whoever sent it (another window or
 * computer, or backing up by itself), from the daemon's word that a push moved, until `signal` aborts: each is a run
 * under its key, as one found after a reload is. A push already filed here, this window's own send included, is left to
 * its run. A daemon that does not say when a push moves is read once, as the look after a reload reads it.
 */
export const followPushes = async (sandbox: PushSandbox, signal: AbortSignal): Promise<void> => {
    // compat(daemon<1.454.0): git.pushes; a daemon without it says nothing of what sent a push, so one backing up sent
    // would be asked about as a Push's: there a push is found only on arrival, as it was
    if (!sandbox.listsPushes()) {
        return;
    }
    while (!signal.aborted) {
        // Armed before the read, so a push that starts while it is out is not missed.
        const moved = pushesDomain(`git-runs`) ? nextRuntimeChange(`git-runs`, signal) : undefined;
        try {
            for (const { view, run } of await heldPushes(sandbox)) {
                const key = PUSH_RUN(run.repo, view);
                if (run.status === `running` && !signal.aborted && operationAt(key)?.state !== `running`) {
                    void runOperation(key, followPush(sandbox, run.repo, view));
                }
            }
        } catch (cause) {
            console.warn(`push: could not read which pushes go`, cause);
        }
        if (moved === undefined) {
            return;
        }
        await moved;
    }
};

/**
 * Sends one repository's push from one copy as a run under its key, so every window holds Push while it goes and hears
 * its verdict, and a reload finds it again. A push already followed there is joined rather than sent twice. `watcher` is
 * the push itself (usePushRun), whose run as it goes is the run's progress, so every window can open its terminal.
 * Answers the settled run, or throws why there is none.
 */
export const sendPush = async (repo: string, view: ViewScope, watcher: Pick<RunWatcher<PushRun>, `run` | `start`>): Promise<PushRun> => {
    const started = await runOperation(PUSH_RUN(repo, view), {
        what: t(`workspace.usePushRun.pushing`, { repo }),
        progress: { repo, view },
        failed: pushFailure,
        busy: `coalesce`,
        // The push flow that pressed it says how it ended.
        quiet: true,
        task: async (report) => {
            const told = watch(watcher.run, (run) => {
                if (run.status === `running`) {
                    report.progress({ repo, view, run });
                }
            });
            try {
                const settled = await watcher.start();
                if (settled.status !== `passed`) {
                    throw new RefusedPush(settled);
                }
                return settled;
            } finally {
                told();
            }
        },
    });
    if (started.kind === `refused`) {
        throw new Error(t(`workspace.useChanges.pushFailed`));
    }
    const { run } = started;
    if (run.state === `done` && run.value !== undefined) {
        return run.value;
    }
    const refused = run.failure?.run;
    if (refused !== undefined) {
        return refused;
    }
    throw new Error(run.failure?.notice.detail ?? run.failure?.notice.title ?? t(`workspace.useChanges.pushFailed`));
};
