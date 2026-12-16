import { scopeKey, SHARED_SCOPE, type ViewScope } from "../../../app/workspaceScope";
import { sandboxValue } from "@intentic/extension-api";
import type { PushRun } from "@intentic/sandbox-contract/schemas/git/git";
import { sandboxRpc } from "../../../client/sandbox/sandboxRpc";
import { createRunWatcher, openRunTerminal, type RunWatcher, type TerminalWords } from "./runWatcher";
import { t } from "@intentic/ui/i18n";

// The run watcher over the daemon's push verbs, one per repository. A push runs the repo's own pre-push hook, which can
// take minutes, so it's a run, not one request dying at the header deadline. Watchers are kept per repo and view, joining
// a second press to the run already started.

// Past this a push is news: no pre-push hook (the common case) answers within seconds, so a push still going here is
// running a suite or stuck on something, and its terminal is worth seeing. Before it, and for a pass, only the rail's
// terminal tile says it is going: pushes are pressed too often for each to open the panel.
const PUSH_SLOW_MS = 20_000;

// Dropped with the sandbox: a run being polled there is about repos the reader has left.
const watchers = sandboxValue(
    () => new Map<string, RunWatcher<PushRun>>(),
    (previous) => previous.forEach((watcher) => watcher.forget()),
);

// What the terminal panel is told a push's terminal is.
const terminalWords = (run: PushRun): TerminalWords => ({
    title: t(`workspace.usePushRun.pushing`, { repo: run.repo }),
    detail: run.command,
});

/** The terminal of a push no watcher here follows (one found after a reload, or sent elsewhere), opened as a watcher's is. */
export const showPushTerminal = (run: PushRun): void => {
    if (run.session !== undefined) {
        openRunTerminal(run.session, terminalWords(run));
    }
};

export const usePushRun = (repo: string, view: ViewScope = SHARED_SCOPE): RunWatcher<PushRun> => {
    const key = `${repo}:${scopeKey(view)}`;
    const existing = watchers.value.get(key);
    if (existing !== undefined) {
        return existing;
    }
    const options = { context: { gitView: view } };
    const watcher = createRunWatcher<PushRun>({
        idle: { status: `idle`, repo, command: ``, output: `` },
        start: () => sandboxRpc.git.push({ repo }, options),
        state: () => sandboxRpc.git.pushState({ repo }, options),
        cancel: () => sandboxRpc.git.pushCancel({ repo }, options),
        // The daemon says when a push moves (git/ops/push-run.ts), so its state is read on that rather than every 700 ms.
        pushed: `git-runs`,
        reveal: terminalWords,
        quiet: { slowMs: PUSH_SLOW_MS, row: () => ({ label: t(`workspace.usePushRun.pushingLabel`), value: repo }) },
        says: {
            startFailed: () => t(`workspace.usePushRun.startFailed`),
            lostContact: () => t(`workspace.usePushRun.lostContact`),
            stopFailed: () => t(`workspace.usePushRun.stopFailed`),
        },
    });
    watchers.value.set(key, watcher);
    return watcher;
};
